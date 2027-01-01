// Run with: node --test test/performance/verify-source.test.js
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createRuntime} from '../../src/runtime.js'
import {runImageVerifyWorker,runSearchWorker} from '../../src/performance/dispatch.js'

test('heavy source checks reuse canonical fingerprints and return only the exact scoped ordinal',async t=>{
  const root=mkdtempSync(join(tmpdir(),'dsh-verify-source-')),runtime=createRuntime(root)
  t.after(()=>{runtime.close();rmSync(root,{recursive:true,force:true})})
  const ref={attachmentId:'opaque-probe',mediaType:'image/png',bytes:17,width:2,height:2}
  const fileRef={attachmentId:'opaque-file',name:'fixture.txt',bytes:42}
  const event={seq:0,time:10,type:'user/message',data:{source:{kind:'user'},content:[
    {type:'image',attachment:{bytes:42}},{type:'text',text:'multibyte 🧪 \u0000 \ud800 '},{type:'image',attachment:ref},{type:'file',attachment:fileRef}
  ]},probe:{'z':false,0:true,99:'x','01':'y', '4294967295':null}}
  const session={id:'scoped-source',header:{id:'scoped-source',createdAt:10},seq:1,readEvents:async()=>[event]}
  await runtime.sync(session)
  const opt={file:join(root,'state.sqlite'),sid:session.id,birth:10,event,index:2}
  const positive=await runImageVerifyWorker(opt)
  assert.deepEqual(positive.ref,ref);assert.equal(positive.role,'user');assert.equal(positive.transport,'native');assert.match(positive.hash,/^[A-F0-9]{64}$/)
  const query={file:opt.file,sid:opt.sid,birth:opt.birth,cursor:1,input:{action:'search',query:'MULTIBYTE 🧪',allWindows:true}}
  assert.equal(await runSearchWorker(query),await runtime.history(session,query.input))
  await assert.rejects(runSearchWorker({...query,cursor:0}),/边界/)
  await assert.rejects(runSearchWorker({...query,birth:11}),{code:'CTX_SESSION_IDENTITY_CHANGED'})
  await assert.rejects(runSearchWorker({...query,input:{action:'read',id:0}}),/边界/)
  const recoveredFile=await runImageVerifyWorker({...opt,kind:'file',index:1});assert.deepEqual(recoveredFile,{hash:positive.hash,ref:fileRef})
  await assert.rejects(runImageVerifyWorker({...opt,kind:'file',index:2}),/原始引用/)
  await assert.rejects(runImageVerifyWorker({...opt,index:1}),/原始引用/)
  await assert.rejects(runImageVerifyWorker({...opt,event:{...event,probe:{forged:'no'}}}),/分叉/)
  await assert.rejects(runImageVerifyWorker({...opt,birth:11}),{code:'CTX_SESSION_IDENTITY_CHANGED'})
  await assert.rejects(runImageVerifyWorker({...opt,sid:'other'}),/来源不在/)
  const ctl=new AbortController,queued=new AbortController
  const active=assert.rejects(runImageVerifyWorker({...opt,signal:ctl.signal}),{name:'AbortError'})
  const big={...event,body:'x'.repeat(17*1024*1024)}
  // A small active job keeps the first 34 MiB (estimated) payload queued;
  // the second is refused on aggregate budget, before either clone occurs.
  const pending=assert.rejects(runImageVerifyWorker({...opt,event:big,signal:queued.signal}),{name:'AbortError'})
  await assert.rejects(runImageVerifyWorker({...opt,event:big}),/队列安全内存预算/)
  queued.abort();ctl.abort();await Promise.all([active,pending])
  await assert.rejects(runImageVerifyWorker({...opt,event:{...event,body:'x'.repeat(34*1024*1024)}}),/安全内存预算/)
  assert.deepEqual(await runImageVerifyWorker(opt),positive)
})
