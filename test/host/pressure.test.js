import test from 'node:test';
import assert from 'node:assert/strict';
import {answeredSpan,routeHeader as routeHeaderForTest,explicitRange,readSurfaceEvents,failedAttempt,canRetryRecovery,routeTools,hydrateDefaultOutput,guardedModelFallback,recoveryAllowed} from '../../src/host/policy.js';
import {nextPressure,measureMessages,capturePresentation} from '../../src/host/pressure.js';
const message=(text,role='user')=>({role,content:[{type:'text',text}]});
const meter={estimateMessage(m){return m.content.reduce((n,b)=>n+(b.type==='text'?Math.ceil(b.text.length/4):20),4);},
  measure(_s,h){return {nodes:[],totalTokens:1000+(h?.tools?.length??0)*100}}};
test('planned step captures declarations and prices pending input on top of previous surface',async()=>{
  const route={provider:'p',model:'m'},ctx={tokenMeter:meter,llm:{}};
  const pending=[message('X'.repeat(16000))],session={surface:{systemNodes:[]},readEvents:async()=>[]};
  const presentation={sections:[{name:'test',text:'Y'.repeat(400),order:1}],variables:{}};
  const tools=[{name:'tool1',description:'desc',parameters:{type:'object'},execute:()=>{}}];
  const captured=capturePresentation(presentation,{session,modelSelection:route,toolStep:{declarations:tools}},presentation,a=>a.sections[0].text);
  assert.equal(captured.tools[0].execute,undefined);
  const p=await nextPressure(ctx,{session},{config:route,tools:[]},pending,captured);
  assert.equal(p.measure.totalTokens,1100);assert.equal(p.admissionTokens,4004);
  assert.equal(p.systemDeltaTokens,104);assert.equal(p.projectedTokens,5208);
  assert.equal(p.projectionSource,'next-step-captured');
});
test('already committed system sections not counted twice; changed section counted conservatively',async()=>{
  const text='same',system={seq:7,type:'system/message',data:{message:{role:'system',content:[{type:'text',text}],source:{kind:'system-prompt',sections:[{name:'s',state:'active',contentIndex:0,order:1}]}}}};
  const session={surface:{systemNodes:[{seq:7}]},readEvents:async()=>[system]};
  const ctx={tokenMeter:meter,llm:{}},planned={tools:[],sections:[{name:'s',order:1,text}]};
  const p=await nextPressure(ctx,{session},{config:{provider:'p',model:'m'}},[],planned);
  assert.equal(p.systemDeltaTokens,0);
  planned.sections[0].text='changed';assert.ok((await nextPressure(ctx,{session},{config:{provider:'p',model:'m'}},[],planned)).systemDeltaTokens>0);
});
test('midstream tool change uses the actual next registry, but mere order retains metering anchor',()=>{
  const a={name:'alpha',description:'a',parameters:{}},b={name:'beta',description:'b',parameters:{}};
  const header={config:{provider:'p',model:'m'},tools:[a,b]};
  assert.equal(routeTools(header,[b,a]),header);
  assert.deepEqual(routeTools(header,[a]).tools,[a]);
  assert.equal(routeTools(header,[]).tools,undefined);
});
test('attachment pricing follows the route-projected image and file density',()=>{
  const msgs=[{role:'user',content:[{type:'image',attachment:{}},{type:'file',attachment:{}}]}];
  const ctx={tokenMeter:meter,llm:{imageRequestPricing:()=>({priceImages:()=>[{visualTokens:200,text:'img'}]}),fileRequestText:()=> 'F'.repeat(400)}};
  // Base 44; replace each structural 20 with image 201 and file 100.
  assert.equal(measureMessages(ctx,{provider:'p',model:'m'},msgs),305);
});
test('read only sparse positional surface ranges and preserve higher-seq checkpoint order',async()=>{
  const calls=[],events=new Map([0,100,101,100000].map(seq=>[seq,{seq,type:seq===0?'system/message':seq===101?'assistant/message':'user/message'}]));
  const s={surface:{nodes:[0,100000,100,101]},readEvents:async(a,b)=>{calls.push([a,b]);return [...events.values()].filter(e=>e.seq>=a&&e.seq<b)},deriveEventMessage:e=>e.type==='assistant/message'?{}:null};
  const m={nodes:s.surface.nodes.map(seq=>({seq,tokens:10}))};
  const span=await answeredSpan(s,m,()=>true);
  assert.deepEqual(span.seqs,[100000,100,101]);
  assert.ok(calls.every(([a,b])=>b-a<=1024));
  assert.deepEqual(explicitRange(s,m,100000,100).seqs,[100000,100]);
  await assert.rejects(readSurfaceEvents(s,[88]),/缺口/);
});
test('failures back off exponentially under the same conditions; only durable real shrink permits resend',()=>{
  const f=failedAttempt(null,'route+ledger',1000),f2=failedAttempt(f,'route+ledger',2000);
  assert.equal(f.until,11000);assert.equal(f2.until,22000);
  assert.equal(failedAttempt(f2,'changed-ledger',3000).count,1);
  const witness={before:8000,after:3000,generationBefore:1,generationAfter:2,durable:true,aborted:false};
  assert.equal(canRetryRecovery(witness),true);
  for(const patch of [{durable:false},{aborted:true},{generationAfter:1},{after:8001}])assert.equal(canRetryRecovery({...witness,...patch}),false);
});


test('same-route changing adapter-default output is repriced; explicit user cap never overwritten',()=>{
  const previous={config:{provider:'p',model:'m',maxTokens:1000},adapterDefaults:{maxTokens:true}};
  const next=hydrateDefaultOutput(previous,{defaultMaxTokens:4000});
  assert.equal(next.config.maxTokens,4000);assert.equal(previous.config.maxTokens,1000);
  const explicit={config:{...previous.config}};assert.equal(hydrateDefaultOutput(explicit,{defaultMaxTokens:9999}),explicit);
  assert.equal(hydrateDefaultOutput(previous,{}).config.maxTokens,undefined);
});

test('opt-in fallback never commits a response after witness changes and never reissues',async()=>{
  let revision=1,calls=0,allow=true;
  const validate=async()=>{if(revision!==1)throw Error('revision changed')};
  await assert.rejects(guardedModelFallback({validate,enabled:()=>allow,
    invoke:async()=>{calls++;revision=2;return 'stale summary'}}),/revision changed/);
  assert.equal(calls,1);
  revision=1;
  assert.equal(await guardedModelFallback({validate,enabled:()=>true,invoke:async()=>{calls++;return 'valid'}}),'valid');
  assert.equal(calls,2);
  await assert.rejects(guardedModelFallback({validate,enabled:()=>allow,invoke:async()=>{calls++;allow=false;return 'disabled'}}),/已关闭/);
  await assert.rejects(guardedModelFallback({validate,enabled:()=>allow,invoke:async()=>{calls++;return 'not allowed'}}),/已关闭/);
  assert.equal(calls,3);
  allow=true;const controller=new AbortController();
  await assert.rejects(guardedModelFallback({signal:controller.signal,validate,enabled:()=>allow,invoke:async()=>{calls++;controller.abort();return 'cancelled'}}),{name:'AbortError'});
  assert.equal(calls,4);
});

test('same route effort selection and adapter default changes produce the upcoming envelope',()=>{
 const h={config:{provider:'p',model:'m',maxTokens:1000,reasoningEffort:'high'},adapterDefaults:{maxTokens:true,reasoningEffort:true}};
 const s=routeHeaderForTest(h,{provider:'p',model:'m',reasoningEffort:'low'});
 assert.equal(s.config.reasoningEffort,'low');assert.deepEqual(s.adapterDefaults,{maxTokens:true});
 const d=hydrateDefaultOutput(h,{defaultMaxTokens:2000,reasoning:{defaultEffort:'medium'}});
 assert.equal(d.config.reasoningEffort,'medium');assert.equal(d.config.maxTokens,2000);
 const m=hydrateDefaultOutput(h,{defaultMaxTokens:2000},{maxOnly:true});assert.equal(m.config.reasoningEffort,'high');
});
test('bounded second overflow retry only follows durable native prune; no retry chain after a template or clipped output',()=>{
 assert.equal(recoveryAllowed(undefined,'overflow'),true);
 assert.equal(recoveryAllowed({count:1,strategy:'tool-result-prune'},'overflow'),true);
 assert.equal(recoveryAllowed({count:1,strategy:'template'},'overflow'),false);
 assert.equal(recoveryAllowed({count:1,strategy:'tool-result-prune'},'clipped'),false);
 assert.equal(recoveryAllowed({count:2,strategy:'tool-result-prune'},'overflow'),false);
});

test('a scheduled native system rebuild prices the replacement head, not an appended system prompt',async()=>{
  const session={surface:{systemNodes:[{seq:0},{seq:80}]}},ctx={llm:{},tokenMeter:{...meter,
    measure:()=>({totalTokens:14000,nodes:[{seq:0,tokens:9000},{seq:20,tokens:4000},{seq:80,tokens:1000}]})}};
  const p=await nextPressure(ctx,{session},{config:{provider:'p',model:'m'}},[],{sections:[{text:'current'}]},undefined,true);
  assert.equal(p.systemDeltaTokens,6-10000);
  assert.equal(p.projectedTokens,4006);
});

test('prices all pending and committed image occurrences together without counting old images twice',async()=>{
  const calls=[],photo=id=>({type:'image',attachment:{id}}),m=id=>({role:'user',content:[photo(id)]});
  let surfaces=0;
  const session={deriveMessages(){surfaces++;return [m('A'),m('B')]},surface:{systemNodes:[]}};
  const ctx={tokenMeter:meter,llm:{imageRequestPricing(){return {priceImages(images){
    calls.push(images.map(b=>b.attachment.id));return images.map((_,i)=>({visualTokens:i===images.length-1?200:2,text:'img'}));
  }}}}};
  const result=await nextPressure(ctx,{session},{config:{provider:'p',model:'m'}},[m('C'),m('D')]);
  // Two admitted messages each retain their role cost, handle and visual
  // price. The previously last B is now a cheap, earlier occurrence.
  assert.equal(result.admissionTokens,212);assert.equal(result.imageRepriceTokens,-198);
  assert.equal(result.projectedTokens,1014);assert.deepEqual(calls,[['A','B','C','D'],['A','B']]);
  await nextPressure(ctx,{session},{config:{provider:'p',model:'m'}},[message('no photos')]);
  assert.equal(surfaces,1);
});

test('next registry charges the DSH developer change message once in addition to the new header',async()=>{
  const ctx={tokenMeter:meter,llm:{}},agent={session:{surface:{systemNodes:[]}}},header={config:{provider:'p',model:'m'}};
  const old=[{name:'old',description:'x',parameters:{}}],current=[{...old[0],name:'new'}],plan={tools:current};
  const predict=()=>nextPressure(ctx,agent,header,[],plan);
  assert.equal((await predict()).registryDeltaTokens,0,'no initial registry-change message');
  agent.session.requestHeader=()=>({...header,tools:old});
  const p=await predict();
  assert.equal(p.registryDeltaTokens,meter.estimateMessage({role:'developer',content:[
    {type:'tool-addition',toolName:'new'},{type:'tool-removal',toolName:'old'}]}));
  assert.equal(p.projectedTokens,1100+p.registryDeltaTokens);
  plan.tools=[{...old[0],description:'new documentation'}];
  assert.equal((await predict()).registryDeltaTokens,0);
});

test('shadowed runtime snapshot is reproposed once, not charged twice or confused with a system rebuild',async()=>{
  const {windowCounterState:def}=await import('../../src/host/policy.js');
  const ctx={tokenMeter:meter,llm:{}},session={surface:{systemNodes:[]}},agent={session};
  let st=def.apply(def.init(),{type:'user/message',seq:2,data:{source:{kind:'runtime-context'}}});
  st=def.apply(st,{type:'user/message',seq:9,data:{source:{kind:'compact-checkpoint'}},surfaceOp:{op:'replace'},sourceEventSeqs:[1,2,3]});
  assert.equal(st.needsRuntimeRestore,true);
  let reads=0;const plan={runtimeSections:()=>{reads++;return [{name:'f',text:'runtime fact </system-reminder>'}]}};
  const estimate=(admission=[])=>nextPressure(ctx,agent,{},admission,plan,undefined,false,st.needsRuntimeRestore);
  const shadowed=await estimate();assert.ok(shadowed.runtimeReplayTokens>0);
  assert.equal(shadowed.projectedTokens,1000+shadowed.runtimeReplayTokens);
  assert.equal((await estimate([{...message('already admitted'),source:{kind:'runtime-context'}}])).runtimeReplayTokens,0);
  st=def.apply(st,{type:'user/message',seq:12,data:{source:{kind:'runtime-context'}}});
  assert.equal((await estimate()).runtimeReplayTokens,0);assert.equal(reads,1);
});

test('model-selection notice reflects both labels and is not charged again if already admitted',async()=>{
  const old={provider:'p',model:'wide'},target={provider:'q',model:'tiny'};
  const ctx={tokenMeter:meter,llm:{}},agent={session:{surface:{systemNodes:[]},requestHeader:()=>({config:old})}};
  const notice={...message('[model changed: assistant turns above this point were generated by p/wide; the session continues with q/tiny]'),source:{kind:'model-selection'}};
  const p=(admission=[])=>nextPressure(ctx,agent,{config:target},admission,{sections:[]});
  assert.equal((await p()).switchNoticeTokens,meter.estimateMessage(notice));
  assert.equal((await p([notice])).switchNoticeTokens,0);
});
test('automatic gain budget accounts for selected system overlap and ordered repricing after image removal',async()=>{
  const {checkpointRoom}=await import('../../src/host/pressure.js');
  const img=id=>({type:'image',attachment:{id}}),a=img('old'),b=img('kept'),c=img('new');
  const ctx={tokenMeter:meter,llm:{imageRequestPricing:()=>({priceImages:xs=>xs.map((_,i)=>({visualTokens:i?1:100,text:'x'}))})}};
  const session={surface:{systemNodes:[{seq:0},{seq:3}]}};
  const info={public:{provider:'p',model:'m',systemDeltaTokens:0,runtimeReplayTokens:0},
    projection:{admission:[{role:'user',content:[c]}],planned:{sections:[]}},measure:{nodes:[{seq:0,tokens:10},{seq:3,tokens:8}]}};
  // Empty rebuilt system saves 18, eight already belong to the raw span.
  // B becomes the first/costly image: its 99-token increase means the
  // 101-token old A was actually saving just two next-request tokens.
  assert.equal(checkpointRoom(ctx,session,info,{tokens:150,seqs:[2,3],imageGroups:[[],[a],[b]]},{}),61);
});
