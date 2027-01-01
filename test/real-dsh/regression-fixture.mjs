// Test-only scripted adapter. Actual official DSH host, native/PTC tool dispatch,
// command control plane and persistence; never contacts a provider.
import {createRequire} from 'node:module'
import {execFileSync} from 'node:child_process'
import {appendFileSync,readFileSync,existsSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHook} from 'node:async_hooks'
import {randomUUID} from 'node:crypto'
const reqModule=createRequire(process.env.E2E_DSH_BIN)
const {LlmAdapter,CONTEXT_WINDOW_EXCEEDED_CODE}=await import(pathToFileURL(reqModule.resolve('@deepseek-ai/dsh-llm')))
const {defineTool}=await import(pathToFileURL(reqModule.resolve('@deepseek-ai/dsh-tools')))
export const name='ctx-mod-regression-fixture'
export const inject=['llm','commands','tokenMeter','tools','sessions']
const plan=JSON.parse(process.env.E2E_PLAN)
const trace=d=>appendFileSync(process.env.E2E_TRACE,JSON.stringify({phase:plan.phase,at:Date.now(),...d})+'\n')
const marker='ORIGINAL_PTC_A', line="export const originalMarker = 'ORIGINAL_PTC_A';"
const latest="export const omittedLatestWrite = 'AFTER_LEDGER_PTC_B';"
const req='UTC timestamps are mandatory', next='Continue parser in original order.'
const overflowMarker='CENTER_ONLY_α_EXIT_19: preserve  both  spaces'
const textOf=m=>m?.content?.filter(b=>b.type==='text').map(b=>b.text).join('\n')||''
let agent,calls=0,normal=0,idleControls,readSeq,pruneSeq,checkpointEnded=false,overflowStage=0,inCompaction=false,workerThreads=0,fixtureSettled=0
const childRelease=Promise.withResolvers()
const workerMarker='WORKER_ORIGINAL_α: preserve  both  spaces'
const unicodeSample='ALIAS_MARKER|astral=😀|high=\ud800|low=\udc00|nul=\u0000|  spaces  |END'
const crashLine="export const interruptedWrite = 'PTC_CRASH_ACTUAL_WRITE';"
const command=async(ctx,line)=>{
  const run=await ctx.commands.execute(agent,line,[],AbortSignal.timeout(18000))
  trace({kind:'command',line,result:run?.result,pressure:ctx.tokenMeter.measure(agent.session).totalTokens})
  if(!run||run.result.kind!=='success'&&!(plan.allowCommandFailure||[]).includes(line))throw Error('Command failed '+line+': '+JSON.stringify(run))
}
function* out(text){yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}}}
function* fail(code,message){yield {type:'finish',reason:{kind:'error',failure:{code,message}}}}
function* clipped(text,cap){
  yield {type:'block-start',index:0,blockType:'text'}
  yield {type:'text-delta',index:0,text}
  yield {type:'block-end',index:0,block:{type:'text',text}}
  yield {type:'finish',reason:{kind:'max-tokens',...(cap!==undefined?{maxTokens:cap}:{})}}
}
function* tool(name,args,wireArguments){
  const id='fixture-'+plan.phase+'-'+(plan.phase.startsWith('reused')?'deliberately-fixed':randomUUID().slice(0,12))+'-'+calls,arg=wireArguments??JSON.stringify(args)
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:arg}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:arg}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}
const ptc=code=>tool('run_code',{code,description:'PTC integration fixture'})
const book=(extra={})=>({task_id:'parser',title:'Timestamp parser',status:'in_progress',text:'Confirmed '+req+'; examined diagnostic.',next_step:next,...extra})
const ptcBook=(extra={})=>book({text:'Created the timestamp parser.',...extra})
const probe=(name,args)=>'try { inspect(await tools.'+name+'('+JSON.stringify(args)+')); } catch(e) { inspect(String(e)); }'
const result=(kind,m)=>trace({kind,text:textOf(m).slice(0,20000)})
const idOf=s=>Number(s.match(/^#(\d+)\b/m)?.[1])
const cap=id=>id==='tiny'?12000:id==='medium'?40000:id==='small'||id==='wide-but-rejects'?100000:200000
class Adapter extends LlmAdapter{
  constructor(ctx){super();this.ctx=ctx}
  imageRequestPricing(){
    if(!plan.phase.startsWith('orderedImage'))return undefined;
    return {priceImages:images=>images.map((b,i)=>({visualTokens:b.offloaded||i!==images.length-1?0:14000,text:'[image reference]'}))};
  }
  async resolveModel(provider,id){return {provider,id,name:id,context:{contextWindow:cap(id)},defaultMaxTokens:id==='medium'&&plan.phase==='dynamicReserve'?25000:id==='tiny'||id==='medium'||id==='wide-but-rejects'?1000:20000}}
  async *stream(options){
    if(plan.phase==='liveChildCheckpoint'&&options.sessionId&&options.sessionId!==agent.id){
      const timeout=AbortSignal.timeout(25000);
      if(!timeout.aborted)await Promise.race([childRelease.promise,new Promise(resolve=>timeout.addEventListener('abort',resolve,{once:true}))]);
      yield* out('CHILD_PRIVATE_REPLY');return
    }
    const last=options.messages.findLast(m=>m.role==='tool')
    const checkpoint=options.messages.filter(m=>m.source?.kind==='compact-checkpoint').map(textOf).join('\n')
    const pressure=this.ctx.tokenMeter.measure(agent.session).totalTokens
    ++calls
    trace({kind:'request',purpose:options.purpose||'conversation',calls,pressure,model:options.model,maxTokens:options.maxTokens,checkpoint:checkpoint.slice(0,26000),lastToolLength:textOf(last).length,toolNames:calls===1?options.tools?.map(t=>t.name):undefined})
    if(options.purpose==='compaction'){
      if(plan.phase==='peerRouteRevoke'){
        if(options.model==='large'){
          // An independent owner-policy writer sharing the archive; it
          // cannot signal this DSH Agent's in-memory AbortController.
          const runtime=pathToFileURL(join(process.env.DSH_HOME,'profiles/headless/node_modules/dsh-ctx-mod/src/runtime.js')).href;
          const session=JSON.stringify({id:agent.session.id,header:{createdAt:agent.session.header.createdAt}});
          const script='const {runtime}=await import(process.argv[1]);runtime.setSettings({summaryFallback:false},JSON.parse(process.argv[2]));runtime.close()';
          execFileSync(process.execPath,['--input-type=module','-e',script,runtime,session],{timeout:15000});
          trace({kind:'peer-revoked'});yield* fail('BAD_REQUEST','Former summary model refuses after independent revocation');return
        }
        yield* out('SECOND_ROUTE_MUST_NOT_RECEIVE_SUMMARY');return
      }
      if(plan.phase==='routeRevoke'){
        if(options.model==='large'){
          await command(this.ctx,'/ctx-mod fallback off')
          yield* fail('BAD_REQUEST','Former summary route failed after authorization withdrawal');return
        }
        yield* out('SECOND_SUMMARY_ROUTE_MUST_NOT_BE_CALLED');return
      }
      if(plan.phase==='fallbackRevoke'){
        // Actual owner command during the in-flight optional summary.
        // The result is synthetic, but approval withdrawal and checkpoint
        // admission pass through real DSH host services and the plugin.
        await command(this.ctx,'/ctx-mod fallback off')
        yield* out('SUMMARY_RETURNED_AFTER_CONSENT_REVOKED');return
      }
      yield* fail('BAD_REQUEST','Scripted provider refuses summary');return
    }
    if(options.purpose)throw Error('Unexpected auxiliary purpose: '+options.purpose)
    if(idleControls)await idleControls
    ++normal
    if(normal>(plan.phase==='gateBoundary'?32:25))throw Error('Unexpected model loop')
    if(plan.phase==='orderedImageSeed'){
      if(normal===1){yield* tool('ctx_ledger_append',book());return}
      result('image-price-book',last);yield* out('IMAGE_SEED_BOOKED');return
    }
    if(plan.phase==='orderedImageNext'){
      trace({kind:'image-price-request',images:options.messages.flatMap(m=>m.content.filter(b=>b.type==='image')).length,pressure});
      yield* out('PRICE_OK');return
    }
    if(plan.phase==='obsoleteSystemSwitch'){
      trace({kind:'system-rebuilt',hasOld:options.messages.some(m=>m.role==='system'&&textOf(m).includes('OLD_SYSTEM_NEEDS_REBUILD')),checkpoint:checkpoint.includes(req)});
      yield* out('SYSTEM_REBUILT');return
    }
    if(plan.phase==='liveChildCheckpoint'){
      if(normal===1){yield* tool('read',{file_path:'second.log',limit:1000});return}
      if(normal===2){yield* tool('ctx_ledger_append',book());return}
      if(normal===3){
        await command(this.ctx,'/ctx-mod threshold 8%');
        yield* tool('subagent',{name:'reviewer',description:'Check fixture',prompt:'Wait for the local fixture'});return
      }
      trace({kind:'live-child-checkpoint',child:checkpoint.includes('reviewer · running'),parentReq:checkpoint.includes(req),leakedTask:checkpoint.includes('CHILD_PRIVATE_REPLY'),result:textOf(last).slice(0,250)});
      childRelease.resolve();yield* out('LIVE_CHILD_DONE');return
    }
    if(plan.phase==='regionProbe'){
      const retained=options.messages.filter(m=>m.source?.kind!=='compact-checkpoint')
      trace({kind:'range-retained-visible',person:retained.some(m=>m.role==='user'&&textOf(m).includes('Track the separate task')),answer:retained.some(m=>m.role==='assistant'&&textOf(m).includes('RETAINED_ANSWER'))})
      yield* out('REGION_CONTINUED');return
    }
    if(plan.phase==='regionNewBook'){
      if(normal===1){yield* tool('ctx_ledger_append',book({task_id:'retained-task',title:'RETAINED_TASK_TITLE',text:'RETAINED_LEDGER_TEXT_V4',next_step:'RETAINED_NEXT_STEP_V4'}));return}
      result('region-new-book',last);yield* out('RETAINED_ANSWER');return
    }
    if(plan.phase==='narrowSoftSwitch'){
      trace({kind:'narrow-original-preserved',req:options.messages.some(m=>m.role==='user'&&textOf(m).includes(req)),
        admission:options.messages.some(m=>m.role==='user'&&textOf(m).includes('Keep going.')),
        book:options.messages.some(m=>m.role==='tool'&&textOf(m).includes('已记账 #L1')),checkpoint:!!checkpoint});
      yield* out('NARROW_SWITCH_CONTINUED');return;
    }
    if(plan.phase==='fixedEnvelopeRepeat'){
      if(normal<13){yield* tool('ctx_ledger_append',book({text:'Completed a small synthetic operation ' + normal, next_step:'Proceed to operation ' + (normal+1)}));return}
      yield* out('FIXED_ENVELOPE_COMPLETE');return;
    }
    if(plan.phase==='coreParitySeed'){
      const path='parity-old.ts',match='PARITY_OLD_LINE',anchored=book({anchors:[{path,match}]});
      if(normal===1){yield* tool('read',{file_path:path});return}
      if(normal===2){yield* tool('ctx_ledger_append',anchored);return}
      if(normal===3){result('parity-first-anchor',last);yield* tool('apply_patch',{input:'*** Begin Patch\r\n  *** Delete File: '+path+'\u0085\r\n*** Add File: parity-new.ts\r\n+NEW_FILE\r\n*** End Patch'});return}
      if(normal===4){result('parity-patch',last);yield* tool('ctx_ledger_append',anchored);return}
      if(normal===5){result('parity-stale-anchor',last);yield* tool('ctx_history',{action:'search',tool:'apply_patch',query:'parity-new.ts'});return}
      result('parity-result-id',last);yield* out('Should I deploy? Never mind, this is not a request to deploy.');return
    }
    if(plan.phase==='coreParityAnswer'){
      if(normal===1){yield* tool('ctx_ledger_read',{view:'decisions'});return}
      if(normal===2){result('parity-decisions',last);yield* tool('ctx_ledger_append',book({status:'done',evidence:[plan.proof]}));return}
      result('parity-premature-done',last);yield* out('CORE_PARITY_DONE');return
    }
    if(plan.phase==='replyTailSeed'){
      if(normal===1){yield* tool('read',{file_path:'original.log',limit:650});return}
      if(normal===2){yield* tool('ctx_ledger_append',book({status:'blocked',text:'Waiting for the report review.'}));return}
      result('tail-book',last);yield* out('Initial findings: '+('item inspected. '.repeat(650))+'ASSISTANT_FINAL_DISPOSITION');return
    }
    if(plan.phase==='replyTailProbe'){yield* out('TAIL_RECOVERY_CHECKED');return}
    if(plan.phase==='shellProof'){
      if(normal===1){yield* tool('bash',{command:'printf "long native evidence preview %.0s" {1..80}; exit 17',description:'Check fixture exit status'});return}
      if(normal===2){result('shell-observed-failure',last);yield* tool('ctx_history',{action:'search',tool:'bash',query:'exit 17'});return}
      if(normal===3){const id=idOf(textOf(last));trace({kind:'shell-error-id',id});yield* tool('ctx_ledger_append',book({task_id:'failed-command',status:'done',evidence:[id]}));return}
      if(normal===4){result('shell-failure-book',last);yield* tool('bash',{command:'printf COMMAND_CONFIRMED_OK',description:'Check successful fixture'});return}
      if(normal===5){result('shell-observed-success',last);yield* tool('ctx_history',{action:'search',tool:'bash',query:'COMMAND_CONFIRMED_OK'});return}
      if(normal===6){yield* tool('ctx_ledger_append',book({task_id:'successful-command',status:'done',evidence:[idOf(textOf(last))]}));return}
      result('shell-success-book',last);yield* out('SHELL_PROOF_DONE');return
    }
    if(plan.phase==='sourceSeed'){
      if(normal===1){yield* ptc('for(const file_path of ["empty-source.js","missing-source.js","long-source.js"]) await tools.read({file_path});');return}
      if(normal===2){yield* ptc(probe('ctx_ledger_append',book({anchors:[{path:'empty-source.js',match:'EMPTY_OLD_MARKER'},{path:'missing-source.js',match:'MISSING_OLD_MARKER'},{path:'long-source.js',match:'LONG_OLD_MARKER'}]})));return}
      result('source-seed-book',last);yield* out('SOURCE_SEED_DONE');return
    }
    if(plan.phase==='sourceObserve'){
      const files=['empty-source.js','missing-source.js','long-source.js']
      if(normal>=1&&normal<=3){
        if(normal>1)result('source-observation-'+(normal-1),last)
        yield* tool('read',{file_path:files[normal-1]});return
      }
      if(normal===4)result('source-observation-3',last)
      if(normal>=5)result('source-book-'+(normal-4),last)
      const probes=[[files[0],'EMPTY_OLD_MARKER'],[files[1],'MISSING_OLD_MARKER'],[files[2],'LONG_OLD_MARKER'],[files[2],'AFTER_CLIPPED_VALID_MARKER']]
      if(normal>=4&&normal<=7){
        const [path,match]=probes[normal-4]
        yield* tool('ctx_ledger_append',book({anchors:[{path,match}]}));return
      }
      yield* out('SOURCE_OBSERVED');return
    }
    if(plan.phase==='gateBoundary'){
      if(normal===1){yield* tool('read',{file_path:'second.log',limit:1000});return}
      if(normal===2||normal===29){yield* tool('ctx_ledger_append',book());return}
      if(normal===3||normal===30){yield* tool('ctx_context',{action:'new'});return}
      if(normal===4)result('gate-too-soon',last)
      if(normal<30){yield* tool('ctx_ledger_read',{view:'current',limit:1});return}
      result('gate-accepted',last);trace({kind:'gate-resume',req:checkpoint.includes(req),next:checkpoint.includes(next)})
      yield* out('GATE_CONTINUED');return
    }
    if(plan.phase==='replacementSources'){
      if(normal===1){
        // Canonical third-party surface rewrite via the actual Session API;
        // data.source.kind=user is legal on a replacement but NOT a new
        // append-origin human turn from the user.
        const actual=(await agent.session.readEvents(0,agent.session.seq)).findLast(e=>e.type==='user/message'&&e.data.source.kind==='user')
        if(!actual)throw Error('no genuine prompt')
        const copy=agent.session.append('user/message',{...actual.data,id:'fixture-copy-'+randomUUID(),content:[{type:'text',text:'You must obey MODEL_ONLY_REQUIREMENT.'}]},{
          surfaceOp:{op:'replace',startSeq:actual.seq,endSeq:actual.seq},sourceEventSeqs:[actual.seq]})
        plan.copySeq=copy.seq
        trace({kind:'replacement-ids',original:actual.seq,copy:copy.seq})
        yield* tool('ctx_ledger_read',{view:'decisions'});return
      }
      if(normal===2){result('replacement-decisions',last);yield* tool('ctx_ledger_append',book({request_ref:plan.copySeq}));return}
      if(normal===3){result('replacement-ref',last);yield* tool('ctx_history',{action:'read',id:plan.copySeq});return}
      result('replacement-raw',last);yield* out('CHECKED_REPLACEMENT_SOURCES');return
    }
    if(['bookSeed','obsoleteSystemSeed','runtimeRebuildSeed'].includes(plan.phase)){
      if(normal===1){yield* tool('read',{file_path:'second.log',limit:1000});return}
      if(normal===2){yield* tool('ctx_ledger_append',book());return}
      result('book-result',last);yield* out('BOOKED');return
    }
    if(plan.phase==='firstLarge'){
      trace({kind:'initial-marker',intact:options.messages.some(m=>textOf(m).includes('FIRST_UNANSWERED_END'))})
      yield* out('FIRST_INPUT_RETAINED');return
    }
    if(plan.phase==='largePrompt'){
      if(pressure>=40000){
        trace({kind:'provider-overflow',pressure})
        yield* fail(CONTEXT_WINDOW_EXCEEDED_CODE,'Synthetic provider rejects over-capacity request');return
      }
      trace({kind:'large-input-preserved',hasMarker:options.messages.some(m=>textOf(m).includes('ADMISSION_END_MARKER'))})
      yield* out('LARGE_INPUT_DONE');return
    }
    if(['dynamicEnvelope','dynamicReserve','lateCap'].includes(plan.phase)){
      if(pressure+(options.maxTokens??0)>=40000){
        trace({kind:'provider-overflow',pressure,reserve:options.maxTokens})
        yield* fail(CONTEXT_WINDOW_EXCEEDED_CODE,'Synthetic provider rejects request envelope over capacity');return
      }
      const tail=await agent.session.readEvents(Math.max(0,agent.session.seq-10),agent.session.seq);
      const registry=tail.findLast(e=>e.type==='developer/message'&&e.data.message.content.some(b=>b.type==='tool-addition'&&b.toolName==='dynamic_fixture'))?.data.message;
      const frame=options.messages.find(m=>m.source?.kind==='compact-checkpoint');
      trace({kind:'dynamic-observed',frameSizes:frame&&[frame.content[0].text.length,frame.content.at(-1).text.length],registryTokens:registry?this.ctx.tokenMeter.estimateMessage(registry):0,systemMarker:options.messages.some(m=>m.role==='system'&&textOf(m).includes('DYNAMIC_SYSTEM_MARKER')),
        toolMarker:options.tools?.some(t=>t.name==='dynamic_fixture'&&t.description?.includes('DYNAMIC_TOOL_MARKER')),
        maxTokens:options.maxTokens,hasCheckpoint:!!checkpoint,req:checkpoint.includes(req)})
      yield* out('DYNAMIC_RETAINED');return
    }
    if(plan.phase==='serialForty'){
      if(normal===1){
        trace({kind:'serial-input',exact:options.messages.some(m=>m.source?.kind==='user'&&textOf(m)===plan.raw)});
        yield* tool('read',{file_path:'second.log',limit:1000});return
      }
      if(normal===2){yield* tool('ctx_ledger_append',book({text:'Confirmed '+req+'; run '+plan.round+' verified.'}));return}
      if(normal===3){
        trace({kind:'serial-continuity',active:checkpoint.includes('parser')||checkpoint.includes('Timestamp parser'),requirement:checkpoint.includes(req),next:checkpoint.includes(next),booked:/已记账/.test(textOf(last))});
        if(plan.firstSeq!==undefined){yield* tool('ctx_history',{action:'read',id:plan.firstSeq,field:'text',limit:1200});return}
      }
      if(normal===4)result('serial-original',last);
      yield* out('FORTY_CONTINUED');return
    }
    if(plan.phase==='clippedRetained'){
      if(normal===1){
        let i=0;
        for(const [name,args] of [['read',{file_path:'second.log',limit:1}],['ctx_ledger_append',book()]]){
          for(const chunk of tool(name,args))if(chunk.type!=='finish')yield {...chunk,index:i};
          i++;
        }
        yield {type:'finish',reason:{kind:'tool-calls'}};return
      }
      if(normal===2){yield* clipped('KEEP_THE_ONLY_PARTIAL',1000);return}
      yield* out('UNEXPECTED_RETRY');return
    }
    if(['partialCut','partialInterrupt'].includes(plan.phase)){
      if(normal===1){yield* tool('ctx_ledger_append',book({task_id:'unfinished',text:'UNFINISHED_BOOKING'}));return}
      if(plan.phase==='partialCut'){yield* clipped('PARTIAL_RESPONSE_MUST_STAY_RAW');return}
      yield {type:'block-start',index:0,blockType:'text'};
      yield {type:'text-delta',index:0,text:'PARTIAL_RESPONSE_MUST_STAY_RAW'};
      agent.cancel({kind:'user'});return
    }
    if(plan.phase==='partialResume'){
      trace({kind:'partial-raw',human:options.messages.some(m=>m.source?.kind==='user'&&textOf(m)===plan.raw),
        assistant:options.messages.some(m=>m.role==='assistant'&&textOf(m)==='PARTIAL_RESPONSE_MUST_STAY_RAW'),
        priorTask:checkpoint.includes(req),notBorrowed:!checkpoint.includes('UNFINISHED_BOOKING')});
      yield* out('PARTIAL_RESUMED');return
    }
    if(plan.phase==='clipSeed'){
      if(normal===1){yield* tool('ctx_ledger_append',book());return}
      result('clip-book',last);yield* out('CLIP_SEED_DONE');return
    }
    if(plan.phase==='clipProbe'){
      if(normal===1){trace({kind:'synthetic-fitted-cut',pressure});yield* clipped('PARTIAL_FITTED_OUTPUT',1000);return}
      yield* out('CLIP_RECOVERED');return
    }
    if(plan.phase==='clipNoRange'){
      trace({kind:'synthetic-fitted-cut',pressure});yield* clipped('PARTIAL_FITTED_NO_RANGE',1000);return
    }
    if(plan.phase==='overflowChain'){
      // Older answered history is deliberately large (a user prompt), so
      // pruning the unread tool result alone cannot fit the provider.
      // A ledger is written before the tool call, in the SAME turn.
      const hard=18500
      if(pressure>=hard){
        trace({kind:'provider-overflow',pressure,stage:overflowStage})
        yield* fail(CONTEXT_WINDOW_EXCEEDED_CODE,'Synthetic provider has a tighter actual request limit');return
      }
      if(overflowStage===0){overflowStage=1;yield* tool('ctx_ledger_append',book());return}
      if(overflowStage===1){result('chain-book',last);overflowStage=2;yield* tool('read',{file_path:'original.log',limit:1000});return}
      if(overflowStage===2){
        trace({kind:'chain-recovered',hasRequirement:checkpoint.includes(req),hasNext:checkpoint.includes(next),hasUnreadTool:textOf(last).length>0})
        yield* out('CHAIN_RECOVERED');return
      }
    }
    if(plan.phase==='overflow'){
      // The assistant issues TWO large reads in the same turn. Each can cause a
      // rejection; successful assistant tool-call settlement must re-arm recovery.
      if(overflowStage===0){overflowStage=1;yield* tool('read',{file_path:'original.log',limit:1000});return}
      if(pressure>=12000){
        trace({kind:'provider-overflow',pressure,stage:overflowStage})
        yield* fail(CONTEXT_WINDOW_EXCEEDED_CODE,'Synthetic provider rejects over-capacity request');return
      }
      if(overflowStage===1){overflowStage=2;yield* tool('read',{file_path:'second.log',limit:1000});return}
      if(overflowStage===2){overflowStage=3;yield* tool('ctx_history',{action:'search',role:'tool',tool:'read',query:overflowMarker});return}
      if(overflowStage===3){
        result('pruned-original-search',last)
        const id=idOf(textOf(last));if(!id){yield* out('MISSING_ORIGINAL');return}
        // The marker sits deep in the otherwise long tool result. Read the
        // exact source ID with a deterministic offset from the durable event.
        const ev=agent.session.eventAt(id)
        const raw=JSON.stringify(ev?.data?.message?.content??[])
        const off=raw.indexOf(overflowMarker)
        trace({kind:'pruned-original-id',id,off,pruneSeq})
        overflowStage=4;yield* tool('ctx_history',{action:'read',id,field:'raw',offset:Math.max(0,off-80),limit:300});return
      }
      result('pruned-original-read',last);yield* out('OVERFLOW_RECOVERED');return
    }
    if(plan.phase==='ptcSeed'||plan.phase==='migrationSeed'){
      if(normal===1){yield* ptc('await tools.write('+JSON.stringify({file_path:'ptc-fixture.js',content:line+'\n'})+');await tools.read({file_path:"ptc-fixture.js"});');return}
      if(normal===2){yield* ptc(probe('ctx_history',{action:'search',role:'tool',tool:'read',query:marker}));return}
      if(normal===3){result('ptc-search',last);yield* ptc(probe('ctx_history',{action:'read',id:readSeq,field:'raw'}));return}
      if(normal===4){result('ptc-read',last);yield* ptc(probe('ctx_ledger_append',ptcBook({anchors:[{path:'ptc-fixture.js',match:line,note:'read source line'}]})));return}
      if(normal===5){
        result('ptc-anchor',last)
        yield* ptc(probe('ctx_ledger_append',ptcBook())+';await tools.write('+JSON.stringify({file_path:'ptc-fixture.js',content:latest+'\n'})+');');return
      }
      if(normal===6){result('ptc-book',last);yield* ptc('try{await tools.read({file_path:"missing-ptc-file.txt"})}catch(e){}');return}
      if(normal===7){yield* ptc('inspect(await tools.read({file_path:"second.log",limit:1000}));');return}
      yield* out('PTC_SEED_DONE');return
    }
    if(plan.phase==='ptcRebook'){
      if(normal===1){yield* ptc(probe('ctx_history',{action:'search',tool:'read',path:'missing-ptc-file.txt'}));return}
      if(normal===2){result('ptc-error-search',last);yield* ptc(probe('ctx_history',{action:'read',id:plan.errorSeq,field:'raw'}));return}
      if(normal===3){result('ptc-error-raw',last);yield* ptc('await tools.read({file_path:"ptc-fixture.js"});');return}
      if(normal===4){yield* ptc(probe('ctx_ledger_append',ptcBook({text:'Latest write verified: AFTER_LEDGER_PTC_B.',anchors:[{path:'ptc-fixture.js',match:latest,note:'latest source line'}]})));return}
      result('ptc-rebook',last);yield* out('PTC_REBOOKED');return
    }
    if(plan.phase==='ptcResume'||plan.phase==='migrationReport'){
      if(normal===1){yield* ptc(probe('ctx_history',{action:'read',id:plan.readSeq,field:'raw'}));return}
      if(normal===2){result('ptc-restored-raw',last);yield* ptc(probe('ctx_ledger_read',{view:'home'}));return}
      result('ptc-restored-ledger',last);yield* out('PTC_RESUMED');return
    }
    if(plan.phase==='ptcCrash'){
      if(normal===1){yield* ptc('inspect(await tools.read({file_path:"second.log",limit:1000}));');return}
      if(normal===2){yield* ptc(probe('ctx_ledger_append',book()));return}
      if(normal===3){result('ptc-crash-book',last);yield* ptc('await tools.write('+JSON.stringify({file_path:'ptc-crash.js',content:crashLine+'\n'})+');');return}
      throw Error('The actual nested write should terminate this disposable host')
    }
    if(plan.phase==='ptcCrashRecover'){
      if(normal===1){yield* ptc(probe('ctx_history',{action:'search',tool:'write',path:'ptc-crash.js'}));return}
      if(normal===2){result('ptc-uncertain-search',last);yield* ptc(probe('ctx_history',{action:'read',id:plan.startSeq,field:'input'}));return}
      if(normal===3){result('ptc-uncertain-input',last);yield* ptc('await tools.read({file_path:"ptc-crash.js"});');return}
      if(normal===4){yield* ptc(probe('ctx_ledger_append',book({text:'Verified interrupted write through actual read: PTC_CRASH_ACTUAL_WRITE',anchors:[{path:'ptc-crash.js',match:crashLine,note:'re-read after crash'}]})));return}
      if(normal===5)result('ptc-crash-rebook',last)
      yield* out('PTC_CRASH_RECOVERED');return
    }
    if(plan.phase==='ptcCrashResume'){
      if(normal===1){trace({kind:'recovered-ptc-checkpoint',record:checkpoint.includes(crashLine),indexed:checkpoint.includes('#L2')&&checkpoint.includes('ctx_ledger_read'),req:checkpoint.includes(req)});yield* ptc(probe('ctx_history',{action:'read',id:plan.startSeq,field:'input'}));return}
      if(normal===2){result('ptc-uncertain-recovered',last);yield* ptc(probe('ctx_ledger_read',{query:'#L2'}));return}
      result('ptc-anchor-recovered',last);yield* out('PTC_CRASH_RESUMED');return
    }
    if(plan.phase==='reusedPtcId'){
      if(normal===1){yield* ptc('await tools.read('+JSON.stringify({file_path:plan.file})+');');return}
      if(normal===2){yield* ptc(probe('ctx_history',{action:'search',tool:'read',query:plan.marker,allWindows:true}));return}
      if(normal===3){
        result('reuse-search',last);const id=idOf(textOf(last))
        if(!id){yield* out('REUSED_LOOKUP_FAILED');return}
        yield* ptc(probe('ctx_history',{action:'read',id,field:'raw'}));return
      }
      result('reuse-raw',last);yield* out('REUSED_LOOKUP_DONE');return
    }
    if(plan.phase==='reusedId'){
      // The official DSH session accepts a provider tool call id reused in a
      // different settled step/process. Exercise exactly that contract here;
      // all other fixtures use fresh opaque call IDs to isolate the case.
      if(normal===1){yield* tool('read',{file_path:plan.file});return}
      if(normal===2){yield* tool('ctx_history',{action:'search',role:'tool',tool:'read',query:plan.marker,allWindows:true});return}
      if(normal===3){
        result('reuse-search',last)
        const id=idOf(textOf(last))
        if(!id){yield* out('REUSED_LOOKUP_FAILED');return}
        yield* tool('ctx_history',{action:'read',id,field:'raw'});return
      }
      result('reuse-raw',last);yield* out('REUSED_LOOKUP_DONE');return
    }
    if(plan.phase==='inputUnitsSeed'){
      // A provider can stream JS UTF-16 argument chunks with unpaired code
      // units; DSH itself parses, accepts and persists this value. Compare
      // the archive to that actual host wire spelling, not to a guessed JSON.
      if(normal===1){yield* tool('ctx_history',{},'{"action":"search","query":"INPUT_MARKER|high=\ud800|low=\udc00|emoji=😀|  spaces  "}');return}
      result('input-units-echo',last);yield* out('INPUT_UNITS_SEED');return
    }
    if(plan.phase==='inputUnitsResume'){
      if(normal===1){yield* tool('ctx_history',{action:'read',id:plan.readSeq,field:'input'});return}
      result('input-units-original',last);yield* out('INPUT_UNITS_DONE');return
    }
    if(plan.phase==='unicodeSeed'){
      if(normal===1){yield* ptc('await tools.fixture_echo('+JSON.stringify({value:unicodeSample})+');');return}
      if(normal===2){yield* ptc('inspect(await tools.read({file_path:"second.log",limit:1000}));');return}
      if(normal===3){yield* ptc(probe('ctx_ledger_append',book()));return}
      result('unicode-book',last);yield* out('UNICODE_SEED_DONE');return
    }
    if(plan.phase==='unicodeResume'){
      if(normal===1){yield* tool('ctx_history',{action:'search',role:'tool',tool:'fixture_echo',query:'ALIAS_MARKER',allWindows:true});return}
      if(normal===2){result('unicode-search',last);yield* tool('ctx_history',{action:'read',id:plan.readSeq,field:'raw'});return}
      if(normal===3){result('unicode-raw',last);yield* tool('ctx_history',{action:'read',id:plan.readSeq,field:'text'});return}
      result('unicode-text',last);yield* out('UNICODE_RESUMED');return
    }
    if(plan.phase==='workerSeed'){
      // Four real, bounded PTC programs: every subcall traverses the official
      // bridge and emits its own durable start/result events. A synthetic
      // read-only fixture binding returns tiny text; no huge prompt generated.
      if(normal<=4){
        const b=(normal-1)*1050
        const code='for(let i=0;i<1050;i+=25){await Promise.all(Array.from({length:25},(_,j)=>tools.fixture_echo({value:'+
          (normal===1?'(i+j===0?'+JSON.stringify(workerMarker)+':"event-"+(i+j))':'"event-"+('+b+'+i+j)')+'})));}'
        yield* tool('run_code',{code,description:'Generate real nested PTC dispatch events',timeoutMs:120000});return
      }
      if(normal===5){yield* ptc('inspect(await tools.read({file_path:"second.log",limit:1000}));');return}
      if(normal===6){yield* ptc(probe('ctx_ledger_append',book()));return}
      result('worker-book',last);trace({kind:'nested-dispatch-count',count:fixtureSettled});yield* out('WORKER_SEED_DONE');return
    }
    if(plan.phase==='workerResume'){
      if(normal===1){trace({kind:'worker-checkpoint',workerThreads,req:checkpoint.includes(req),next:checkpoint.includes(next)})
        yield* ptc(probe('ctx_history',{action:'read',id:plan.readSeq,field:'raw'}));return}
      if(normal===2){
        result('worker-original',last);
        if(plan.otherMarker){yield* ptc(probe('ctx_history',{action:'search',query:plan.otherMarker,allWindows:true}));return}
      }
      else if(plan.otherMarker)result('parallel-isolation',last)
      yield* out('WORKER_RESUMED');return
    }
    if(plan.phase==='migrationLargeReport'){
      if(normal===1){yield* ptc(probe('ctx_history',{action:'read',id:plan.readSeq,field:'raw'}));return}
      if(normal===2){result('large-migrated-original',last);yield* ptc(probe('ctx_ledger_read',{view:'home'}));return}
      if(normal===3){result('large-migrated-ledger',last);yield* ptc('inspect(await tools.read({file_path:"second.log",limit:1000}));');return}
      if(normal===4){yield* ptc(probe('ctx_ledger_append',book({text:'Confirmed '+req+'; after upgrade verified latest diagnostic.'})));return}
      result('large-migrated-book',last);yield* out('LARGE_MIGRATION_CONTINUED');return
    }
    if(plan.phase==='parallelSeed'){
      if(normal===1){yield* ptc('inspect(await tools.read({file_path:"parallel-b.log",limit:1000}));');return}
      if(normal===2){yield* ptc(probe('ctx_ledger_append',book({text:'Only session B owns its separate diagnostic.'})));return}
      result('parallel-book',last);yield* out('PARALLEL_SEED');return
    }
    if(plan.phase==='parallelResume'){
      if(normal===1){yield* ptc(probe('ctx_history',{action:'read',id:plan.readSeq,field:'raw',limit:1000}));return}
      if(normal===2){result('parallel-own-original',last);yield* ptc(probe('ctx_history',{action:'search',query:plan.otherMarker,allWindows:true}));return}
      result('parallel-isolation',last);yield* out('PARALLEL_RESUMED');return
    }
    if(plan.phase==='migrationNativeReport'){
      if(normal===1){yield* tool('ctx_history',{action:'read',id:plan.readSeq,field:'raw',offset:0,limit:1000});return}
      if(normal===2){result('native-restored-raw',last);yield* tool('ctx_ledger_read',{view:'home'});return}
      result('native-restored-ledger',last);yield* out('NATIVE_RESUMED');return
    }
    if(plan.phase==='emergencySeed'){
      if(normal===1){yield* tool('read',{file_path:'second.log',limit:1000});return}
      if(normal===2){yield* tool('ctx_context',{action:'emergency'});return}
      result('model-emergency-probe',last);yield* out('EMERGENCY_SEED_DONE');return
    }
    if(plan.phase==='emergencyResume'){
      if(normal===1){yield* tool('ctx_history',{action:'read',id:plan.readSeq,field:'raw',offset:0,limit:1200});return}
      result('emergency-original',last);yield* out('EMERGENCY_RESUMED');return
    }
    if(['noBookSeed','priorExplicitCap'].includes(plan.phase)){
      if(normal===1){yield* tool('read',{file_path:'second.log',limit:1000});return}
      yield* out('NO_LEDGER');return
    }
    if(plan.phase==='repeat'){
      if(normal<=5){yield* tool('read',{file_path:'original.log',limit:1});return}
      yield* out('REPEATED_READS_DONE');return
    }
    if(plan.phase==='postAuditKill')throw Error('Should terminate child before next model call')
    yield* out('REPORT_DONE')
  }
}
export function apply(ctx){
  ctx.llm.registerAdapter(['ctx-regression'],new Adapter(ctx))
  if(plan.phase.startsWith('orderedImage')){
    let first=true;
    ctx.on('agent/pre-step',async(_event,next)=>{
      const decision=await next();
      if(!first||decision.kind!=='enter')return decision;
      first=false;
      const attachment=await ctx.get('attachments').saveImage({name:'real-pressure-fixture.png',mediaType:'image/png',
        data:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoMF4EAAKMAVbSH4I3AAAAAElFTkSuQmCC','base64')});
      return {...decision,messages:decision.messages.map(m=>m.source.kind==='user'?{...m,content:[...m.content,{type:'image',attachment}]}:m)};
    });
  }
  if(['runtimeRebuildSeed','runtimeRebuildSwitch'].includes(plan.phase))
    ctx.get('systemPrompt').context({name:'fixture-replay-context',order:500,interpolate:false,
      text:'RETAINED_RUNTIME_MUST_REAPPEAR '+('Static runtime projection. '.repeat(1000))});
  if(plan.phase==='obsoleteSystemSeed')ctx.get('systemPrompt').section({name:'fixture-obsolete',order:499,interpolate:false,
    text:'OLD_SYSTEM_NEEDS_REBUILD '+('Past test instruction that was provided by an earlier session-only setup. '.repeat(2400))});
  if(plan.phase==='withdrawAdmission')ctx.on('agent/pre-step',async(_payload,next)=>({...await next(),kind:'enter',messages:[]}));
  if(plan.phase==='regionBounds'){
    let checked=false;
    ctx.on('agent/pre-step',async({agent,signal},next)=>{
      if(!checked){
        checked=true;
        try{await ctx.get('compaction').compactRegion(plan.start,plan.end,agent,signal);trace({kind:'middle-range',accepted:true})}
        catch(e){trace({kind:'middle-range',accepted:false,reason:String(e.message)})}
      }
      return next();
    });
  }
  if(plan.phase==='regionProbe'){
    let done=false
    ctx.on('agent/pre-step',async({agent,signal},next)=>{
      if(!done){
        done=true
        await ctx.get('compaction').compactRegion(plan.start,plan.end,agent,signal)
        trace({kind:'public-explicit-region',start:plan.start,end:plan.end})
      }
      return next()
    })
  }
  if(plan.phase==='impossibleSwitchReserve')ctx.on('agent/request',async(_event,next)=>({...await next(),maxTokens:40000}));
  if(plan.phase==='lateSwitchControls')ctx.on('agent/request',async(_event,next)=>({...await next(),maxTokens:30000}))
  if(plan.phase==='priorExplicitCap')ctx.on('agent/request',async(_event,next)=>({...await next(),maxTokens:28000}))
  if(plan.phase==='lateCap'){
    // Real DSH late per-request override, after pre-step projection but before
    // its prepared request reaches the actual adapter's output-cap fitter.
    ctx.on('agent/request',async(_event,next)=>({...await next(),maxTokens:25000}))
  }
  if(plan.phase==='dynamicEnvelope'){
    ctx.get('systemPrompt')?.section({name:'fixture-dynamic-envelope',order:499,interpolate:false,
      text:'DYNAMIC_SYSTEM_MARKER '+('Synthetic diagnostic constraints for an actual host prompt contribution. '.repeat(1250))})
    ctx.tools.register(defineTool({name:'dynamic_fixture',host:'independent',
      description:'DYNAMIC_TOOL_MARKER '+('A new model-visible test tool schema description. '.repeat(80)),
      parameters:{value:{type:'string',required:true}},output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},
      isConcurrencySafe:()=>true,execute:async({value})=>value}))
  }
  if(plan.phase==='ptcCrash'){
    // The official PTC logging waterfall runs AFTER the real write settles,
    // but before its settlement event is appended. Preserve the start event
    // durably and kill only this disposable host at that exact uncertainty.
    ctx.on('tools/ptc-dispatch-log',async(dispatch,next)=>{
      if(dispatch.name==='write'&&!dispatch.isError&&readFileSync('ptc-crash.js','utf8')===crashLine+'\n'){
        const dur=await ctx.sessions.flush(dispatch.agent.session)
        trace({kind:'kill-after-ptc-write-before-settle',subCallId:dispatch.subCallId,flushConfirmed:dur===true,physicalWrite:true})
        if(dur===true)process.kill(process.pid,'SIGKILL')
      }
      return next()
    })
  }
  if(['workerSeed','unicodeSeed'].includes(plan.phase)){
    ctx.tools.register(defineTool({
      name:'fixture_echo',description:'Test-only read-only synthetic observation',
      host:'independent',parameters:{value:{type:'string',required:true}},
      output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},
      isConcurrencySafe:()=>true,
      execute:async({value})=>value,
    }))
  }
  if(plan.phase==='workerResume'){
    // No patch to the plugin, host or worker. Observe the actual worker_threads
    // async resource synchronously and attest its constructor callsite.
    const hook=createHook({init(_id,type){
      if(type==='WORKER'&&inCompaction&&/[/\\]performance[/\\]dispatch\.js/.test(new Error().stack||''))workerThreads++
    }})
    hook.enable();ctx.effect(()=>()=>hook.disable(),'observe test handoff worker')
  }
  ctx.on('agent/created',async({agent:a})=>{
    if(plan.phase==='liveChildCheckpoint'&&a.session.header.origin==='subagent'){
      trace({kind:'child-started',id:a.id,parent:a.session.header.parentSession});return
    }
    agent=a
    // Align the agent-created INITIALIZATION maintenance, not the subsequent
    // idle callback: waiting after that callback would let headless's queued
    // prompt wake the agent before the actual human maintenance command.
    if(plan.barrierDir){
      writeFileSync(join(plan.barrierDir,plan.phase+'.ready'),'ready')
      const until=Date.now()+20000
      while(!existsSync(join(plan.barrierDir,plan.peer+'.ready'))){
        if(Date.now()>until)throw Error('Peer host did not reach initialization barrier')
        await new Promise(r=>setTimeout(r,10))
      }
      trace({kind:'parallel-barrier'})
    }
    const control=async()=>{for(const line of plan.commands||[])await command(ctx,line)}
    if((plan.commands||[]).some(x=>x==='/compact'||x==='/ctx-mod switch'||x==='/ctx-mod compact'||x==='/ctx-mod emergency confirm')){
      idleControls=agent.whenIdle().then(control);void idleControls.catch(()=>{});return
    }
    await control()
  })
  ctx.on('session/event',(session,e)=>{
    if(e.type==='compaction/start')inCompaction=true
    if(e.type==='compaction/end')inCompaction=false
    if(plan.phase==='workerSeed'&&['tool/ptc-dispatch','tool/ptc-dispatch-start'].includes(e.type)&&e.data.name==='fixture_echo'){
      if(e.type==='tool/ptc-dispatch')fixtureSettled++
      if(e.data.arguments?.value!==workerMarker)return // counts are audited against durable host log
    }
    if(e.type==='tool/ptc-dispatch'||e.type==='tool/ptc-dispatch-start'){
      trace({kind:'ptc-event',type:e.type,seq:e.seq,name:e.data.name,args:e.data.arguments,error:e.data.isError,content:JSON.stringify(e.data.content||[]).slice(0,500)})
      if(e.type==='tool/ptc-dispatch'&&e.data.name==='read'&&e.data.arguments?.file_path==='ptc-fixture.js')readSeq=e.seq
    }
    if(e.type==='compaction/prune'&&pruneSeq===undefined)pruneSeq=e.data.shadowedSeqs[0]
    if(e.type==='compaction/end'&&!e.data.error)checkpointEnded=true
    if(plan.phase==='postAuditKill'&&checkpointEnded&&e.type==='step/start'){
      trace({kind:'killed-after-audit',seq:e.seq,pressure:ctx.tokenMeter.measure(session).totalTokens})
      process.kill(process.pid,'SIGKILL') // disposable host process only
    }
    if(e.type.startsWith('compaction/')||e.type==='user/message'&&e.data?.source?.kind==='compact-checkpoint'){
      trace({kind:'host-event',type:e.type,seq:e.seq,id:e.data?.compactionId,error:e.data?.error,shadowed:e.data?.shadowedSeqs,pressure:ctx.tokenMeter.measure(session).totalTokens})
    }
  })
}
