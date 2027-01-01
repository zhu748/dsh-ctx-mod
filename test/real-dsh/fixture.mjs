// Test-only deterministic provider. No credential, network endpoint, or generated summary.
// Loaded by a disposable real DSH profile, never by the installed plugin.
import { createRequire } from 'node:module'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const { LlmAdapter } = await import(pathToFileURL(createRequire(process.env.E2E_DSH_BIN).resolve('@deepseek-ai/dsh-llm')))
export const name = 'ctx-mod-e2e-fixture'
export const inject = ['llm','commands','tokenMeter']
const plan = JSON.parse(process.env.E2E_PLAN)
const trace = data => appendFileSync(process.env.E2E_TRACE, JSON.stringify({ phase: plan.phase, ...data })+'\n')
const needle = 'E2E_ORIGINAL_B42'
const original = needle + ': exit=19; path=fixtures/α.log;  preserve  both  spaces.'
const requirement = 'UTC timestamps are mandatory'
const next = 'NEXT_STEP_C75: preserve the parser order'
let agent, calls = 0, foundId, idleControls
const cmd = async (ctx,line) => {
  const run = await ctx.commands.execute(agent,line,[],AbortSignal.timeout(10000))
  trace({kind:'command',line,result:run?.result,pressure:ctx.tokenMeter.measure(agent.session).totalTokens})
  if (!run || run.result.kind !== 'success') throw Error('Command '+line+' failed: '+JSON.stringify(run))
}
const textOf = m => m?.content?.filter(b=>b.type==='text').map(b=>b.text).join('\n') || ''
function* textOutput(text) {
  yield { type:'block-start',index:0,blockType:'text' }
  yield { type:'text-delta',index:0,text }
  yield { type:'block-end',index:0,block:{type:'text',text} }
  yield { type:'finish',reason:{kind:'stop'} }
}
function* toolOutput(name,args) {
  const id = 'fixture-'+plan.phase+'-'+calls
  const arg = JSON.stringify(args)
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:arg}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:arg}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}
class Adapter extends LlmAdapter {
  constructor(ctx) { super(); this.ctx=ctx }
  async listModels(provider) { return Promise.all(['large','small'].map(id=>this.resolveModel(provider,id))) }
  async resolveModel(provider,id) {
    return {provider,id,name:id,context:{contextWindow:id==='small' ? 100000:200000},defaultMaxTokens:20000}
  }
  async *stream(options) {
    const lastTool = options.messages.findLast(m=>m.role==='tool')
    const checkpoint=options.messages.filter(m=>m.source?.kind==='compact-checkpoint').map(textOf).join('\n')
    trace({kind:'stream',purpose:options.purpose || 'conversation',model:options.model,
      call:++calls,pressure:this.ctx.tokenMeter.measure(agent.session).totalTokens,
      checkpoints:options.messages.filter(m=>m.source?.kind==='compact-checkpoint').length,
      hasRequirement:checkpoint.includes(requirement),hasNext:checkpoint.includes(next),
      lastToolSample:textOf(lastTool).slice(0,2000),
      tools:calls===1?options.tools?.map(t=>t.name):undefined})
    if (options.purpose==='compaction' && plan.phase==='fallback') {
      yield* textOutput('TEST_MODEL_FALLBACK: previously observed parser progress');return
    }
    if (idleControls) await idleControls
    if (options.purpose) throw Error('Unexpected secondary model call: '+options.purpose)
    if (calls>9) throw Error('Unexpected model request loop')
    if(plan.phase==='codeSeed') {
      const file='parser-fixture.js', line='export const timestampZone = "UTC";'
      if(calls===1){yield* toolOutput('write',{file_path:file,content:line+'\n'});return}
      if(calls===2){yield* toolOutput('read',{file_path:file});return}
      if(calls===3){
        if(!textOf(lastTool).includes(line))throw Error('Created source file did not match')
        yield* toolOutput('read',{file_path:'original.log',limit:1000});return
      }
      if(calls===4){yield* toolOutput('ctx_ledger_append',{task_id:'coding',status:'in_progress',title:'Finish timestamp parser',text:'Created parser-fixture.js and verified its UTC constant.',next_step:'Add the log version export.',anchors:[{path:file,match:line,note:'verified source line'}]});return}
      if(!textOf(lastTool).includes('#L'))throw Error('Failed to log coding work: '+textOf(lastTool))
      yield* textOutput('INITIAL_IMPLEMENTATION_OK');return
    }
    if(plan.phase==='codeResume') {
      const source='export const timestampZone = "UTC";'
      if(calls===1){
        if(!checkpoint.includes('parser-fixture.js') || !checkpoint.includes('Add the log version export.'))throw Error('Missing file/next action in handoff')
        trace({kind:'coding-handoff',hasExactAnchor:checkpoint.includes(source)})
        yield* toolOutput('read',{file_path:'parser-fixture.js'});return
      }
      if(calls===2){
        if(!textOf(lastTool).includes(source))throw Error('Existing source was not readable after checkpoint')
        yield* toolOutput('edit',{file_path:'parser-fixture.js',old_string:source,new_string:source+'\nexport const logVersion = 2;'});return
      }
      yield* textOutput('CONTINUED_IMPLEMENTATION_OK');return
    }
    if (plan.phase==='smoke') {yield* textOutput('OK');return}
    if (['seed','cycle','switchcase','manualseed','crashseed'].includes(plan.phase)) {
      const fresh = plan.phase==='seed'
      if (calls===1) {yield* toolOutput('read',{file_path:fresh?'original.log':'second.log',limit:1000});return}
      if (calls===2) {
        if (fresh && !textOf(lastTool).includes(original)) throw Error('Actual read did not return expected exact source line')
        yield* toolOutput('ctx_ledger_append',{task_id:'parser',title:'Timestamp parser',status:'in_progress',text:'Confirmed: '+requirement+'. Examined fixture output.',next_step:next,anchors:[]});return
      }
      if (calls===3 && plan.phase==='switchcase') {
        await cmd(this.ctx,'/ctx-mod threshold 12%')
        agent.model.select({provider:'ctx-e2e',model:'small'})
        yield* toolOutput('ctx_ledger_read',{view:'home'});return
      }
      if (calls===3 && fresh) {
        // Human control plane called between two steps of the SAME live process.
        await cmd(this.ctx, '/ctx-mod json');await cmd(this.ctx, '/ctx-mod threshold '+plan.lower)
        yield* toolOutput('ctx_ledger_read',{view:'home'});return
      }
      yield* textOutput('PHASE_OK '+plan.phase+' '+next);return
    }
    if(plan.phase==='fallbackPrep' && calls===1){yield* toolOutput('read',{file_path:'second.log',limit:1000});return}
    if (plan.phase==='retrieve' || plan.phase==='recover') {
      if(calls===1){yield* toolOutput('ctx_history',{action:'search',query:needle,role:'tool',limit:10});return}
      if(calls===2){
        const res=textOf(lastTool); const id=extractId(res)
        if(!id)throw Error('No tool history id in '+res.slice(0,1500))
        foundId=id;yield* toolOutput('ctx_history',{action:'read',id,field:'raw',offset:0,limit:2000});return
      }
      if(calls===3){
        const raw=textOf(lastTool)
        if(!raw.includes(original))throw Error('Read by stable id did not return exact Unicode/spacing')
        trace({kind:'original',foundId,original});yield* textOutput('RECOVERED '+original);return
      }
    }
    yield* textOutput('PHASE_OK '+plan.phase)
  }
}
function extractId(text) {
  return Number(text.match(/^#(\d+)\b/m)?.[1])
}
export function apply(ctx) {
  ctx.llm.registerAdapter(['ctx-e2e'],new Adapter(ctx))
  ctx.on('agent/created',async ({agent:a})=>{
    agent=a
    if(plan.commands?.includes('/compact')) {
      // agent/created itself holds initialization maintenance. Dispatch the human
      // command at the first idle boundary, before headless starts its new turn.
      idleControls=agent.whenIdle().then(async()=>{for(const line of plan.commands)await cmd(ctx,line)})
      void idleControls.catch(()=>{});return
    }
    for(const line of plan.commands || []) await cmd(ctx,line)
  })
  ctx.on('session/event',(session,e)=>{
    if(e.type.startsWith('compaction/')||e.type==='user/message'&&e.data?.source?.kind==='compact-checkpoint') {
      const pressure = ctx.tokenMeter.measure(session).totalTokens
      if (plan.phase==='crash' && e.type==='compaction/start') {
        trace({kind:'kill-at-host-start',seq:e.seq,pressure})
        process.kill(process.pid,'SIGKILL') // disposable child process only
      }
      trace({kind:'audit',type:e.type,seq:e.seq,id:e.data?.compactionId,pressure,error:e.data?.error,shadowedSeqs:e.data?.shadowedSeqs,replacement:e.type==='user/message',source:e.data?.source?.kind})
    }
  })
}
