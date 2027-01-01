// Synthetic diagnostic, not a provider or full-host latency benchmark. Run
// against any extracted version with DSH_CLI_BIN set to the official CLI.
// node --expose-gc test/host/profile-request-gate.mjs /path/to/package 200000
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const target=resolve(process.argv[2]??'.'),count=Number(process.argv[3]??200000);
if(!Number.isSafeInteger(count)||count<300)throw Error('need >=300 synthetic events');
const host=pathToFileURL(resolve(process.env.DSH_CLI_BIN??'node_modules/@deepseek-ai/dsh/lib/bin.js')).href;
registerHooks({resolve(spec,context,next){
  if(context.parentURL?.startsWith(pathToFileURL(target+'/src/').href)&&spec.startsWith('@deepseek-ai/'))return next(spec,{...context,parentURL:host});
  return next(spec,context);
}});
const {default:Engine}=await import(pathToFileURL(resolve(target,'src/host/index.js')));
let reads=0,peak=0;
const sample=()=>{peak=Math.max(peak,process.memoryUsage().heapUsed)};
const now=Date.now(),session={seq:count,readEvents:async(a,b)=>{
  sample();reads++;
  return Array.from({length:b-a},(_,i)=>({seq:a+i,time:now-1,type:(a+i)%8?'tool/result':'assistant/message',data:{text:'fixture command result '+(a+i)}}));
}};
const engine={ledgerWrites:new WeakMap([[session,5]]),lastModelRequest:new WeakMap(),queue:new WeakSet(),
  status:async()=>({thresholdTokens:180000,usedTokens:940}),inspect:async()=>({public:{thresholdTokens:180000,usedTokens:940}})};
let counterBuildMs=null;
if(Engine.prototype.counters){
  const {windowCounterState:fold}=await import(pathToFileURL(resolve(target,'src/host/policy.js')));
  let state=fold.init();const t=performance.now();
  for(let seq=0;seq<count;seq++)state=fold.apply(state,{seq,time:now-1,type:seq%8?'tool/result':'assistant/message'});
  counterBuildMs=+(performance.now()-t).toFixed(2);
  engine.windowCounter=Promise.resolve({stateOf:()=>state});engine.counters=Engine.prototype.counters;
}
global.gc?.();
const initial=process.memoryUsage().heapUsed,t=performance.now();
const result=await Engine.prototype.contextTool.call(engine,{session},{action:'new'},new AbortController().signal);
sample();assert.ok(engine.queue.has(session)&&result.includes('已申请换窗'));
console.log(JSON.stringify({kind:'synthetic model-request gate; actual engine method, lazy generated event pages',node:process.version,
  count,reads,counterBuildMs,wallMs:Math.round(performance.now()-t),observedHeapGrowthMiB:+((peak-initial)/2**20).toFixed(1)}));
