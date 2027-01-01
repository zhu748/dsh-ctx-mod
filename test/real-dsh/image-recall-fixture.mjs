// Real official SDK + local scripted model. The fixture reads bytes ONLY
// through the host attachment service; the production plugin is not patched.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {appendFileSync,readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
const req=createRequire(process.env.E2E_DSH_BIN)
const {LlmAdapter,LlmError,IMAGE_OFFLOAD_REQUIRED_CODE,projectOffloadedImages,offloadedImageText}=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-llm')))
export const name='ctx-image-recall-fixture'
export const inject=['llm','attachments']
const plan=JSON.parse(process.env.E2E_IMAGE_PLAN)
const trace=o=>appendFileSync(process.env.E2E_TRACE,JSON.stringify({host:plan.host,...o})+'\n')
const text=m=>m?.content?.filter(b=>b.type==='text').map(b=>b.text).join('\n')||''
const refs=m=>m?.content?.filter(b=>b.type==='image').map(b=>b.attachment)||[]
const sha=data=>createHash('sha256').update(data).digest('hex')
let agent,phase,step=0,listed,chosen,active,budgetRetry=false
function* output(value){yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:value};yield {type:'block-end',index:0,block:{type:'text',text:value}};yield {type:'finish',reason:{kind:'stop'}}}
function* tool(name,args){
  const id='image-fixture-'+plan.host+'-'+phase+'-'+step,argument=JSON.stringify(args)
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:argument}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:argument}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}
function invoke(options,name,args,kind='normal'){
  if(options.tools?.some(t=>t.name===name))return tool(name,args)
  assert.ok(options.tools?.some(t=>t.name==='run_code'),'no native or PTC access')
  const expr='await tools.'+name+'('+JSON.stringify(args)+')'
  let code='inspect('+expr+')'
  if(kind==='json')code='inspect(JSON.stringify('+expr+'))'
  if(kind==='image')code='inspect(('+expr+').image)'
  if(kind==='failure')code='try { const v='+expr+'; inspect("UNEXPECTED_SUCCESS"); inspect(v); } catch(e) { inspect(String(e)); }'
  return tool('run_code',{code,description:'Local image-recall test'})
}
const book=(o)=>({task_id:'pictures',title:'Inspect uploaded screenshot',status:'in_progress',text:'Observed original screenshots and comparison file. Verified original visual evidence.',next_step:'Return to exact historical screenshots if needed.',...o})
function jsonResult(m){
  const body=text(m)
  try { const o=JSON.parse(body);return typeof o==='string'?JSON.parse(o):o }
  catch {throw Error('Could not parse list response: '+body.slice(0,1400))}
}
function assertImage(v,expected,label){
  assert.equal(v.length,1,label+' expected one typed image')
  assert.equal(v[0].digest,expected.digest,label+' normalized bytes differ')
  assert.deepEqual(v[0].ref,expected.ref,label+' attachment reference changed')
  trace({kind:'verified-recall',phase,label,sourceId:expected.id,index:expected.index,digest:v[0].digest,ref:v[0].ref})
}
function assertFailure(m,observed,label,pattern){
  assert.equal(observed.length,0,label+' must never return an image')
  const body=text(m)
  assert.ok(!body.includes('UNEXPECTED_SUCCESS')&&body.length>0&&pattern.test(body),label+' did not produce explicit rejection: '+body)
  trace({kind:'verified-denial',phase,label,body:body.slice(0,600)})
}
const sourceKeys=items=>items.map(({id,index})=>id+':'+index)
function checkPage(page,expected){
  assert.equal(page.action,'list');assert.ok(Array.isArray(page.items));assert.deepEqual(sourceKeys(page.items),[expected.id+':'+expected.index])
  const item=page.items[0]
  for(const k of ['name','mediaType','width','height','bytes']) assert.equal(item[k],expected.ref[k],'list metadata mismatch '+k)
  assert.ok(Object.keys(item).every(k=>['id','index','role','window','name','mediaType','width','height','bytes'].includes(k)),'list must not leak raw attachment handles or paths')
  assert.equal(item.role,'user')
}
class Adapter extends LlmAdapter{
  constructor(ctx){super();this.ctx=ctx}
  async listModels(provider){return [await this.resolveModel(provider,'vision'),await this.resolveModel(provider,'text')]}
  async resolveModel(provider,id){
    if(['seed','native-seed'].includes(plan.host)){
      this.fileUpload??=this.ctx.attachments.saveFile({name:'uploaded-coding-notes.txt',data:new TextEncoder().encode('ONLY_IN_ORIGINAL_FILE_c3e1')})
        .then(ref=>trace({kind:'saved-file',ref}))
      await this.fileUpload
    }
    return {provider,id,name:id,context:{contextWindow:200000},defaultMaxTokens:1000,inputModalities:id==='text'?['text']:['text','image']}}
  async originals(message){
    const out=[]
    for(const ref of refs(message)){
      const stored=await this.ctx.attachments.readImage(ref)
      assert.deepEqual(stored.ref,ref)
      const digest=sha(stored.data);assert.equal(ref.attachmentId,'sha256:'+digest)
      out.push({ref,digest})
    }
    return out
  }
  async *stream(options){
    trace({kind:'model-call',purpose:options.purpose??'conversation',model:options.model})
    assert.ok(!options.purpose,'unexpected auxiliary/model summary call: '+options.purpose)
    // Mirror a provider's documented image/offload serialization before
    // inspecting what the local model would see; never read omitted images.
    options={...options,messages:projectOffloadedImages(options.messages,ref=>offloadedImageText(ref))}
    const last=options.messages.findLast(m=>m.role==='tool'),users=options.messages.filter(m=>m.role==='user'&&m.source?.kind==='user')
    const turn=users.findLast(m=>/\[PHASE:[a-zA-Z0-9_-]+\]/.test(text(m))),current=/\[PHASE:([a-zA-Z0-9_-]+)\]/.exec(text(turn))?.[1]
    assert.ok(current,'no scripted current user turn')
    if(current!==phase){phase=current;step=0;chosen=undefined;listed=undefined;active=undefined}
    ++step
    assert.ok(step<=25)
    const ck=options.messages.filter(m=>m.source?.kind==='compact-checkpoint').map(text).join('\n')
    const observed=await this.originals(last)
    trace({kind:'request',phase,step,route:options.model,checkpoint:ck.slice(0,12000),toolNames:options.tools?.map(t=>t.name),allRefs:options.messages.flatMap(refs).map(r=>r.attachmentId),lastImages:observed,lastText:text(last).slice(0,12000)})
    const call=(...args)=>invoke(options,...args)
    if(phase==='seedA'||phase==='seedB'||phase==='seedNative'){
      if(step===1){
        const expect=phase==='seedA'?2:phase==='seedB'?1:0
        const seen=await this.originals(turn)
        if(phase==='seedA'&&budgetRetry){
          assert.equal(seen.length,1,'one omitted occurrence must be text only on the retried route')
          trace({kind:'verified-offload-retry',remaining:seen.map(x=>x.digest)})
          yield*call('read_image',{file_path:'comparison.png'});return
        }
        assert.equal(seen.length,expect)
        const e=(await agent.session.readEvents(0,agent.session.seq)).findLast(e=>e.type==='user/message'&&JSON.stringify(e.data.content).includes('[PHASE:'+phase+']'))
        assert.ok(e)
        trace({kind:'source-upload',phase,id:e.seq,images:seen.map((x,i)=>({...x,index:i+1,id:e.seq})),sessionId:agent.session.id})
        if(phase==='seedA'){
          budgetRetry=true;step=0
          throw new LlmError('test fixture image budget',IMAGE_OFFLOAD_REQUIRED_CODE,{offloadImages:1})
        }
        if(phase==='seedB'){yield*call('ctx_ledger_append',book());return}
        yield*call('read_image',{file_path:'comparison.png'});return
      }
      if(step===2&&phase!=='seedB'){
        assert.equal(observed.length,1,'read_image must actually project typed image to model')
        const events=await agent.session.readEvents(0,agent.session.seq)
        const imageEvents=events.flatMap(e=>{
          const c=e.type==='tool/ptc-dispatch'&&e.data.name==='read_image'?e.data.content:e.type==='tool/result'?e.data.message?.content:null
          const r=c?.filter(b=>b.type==='image')?.map(b=>b.attachment)
          return r?.some(v=>v.attachmentId===observed[0].ref.attachmentId)?[{id:e.seq,kind:e.type}]:[]
        })
        assert.ok(imageEvents.length)
        trace({kind:'source-tool',phase,source:imageEvents[0],events:imageEvents,images:observed,sessionId:agent.session.id})
        yield*call('ctx_ledger_append',book());return
      }
      assert.ok(text(last).includes('#L'),'ledger seed failed: '+text(last))
      trace({kind:'booked',phase,text:text(last)})
      if(phase==='seedNative'){
        // A scripted generator, not a claim that public text-only output
        // adapters generate images. The store supplies the actual typed ref.
        const ref=await this.ctx.attachments.saveImage({data:readFileSync('generated-test.png'),mediaType:'image/png',name:'generated-test.png'})
        const {data}=await this.ctx.attachments.readImage(ref)
        trace({kind:'generated-source',ref,digest:sha(data)})
        for(const chunk of output('IMAGE_SEED_DONE '+phase))if(chunk.type!=='finish')yield chunk
        yield {type:'block-start',index:1,blockType:'image'}
        yield {type:'block-end',index:1,block:{type:'image',attachment:ref}}
        yield {type:'finish',reason:{kind:'stop'}};return
      }
      yield*output('IMAGE_SEED_DONE '+phase);return
    }
    const originals=plan.originals??[],source=plan.control
    if(phase==='oldV4Correct'){
      if(step===1){yield*call('ctx_image',{action:'list',role:'tool'},'json');return}
      if(step===2){
        const v=jsonResult(last)
        assert.deepEqual(sourceKeys(v.items).sort(),plan.canonicalControlEvents.map(e=>e.id+':1').sort())
        assert.equal(v.total,plan.canonicalControlEvents.length,'fixed predecessor deduplicates PTC forwarding')
        trace({kind:'old-v4-canonical-tool-images',total:v.total})
        yield*call('ctx_image',{action:'list',role:'user'},'json');return
      }
      const v=jsonResult(last)
      assert.deepEqual(sourceKeys(v.items).sort(),sourceKeys(originals).sort())
      assert.equal(v.total,originals.length,'fixed predecessor retains the host-admitted third upload')
      const truncated=originals.at(-1),restored=v.items.find(x=>x.id===truncated.id&&x.index===truncated.index)
      assert.ok(!truncated.ref.name.isWellFormed())
      assert.equal(restored.name,truncated.ref.name,'fixed predecessor preserves exact truncated display name')
      trace({kind:'old-v4-complete-uploads',total:v.total,exactDisplayName:true})
      yield*output('OLD_V4_CORRECT');return
    }
    if(phase==='oldV4Mismatch'){
      if(step===1){yield*call('ctx_image',{action:'list',role:'tool'},'json');return}
      if(step===2){
        const v=jsonResult(last);assert.deepEqual(sourceKeys(v.items).sort(),plan.controlEvents.map(e=>e.id+':1').sort())
        assert.equal(v.total,2,'frozen v4 duplicates the same PTC image')
        trace({kind:'old-v4-double-count',total:v.total})
        yield*call('ctx_image',{action:'list',role:'user'},'json');return
      }
      const v=jsonResult(last);assert.equal(v.total,2,'frozen v4 loses the third host-admitted image with truncated display name')
      trace({kind:'old-v4-missing-upload',total:v.total});yield*output('OLD_V4_MISMATCH');return
    }
    if(phase==='assistantRecall'||phase==='forwardAlias'){
      const generated=phase==='assistantRecall',expected=generated?plan.generated:plan.forwarded
      if(step===1){
        if(generated){yield*call('ctx_image',{action:'list',role:'assistant'},'json');return}
        yield*call('ctx_image',{action:'read',id:expected.id,index:expected.index},'image');return
      }
      if(generated&&step===2){
        const result=jsonResult(last);assert.deepEqual(sourceKeys(result.items),[expected.id+':1'])
        yield*call('ctx_image',{action:'read',id:expected.id,index:1},'image');return
      }
      assertImage(observed,expected,generated?'assistant-generated normalized raster':'old v4 forwarding tuple still readable')
      yield*output('EXTRA_RECALL_DONE');return
    }
    if(phase==='fileRecall'){
      if(step===1){
        assert.ok(ck,'require actual compaction')
        yield*call('ctx_history',{action:'search',query:'[file]',role:'user',allWindows:true});return
      }
      if(step===2){
        assert.ok(text(last).includes('#'+plan.file.id),'original upload event must be discoverable')
        yield*call('ctx_history',{action:'file_handle',id:plan.file.id,index:1});return
      }
      const body=text(last),expected=this.ctx.llm.fileRequestText(plan.file.ref)
      assert.ok(expected.includes('read-only copy saved at'),'fixture must expose an actual host-mapped file')
      assert.ok(body.includes(expected)&&body.includes('existence and contents not checked'),body)
      assert.ok(!body.includes('ONLY_IN_ORIGINAL_FILE_c3e1')&&!observed.length)
      trace({kind:'restored-file-handle',phase,id:plan.file.id,name:plan.file.ref.name})
      yield*output('FILE_HANDLE_RECOVERY_DONE');return
    }
    if(phase==='recover'){
      const queries=[
        {action:'list',role:'user',limit:1},
        {action:'read',id:originals[1].id,index:originals[1].index},
        {action:'read',id:originals[0].id,index:originals[0].index},
        {action:'read',id:source.id,index:source.index},
      ]
      if(step===1){
        assert.ok(ck&&ck.includes('Inspect uploaded screenshot'),'expected model-free checkpoint')
        const historicalIds=[...originals,source].map(o=>o.ref.attachmentId)
        assert.ok(!options.messages.flatMap(refs).some(r=>historicalIds.includes(r.attachmentId)),'the source must have left model surface before recall')
        yield*call('ctx_image',queries[0],'json');return
      }
      if(step===2){
        const page=jsonResult(last),expected=originals.at(-1)
        checkPage(page,expected)
        assert.equal(page.total,originals.length);assert.ok(page.next)
        trace({kind:'listed',phase,page})
        yield*call('ctx_image',{...queries[0],...page.next},'json');return
      }
      if(step===3){
        const page=jsonResult(last),expected=originals[1]
        checkPage(page,expected);assert.ok(page.next)
        yield*call('ctx_image',{...queries[0],...page.next},'json');return
      }
      if(step===4){
        const page=jsonResult(last),expected=originals[0]
        checkPage(page,expected);assert.ok(!page.next)
        yield*call('ctx_image',queries[1],'image');return
      }
      if(step===5){assertImage(observed,originals[1],'first turn image index 2');yield*call('ctx_image',queries[2],'normal');return}
      if(step===6){assertImage(observed,originals[0],'first turn image index 1 via entire PTC result');yield*call('ctx_image',queries[3],'image');return}
      if(step===7){
        assertImage(observed,source,'original read_image tool')
        yield*call('ctx_image',{action:'read',id:originals[0].id,index:77},'failure');return
      }
      if(step===8){
        assertFailure(last,observed,'invalid image index',/index|image|图片|编号|序号|不存在/i)
        yield*call('ctx_image',{action:'list',role:'tool'},'json');return
      }
      if(step===9){
        const list=jsonResult(last),expected=plan.canonicalControlEvents.map(e=>e.id+':1').sort()
        assert.deepEqual(sourceKeys(list.items).sort(),expected,'do not re-index ctx_image recovery echoes')
        yield*call('ctx_ledger_append',book({text:'Recovered multiple original user images and the real tool result.'}));return
      }
      assert.ok(text(last).includes('#L'))
      yield*output('IMAGE_RECOVERY_DONE');return
    }
    if(phase==='again'||phase==='nativeRecall'){
      if(step===1){
        assert.ok(ck&&ck.includes('ctx_image'),'recompacted surface must advertise historical image recall')
        assert.ok(!options.messages.flatMap(refs).some(r=>r.attachmentId===source.ref.attachmentId))
        yield*call('ctx_image',{action:'list',role:'tool'},'json');return
      }
      if(step===2){
        const list=jsonResult(last)
        assert.deepEqual(sourceKeys(list.items).sort(),plan.canonicalControlEvents.map(e=>e.id+':1').sort())
        yield*call('ctx_image',{action:'read',id:source.id,index:source.index},'image');return
      }
      if(step===3){
        assertImage(observed,source,phase==='nativeRecall'?'native original read_image':'original tool after recompaction')
        if(phase==='again'){
          const third=originals.at(-1)
          yield*call('ctx_image',{action:'read',id:third.id,index:third.index},'image');return
        }
      }else if(phase==='again'&&step===4){
        assertImage(observed,originals.at(-1),'later turn upload after recompaction')
      }else throw Error('unexpected repeat request')
      yield*output('IMAGE_REPEAT_DONE');return
    }
    if(phase==='missing'||phase==='textOnly'){
      if(step===1){yield*call('ctx_image',{action:'list',role:'user'},'json');return}
      if(step===2){
        const list=jsonResult(last)
        assert.ok(list.items.some(x=>x.id===originals[0].id&&x.index===originals[0].index),'metadata must survive independently')
        yield*call('ctx_image',{action:'read',id:originals[0].id,index:originals[0].index},'failure');return
      }
      assertFailure(last,observed,phase,phase==='textOnly'?/does not declare image input|text.only|不支持.*图|不接受.*图/i:/cannot verify original image|missing|not found|不存在|无法.*图/i)
      yield*output('IMAGE_DENIAL_DONE '+phase);return
    }
    if(phase==='otherSession'){
      if(step===1){yield*call('ctx_image',{action:'list'},'json');return}
      if(step===2){assert.equal(jsonResult(last).total,0,'another session must not leak any source');yield*call('ctx_image',{action:'read',id:originals[0].id,index:1},'failure');return}
      assertFailure(last,observed,phase,/not found|image|图片|不存在|没有|找不到/i)
      yield*output('IMAGE_ISOLATION_DONE');return
    }
    if(phase==='legacyProbe'){
      // old package does not expose a ctx_image model tool after compaction,
      // and ctx_history raw returns only JSON text, not actual image blocks.
      if(step===1){
        assert.ok(ck);assert.ok(!options.messages.flatMap(refs).length)
        yield*call('ctx_history',{action:'read',id:originals[0].id,field:'raw',offset:plan.rawOffset,limit:900});return
      }
      assert.equal(observed.length,0);assert.ok(text(last).includes('"type":"image"'))
      trace({kind:'old-reference-only',phase,response:text(last).slice(0,1000)})
      yield*output('OLD_REFERENCE_ONLY');return
    }
    throw Error('unexpected image fixture phase '+phase)
  }
}
export function apply(ctx){
  ctx.llm.registerAdapter(['ctx-image-fixture'],new Adapter(ctx))
  ctx.on('agent/created',({agent:a})=>{agent=a})
}
