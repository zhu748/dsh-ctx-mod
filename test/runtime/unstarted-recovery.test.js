import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createRuntime} from '../../src/runtime.js'

const input={task_id:'job',title:'Continue safely',status:'in_progress',text:'Current task, not a completed write.',next_step:'Check source before retry.'}
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'ctx-unstarted-')),r=createRuntime(dir),e=[]
  t.after(()=>{r.close();rmSync(dir,{recursive:true,force:true})})
  const s={id:'a',header:{createdAt:12},get seq(){return e.length},readEvents:async(a,b)=>e.slice(a,b)}
  const add=(type,data,extra={})=>{const seq=e.length;e.push({seq,time:42+seq,type,data:structuredClone(data),...extra});return seq}
  const step={turn:1,step:1},id='id-with-arbitrary/-suffix-4',append={surfaceOp:'append'}
  add('user/message',{role:'user',source:{kind:'user'},content:[{type:'text',text:'Check the real interrupted job.'}]},append)
  add('turn/start',{turn:1});add('step/start',step)
  const propose=()=>add('assistant/message',{...step,message:{role:'assistant',content:[{type:'tool-call',id,name:'write',arguments:'{"path":"not-touched"}'}]}},append)
  const fail=(cause='interrupted')=>add('tool/result',{...step,message:{role:'tool',id:cause+'-tool-result-'+id+'-'+e.length,isError:true,toolCallId:id,source:{kind:'tool',callId:id},content:[{type:'text',text:'The Host has no start in this history.'}]},error:{name:'ToolNotStartedError',code:'TOOL_NOT_STARTED'}},append)
  return {r,s,e,dir,add,step,id,append,propose,fail}
}
test('verified interrupted/fork not-started failure remains retrievable, never success or an older invocation with reused id',async t=>{
  const {r,s,e,add,step,id,append,propose,fail}=setup(t)
  add('tool/call',{...step,callId:id,name:'read',arguments:'{"path":"actual-old"}'})
  const old=add('tool/result',{...step,message:{role:'tool',toolCallId:id,source:{kind:'tool',callId:id},isError:false,content:[{type:'text',text:'Reached old file'}]}},append)
  for(const cause of ['interrupted','forked']){
    add('step/end',step);step.step++;add('step/start',{...step})
    propose();await r.sync(s);r.close() // fingerprinted proposal is outside next transaction
    const closer=fail(cause);add('step/end',{...step})
    assert.equal((await r.sync(s)).issue,null)
    assert.match(await r.history(s,{action:'read',id:old,field:'input'}),/actual-old/)
    assert.doesNotMatch(await r.history(s,{action:'read',id:closer,field:'input'}),/actual-old|not-touched/)
    assert.match(await r.history(s,{action:'search',query:'TOOL_NOT_STARTED'}),new RegExp('#'+closer+' .*错误'))
    await assert.rejects(r.ledgerAppend(s,{...input,status:'done',evidence:[closer]}),/报错/)
    step.step++;add('step/start',{...step});await r.ledgerAppend(s,input)
    assert.match(await r.handoff(s,{budget:1400}),/Check source/)
  }
  assert.equal(e.length,s.seq)
})
test('orphan with missing, closed, contradictory, or different proposal is not exempted by error code alone',async t=>{
  for(const variant of ['no-request','wrong-step','other-id','settled','closed','source','success','bad-envelope','wrong-role','started']){
    await t.test(variant,async t=>{
      const {r,s,e,add,step,id,append,propose,fail}=setup(t)
      if(variant!=='no-request')propose()
      if(variant==='closed')add('step/end',step)
      if(variant==='settled')add('tool/result',{...step,message:{toolCallId:id,isError:true,content:[]}},append)
      if(variant==='started')add('tool/call',{...step,callId:id,name:'write',arguments:'{}'})
      const c=fail(),row=e[c]
      if(variant==='wrong-step')row.data.step++
      if(variant==='other-id')e[c-1].data.message.content[0].id+='other'
      if(variant==='source')row.sourceEventSeqs=[0]
      if(variant==='success')row.data.message.isError=false
      if(variant==='bad-envelope')row.data.message.id='not a host closer'
      if(variant==='wrong-role')e[c-1].data.message.role='tool'
      await assert.rejects(r.handoff(s,{emergency:true}),/缺少原调用|不一致/)
    })
  }
})
test('previously blocked legacy index recovers only fingerprinted rows, preserves source/ledger and unrelated orphan or PTC issues',async t=>{
  for(const fault of ['none','orphan','ptc'])await t.test(fault,async t=>{
    const {r,s,e,dir,add,step,append,propose,fail}=setup(t)
    if(fault==='orphan')add('tool/result',{...step,message:{toolCallId:'unmatched',content:[]}},append)
    if(fault==='ptc'){
      add('tool/call',{callId:'root',name:'run_code',arguments:'{}'})
      add('tool/ptc-dispatch-start',{rootCallId:'root',parentCallId:'root',subCallId:'child',name:'ctx_history',arguments:{}})
      add('tool/result',{message:{toolCallId:'root',content:[],isError:false}},append)
    }
    propose();const closer=fail();for(let i=0;i<150;i++)add('noop',{})
    await r.sync(s);await r.ledgerAppend(s,input);r.close()
    const file=join(dir,'state.sqlite'),open=()=>new DatabaseSync(file)
    const source=db=>['ledger','event_hash','history'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY 1,2').all())
    const db=open(),before=source(db),reason='工具结果 #'+closer+' 缺少原调用，拒绝零摘要换窗'
    try{
      db.prepare("UPDATE details SET transport='native' WHERE seq=? AND sid='a'").run(closer)
      db.prepare("UPDATE v2_state SET issue=? WHERE sid='a'").run(reason);db.prepare("UPDATE sessions SET issue=? WHERE id='a'").run(reason)
    }finally{db.close()}
    const wrong=structuredClone(e[3]);e[3]={...e[3],time:-10}
    await assert.rejects(r.sync(s),/分叉/);e[3]=wrong
    const result=await r.sync(s)
    if(fault==='none'){assert.equal(result.issue,null);assert.match(await r.handoff(s,{budget:1400}),/Check source/)}
    else{assert.ok(result.issue);await assert.rejects(r.handoff(s,{emergency:true}),/拒绝/)}
    const end=open();try{assert.deepEqual(source(end),before)}finally{end.close()}
  })
})
