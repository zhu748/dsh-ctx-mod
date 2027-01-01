// Local scripted adapter only; all PTC dispatch, ledgers, checkpoints, persistence
// and browser rendering still belong to the actual CTX preset and official host.
import {createRequire} from 'node:module'
import {appendFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
const {LlmAdapter}=await import(pathToFileURL(createRequire(process.env.E2E_DSH_BIN).resolve('@deepseek-ai/dsh-llm')))
export const name='ctx-web-handoff-fixture'
export const inject=['llm']
const trace=data=>appendFileSync(process.env.E2E_TRACE,JSON.stringify(data)+'\n')
class Adapter extends LlmAdapter {
  async listModels(provider){return [await this.resolveModel(provider,'large')]}
  async resolveModel(provider,id){return {id,provider,name:id,context:{contextWindow:40000},defaultMaxTokens:2000}}
  async *stream(options){
    const texts=m=>m?.content.filter(b=>b.type==='text').map(b=>b.text).join('')||''
    const human=options.messages.findLast(m=>m.source?.kind==='user')
    const stage=texts(human).match(/WEB_(AUTO|CHECK|PANEL|NATIVE|FINAL)/)?.[1]
    const checkpoint=texts(options.messages.findLast(m=>m.source?.kind==='compact-checkpoint'))
    trace({purpose:options.purpose||'conversation',stage,checkpoint})
    if(options.purpose||!stage)throw Error('Unexpected model call: '+(options.purpose||texts(human).slice(0,50)))
    const lastTool=options.messages.slice(options.messages.indexOf(human)+1).filter(m=>m.role==='tool')
    if(!['CHECK','FINAL'].includes(stage)&&lastTool.length<2){
      const action=lastTool.length===0?'inspect(await tools.read({file_path:"observations.log",limit:1000}))':
        'inspect(await tools.ctx_ledger_append('+JSON.stringify({task_id:'review',title:'Handoff preview',status:'in_progress',
          text:'Verified the '+stage+' observations.',next_step:'NEXT_'+stage+': preserve  α spacing.'})+'))'
      const id=stage+'-'+lastTool.length,name='run_code',args=JSON.stringify({code:action,description:'Read or record synthetic observations'})
      yield {type:'block-start',index:0,blockType:'tool-call'}
      yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:args}
      yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:args}}
      yield {type:'finish',reason:{kind:'tool-calls'}};return
    }
    const text='READY_'+stage
    yield {type:'block-start',index:0,blockType:'text'}
    yield {type:'text-delta',index:0,text}
    yield {type:'block-end',index:0,block:{type:'text',text}}
    yield {type:'finish',reason:{kind:'stop'}}
  }
}
export function apply(ctx){ctx.llm.registerAdapter(['ctx-e2e'],new Adapter())}
