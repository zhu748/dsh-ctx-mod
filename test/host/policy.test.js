import test from 'node:test';
import assert from 'node:assert/strict';
import {parseThreshold,pressureThreshold,routeHeader,proposalHeader,answeredSpan,checkModelRequest,allowsHostFallback} from '../../src/host/policy.js';
import {panelText,logList} from '../../src/host/presentation.js';

test('human settings reject nonsensical input; effective tokens follow route immediately',()=>{
  assert.equal(parseThreshold('80%'),.8);assert.equal(parseThreshold('.05'),.05);
  for(const v of ['5','0','105%','-5%','Infinity','12oops','.049','95.01%','NaN',''])assert.throws(()=>parseThreshold(v));
  assert.equal(pressureThreshold(16384,.5),8192);assert.equal(pressureThreshold(4096,.5),2048);
  assert.equal(pressureThreshold(undefined,.8),null);assert.equal(pressureThreshold(8192,.9,2048),6144);assert.equal(pressureThreshold(1024,.8,1024),null);
});
test('route switch discards old adapter defaults; keeps explicit cap; never mutates source header',()=>{
  const h={config:{provider:'a',model:'large',maxTokens:16000,reasoningEffort:'high'},adapterDefaults:{maxTokens:true}};
  const small={provider:'b',model:'small'};
  assert.deepEqual(routeHeader(h,small),{config:small});assert.ok(h.config.maxTokens);
  assert.equal(routeHeader({...h,adapterDefaults:{}},small).config.maxTokens,16000);
  assert.equal(routeHeader(h,h.config),h);
});
test('a resumed loop proposes only NEW agent options/selection; its later steps preserve explicit controls',()=>{
  const old={config:{provider:'a',model:'large',maxTokens:28000,reasoningEffort:'high',temperature:0.7},
    tools:[{name:'example'}],adapterDefaults:{reasoningEffort:true}};
  const same={provider:'a',model:'large'}, next={provider:'b',model:'small',reasoningEffort:'low'};
  assert.deepEqual(proposalHeader(old,same,true,{}),{config:same,tools:old.tools});
  assert.deepEqual(proposalHeader(old,next,true,{maxTokens:500}),{config:{...next,maxTokens:500},tools:old.tools});
  assert.equal(proposalHeader(old,same,false,{}),old);
  assert.deepEqual(proposalHeader(old,next,false,{}),{config:{...next,maxTokens:28000,temperature:0.7},tools:old.tools});
  assert.deepEqual(proposalHeader(undefined,same,true,{maxTokens:512}),{config:{...same,maxTokens:512}});
});
const ev=(seq,type)=>({seq,type});
function make(surfaceNodes,events) {
  return [{surface:{nodes:surfaceNodes},readEvents:async(a,b)=>events.slice(a,b),
    deriveEventMessage:e=>e.type==='assistant/message'?{}:null},
    {nodes:surfaceNodes.map(seq=>({seq,tokens:100}))}];
}
test('after a prior replacement, positional range keeps tail and high seq checkpoint',async()=>{
  const events=[ev(0,'system/message'),ev(1,'user/message'),ev(2,'assistant/message'),ev(3,'user/message'),ev(4,'assistant/message'),ev(5,'user/message'),ev(6,'tool/result'),ev(7,'user/message')];
  const [s,m]=make([0,7,3,4,5],events);
  assert.deepEqual(await answeredSpan(s,m,()=>true),{start:7,end:4,seqs:[7,3,4],tokens:300});
});
test('unread tool request+result and newest prompt stay verbatim',async()=>{
  const events=[ev(0,'system/message'),ev(1,'user/message'),ev(2,'assistant/message'),ev(3,'user/message'),ev(4,'assistant/message'),ev(5,'tool/result')];
  const [s,m]=make([0,1,2,3,4,5],events);
  assert.equal((await answeredSpan(s,m,(_s,seq)=>seq!==4)).end,3);
});
test('safe no-op, mismatched meter and incomplete audit sources',async()=>{
  const [s,m]=make([1],[,ev(1,'user/message')]);
  assert.equal(await answeredSpan(s,m,()=>true),null);
  await assert.rejects(answeredSpan(s,{nodes:[]},()=>true),/不一致/);
  s.readEvents=async()=>[];await assert.rejects(answeredSpan(s,m,()=>true),/缺口/);
});
test('panel distinguishes host estimates and no-change from commits',()=>{
  assert.match(panelText({thresholdRatio:.8,thresholdTokens:80,usedTokens:50,windowTokens:100,provider:'p',model:'m'},[]),/80%/);
  assert.match(panelText({thresholdRatio:.4004},[]),/配置比例：40\.04%/);
  assert.match(panelText({thresholdRatio:.63123456789},[]),/配置比例：63\.123456789%/);
  const line=logList([{before:90,after:90,phase:'failure',reason:'缺少账本',surfaceChanged:false}]);
  assert.match(line,/90 → 90/);assert.match(line,/未改动/);assert.match(line,/缺少账本/);
});


test('model-request gate counts settlements, not tools; latest checkpoint resets count, hour cap survives restart',async()=>{
  const steps=Array.from({length:30},()=>({type:'assistant/message'}));
  const tools=Array.from({length:75},()=>({type:'tool/result'}));
  const cp={type:'user/message',data:{source:{kind:'compact-checkpoint'}},time:12000};
  const stub=events=>({seq:events.length,readEvents:async(a,b)=>events.slice(a,b).map((e,i)=>({...e,seq:a+i}))});
  const under={thresholdTokens:800,usedTokens:750},full={...under,usedTokens:801};
  const gate=(events,p)=>checkModelRequest(stub(events),p,undefined,50000);
  await assert.rejects(gate(tools,under),/0 次/);
  await gate(steps,()=>{throw Error('mature gate does not need a provider metadata lookup')});
  await assert.rejects(gate([...steps,cp],under),/0 次/);
  await gate([cp],full);
  await assert.rejects(gate([...Array(4).fill(cp),...steps],full),/上限 4/);
  await assert.rejects(gate([...steps,cp,...Array(1100).fill(tools[0]),steps[0]],under),/1 次/);
  await gate([cp,{...cp,time:50000-3600000},cp,{...cp,time:50001},cp,...steps],under);
  let reads=0;
  const large={seq:200000,readEvents:async(a,b)=>{reads++;return Array.from({length:b-a},(_,i)=>({...cp,seq:a+i}))}};
  await assert.rejects(checkModelRequest(large,()=>{throw Error('not needed')},undefined,50000),/上限 4/);
  assert.equal(reads,1);
  const stop=new AbortController(),interrupted={...large,readEvents:async(a,b)=>{stop.abort();return Array.from({length:b-a},(_,i)=>({...steps[0],seq:a+i}))}};
  await assert.rejects(checkModelRequest(interrupted,full,stop.signal,50000),{name:'AbortError'});
  const c=new AbortController();let release;
  const hung={seq:1,readEvents:()=>new Promise(resolve=>{release=resolve})};
  const waiting=checkModelRequest(hung,full,c.signal,50000);
  c.abort();
  try{await assert.rejects(waiting,{name:'AbortError'});}finally{release([])}
  await assert.rejects(checkModelRequest({seq:2,readEvents:async()=>[{seq:1},{seq:1}]},full),/缺口/);
});
test('stock model fallback enabled only for classified fresh-ledger failure, never corruption or cancellation',()=>{
  const stale={code:'CTX_MOD_LEDGER_STALE'};
  assert.equal(allowsHostFallback(false,stale),false);
  assert.equal(allowsHostFallback(true,{code:'SQLITE_CORRUPT'}),false);
  assert.equal(allowsHostFallback(true,stale,AbortSignal.abort()),false);
  assert.equal(allowsHostFallback(true,stale),true);
});

test('bounded window counters rearm the request gate across a checkpoint without rescanning transcript',async()=>{
  const {windowCounterState:def,windowCounters}=await import('../../src/host/policy.js');
  let v=def.init();const apply=(type,data={},time=25000)=>v=def.apply(v,{type,data,time});
  const empty=v;apply('tool/result');assert.equal(v,empty);
  apply('compaction/summary');assert.equal(v.needsSystemRebuild,true);
  apply('user/message',{source:{kind:'compact-checkpoint'}});assert.equal(v.needsSystemRebuild,true);
  apply('system/message',{message:{source:{sections:[],reset:true}}});assert.equal(v.needsSystemRebuild,false);
  for(let i=0;i<30;i++)apply(i%2?'assistant/attempt':'assistant/message');
  const counts=windowCounters(v,30000);
  assert.deepEqual([counts.window,counts.settledRequestsSinceSwitch,counts.switchesLastHour],[2,30,1]);
  const noRead={seq:10000000,readEvents:()=>{throw Error('hot gate must not rescan')}};
  await checkModelRequest(noRead,()=>{throw Error('no pressure lookup needed')},undefined,30000,counts);
  for(let i=0;i<90;i++)apply('user/message',{source:{kind:'compact-checkpoint'}});
  const many=windowCounters(v,30000);assert.ok(v.times.length<=64&&many.switchesLastHourLowerBound);
  await assert.rejects(checkModelRequest(noRead,null,undefined,30000,many),/上限 4/);
  assert.equal(windowCounters(v,5000000).switchesLastHourLowerBound,false);
});

test('live child notes cannot include unrelated or unloaded sessions or misstate side conversations',async()=>{
  const {liveChildNotes}=await import('../../src/host/policy.js');
  const parent={id:'parent'},items=['ours','foreign','side','detached','external'].map(id=>({id,name:id,mode:id==='external'?'external':'continuable'}));
  const ctx={sessionProjections:{getProjections(s,keys){assert.equal(s,parent);assert.deepEqual(keys,['subagentCatalog']);return {values:{subagentCatalog:items}}}},
    agents:{get(id){return id==='detached'?null:{status:'running',session:{header:{parentSession:id==='foreign'?'other':'parent',origin:id==='side'?'side':'subagent'}}}}}};
  assert.deepEqual(liveChildNotes(ctx,parent),[{id:'ours',status:'running'}]);
  assert.deepEqual(liveChildNotes({},parent),[]);
});
