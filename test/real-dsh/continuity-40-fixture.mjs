// A provider-only script in a disposable official DSH profile. All durable
// events/approvals/commands, tools, compactions and request assembly are DSH's.
import {createRequire} from 'node:module'
import {appendFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
const {LlmAdapter}=await import(pathToFileURL(createRequire(process.env.E2E_DSH_BIN).resolve('@deepseek-ai/dsh-llm')))
export const name='ctx-continuity-40-provider'
export const inject=['llm','commands']
const plan=JSON.parse(process.env.E2E_PLAN)
const trace=row=>appendFileSync(process.env.E2E_TRACE,JSON.stringify({phase:plan.phase,...row})+'\n')
const text=m=>(m?.content??[]).filter(b=>b.type==='text').map(b=>b.text).join('\n')
let calls=0,original,decisionId,correctionSeq,sourceId
function* say(s){
  yield {type:'block-start',index:0,blockType:'text'}
  yield {type:'text-delta',index:0,text:s}
  yield {type:'block-end',index:0,block:{type:'text',text:s}}
  yield {type:'finish',reason:{kind:'stop'}}
}
function* tool(name,args){
  const id='t-'+plan.phase+'-'+calls,argv=JSON.stringify(args)
  trace({kind:'call',name})
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:argv}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:argv}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}
const stage=n=>tool('ctx_ledger_append',{task_id:'report',title:'Check the local build report',status:'in_progress',text:'Checked the local fixture for stage '+n+'.',next_step:'Verify STEP_'+n+'_NEXT against the archived source.'})
class Provider extends LlmAdapter{
  async listModels(provider){return [await this.resolveModel(provider,'build')]}
  async resolveModel(provider,id){return {provider,id,name:id,context:{contextWindow:48000},defaultMaxTokens:4096}}
  async *stream(opts){
    ++calls
    const source=opts.messages.filter(m=>m.role==='user'&&m.source?.kind==='user').map(text)
    const cp=opts.messages.filter(m=>m.source?.kind==='compact-checkpoint').map(text)
    trace({kind:'stream',call:calls,purpose:opts.purpose??'conversation',realUsers:source,checkpoints:cp})
    if(opts.purpose||calls>8)throw Error('Unexpected extra request '+opts.purpose)
    const last=opts.messages.findLast(m=>m.role==='tool'),body=text(last)
    if(plan.phase==='seed'){
      if(calls===1){yield* tool('read',{file_path:'archive.log',limit:1000});return}
      if(calls===2){trace({kind:'source',observed:/BUILD_RECEIPT=\S+/.test(body)});yield* stage(0);return}
      if(calls===3){trace({kind:'ledger',body});yield* say('Should I copy the report to a shared folder? Actually, I withdraw that question. There is no decision to make about copying it.');return}
    }
    if(plan.phase==='answer'){
      if(calls===1){yield* tool('ctx_ledger_read',{view:'decisions'});return}
      if(calls===2){trace({kind:'decisions',body});yield* tool('ctx_ledger_read',{view:'decisions',query:'detailed run report'});return}
      if(calls===3){trace({kind:'filtered',body});yield* stage(1);return}
      if(calls===4){trace({kind:'ledger',body});yield* say('The report is still local.');return}
    }
    if(plan.phase==='correct'){
      if(calls===1){yield* tool('ctx_ledger_read',{view:'decisions'});return}
      if(calls===2){
        const lines=body.split('\n').filter(l=>/^D\d+-/.test(l))
        decisionId=lines.find(l=>/\] Always write a detailed run report\./.test(l))?.match(/^D\d+-[\da-f]+/)?.[0]
        correctionSeq=Number(lines.find(l=>/\] I withdraw /.test(l))?.match(/\[#(\d+)\]/)?.[1])
        if(!decisionId||!Number.isSafeInteger(correctionSeq))throw Error('Cannot locate both prior rule and actual later human correction in '+body)
        yield* tool('ctx_context',{action:'decision_revoke',id:decisionId,correction_seq:correctionSeq});return
      }
      if(calls===3){trace({kind:'revoke',body,decisionId,correctionSeq});yield* stage(2);return}
      if(calls===4){trace({kind:'ledger',body});yield* say('I recorded the withdrawal.');return}
    }
    if(plan.phase.startsWith('build')){
      if(calls===1){yield* tool('read',{file_path:'build.log',limit:1000});return}
      if(calls===2){trace({kind:'buildRead',ok:body.includes('Build verification run')});yield* stage(plan.phase);return}
      if(calls===3){trace({kind:'ledger',body});yield* say('Stage verified.');return}
    }
    if(plan.phase==='resume'){
      if(calls===1){yield* tool('ctx_ledger_read',{view:'decisions'});return}
      if(calls===2){trace({kind:'decisions',body});yield* tool('ctx_history',{action:'search',tool:'read',role:'tool',query:'BUILD_RECEIPT=',allWindows:true,limit:8});return}
      if(calls===3){
        sourceId=Number(body.match(/^#(\d+)\b/m)?.[1]);if(!Number.isSafeInteger(sourceId))throw Error('No history receipt source: '+body)
        yield* tool('ctx_history',{action:'read',id:sourceId,field:'text',limit:2000});return
      }
      if(calls===4){
        original=body.match(/BUILD_RECEIPT=(\S+)/)?.[1]
        // The fixture has no report path in its plan: require the user's
        // actual last input to survive, not a semantically similar summary.
        const dest=source.at(-1)?.match(/Save the receipt to (result-[a-z0-9]+\.txt)\./)?.[1]
        if(!original||!dest)throw Error('Original receipt or latest human output filename absent')
        trace({kind:'restored',sourceId})
        yield* tool('write',{file_path:dest,content:original+'\n'});return
      }
      if(calls===5){yield* say('The receipt is saved.');return}
    }
    throw Error('unexpected phase/call '+plan.phase+'/'+calls)
  }
}
export function apply(ctx){
  ctx.llm.registerAdapter(['ctx-40'],new Provider())
  ctx.on('agent/created',async({agent})=>{
    if(plan.threshold){const r=await ctx.commands.execute(agent,'/ctx-mod threshold '+plan.threshold,[],AbortSignal.timeout(10000));if(r?.result?.kind!=='success')throw Error('threshold command failed')}
    const r=await ctx.commands.execute(agent,'/ctx-mod json',[],AbortSignal.timeout(10000))
    if(r?.result?.kind!=='success')throw Error('status command failed')
    const v=JSON.parse(r.result.text)
    trace({kind:'status',threshold:v.thresholdRatio,thresholdTokens:v.thresholdTokens,logs:v.logs})
  })
}
