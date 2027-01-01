import test from 'node:test';
import assert from 'node:assert/strict';
import {parseThreshold,pressureThreshold,routeHeader,answeredSpan,modelRequestGate,allowsHostFallback} from '../../src/host/policy.js';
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
  const line=logList([{before:90,after:90,phase:'failure',reason:'缺少账本',surfaceChanged:false}]);
  assert.match(line,/90 → 90/);assert.match(line,/未改动/);assert.match(line,/缺少账本/);
});


test('model-request gate counts settled model attempts, not tools; persisted hourly limit survives restart',()=>{
  const steps=Array.from({length:30},()=>({type:'assistant/message'}));
  const tools=Array.from({length:75},()=>({type:'tool/result'}));
  const cp={type:'user/message',data:{source:{kind:'compact-checkpoint'}},time:12000};
  const under={thresholdTokens:800,usedTokens:750}, full={...under,usedTokens:801};
  assert.throws(()=>modelRequestGate(tools,under,50000),/0 次/);
  assert.doesNotThrow(()=>modelRequestGate(steps,under,50000));
  assert.throws(()=>modelRequestGate([...steps,cp],under,50000),/0 次/);
  assert.doesNotThrow(()=>modelRequestGate([cp],full,50000));
  assert.throws(()=>modelRequestGate([...Array(4).fill(cp),...steps],full,50000),/上限 4/);
});
test('stock model fallback enabled only for classified fresh-ledger failure, never corruption or cancellation',()=>{
  const stale={code:'CTX_MOD_LEDGER_STALE'};
  assert.equal(allowsHostFallback(false,stale),false);
  assert.equal(allowsHostFallback(true,{code:'SQLITE_CORRUPT'}),false);
  assert.equal(allowsHostFallback(true,stale,AbortSignal.abort()),false);
  assert.equal(allowsHostFallback(true,stale),true);
});
