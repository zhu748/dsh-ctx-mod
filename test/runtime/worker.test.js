import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,renameSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRuntime,handoffRevision,renderInDb} from '../../src/runtime.js'
import {runHandoffWorker} from '../../src/performance/dispatch.js'
async function fixture(t,book=true){
  const root=mkdtempSync(join(tmpdir(),'dsh-ctx-worker-')),file=join(root,'state.sqlite')
  const s={id:'handoff-test',header:{id:'handoff-test',createdAt:17,cwd:'/synthetic'},seq:1,
    async readEvents(a=0,b=1){return [{seq:0,time:17,type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'必须保留 UTC，继续解析。'}]}}].slice(a,b)}}
  const runtime=createRuntime(root);await runtime.sync(s)
  const entry={task_id:'utc',title:'保留 UTC',status:'in_progress',text:'已确认格式',next_step:'继续验证解析器'}
  if(book)await runtime.ledgerAppend(s,entry)
  const db=new DatabaseSync(file,{readOnly:true});t.after(()=>{db.close();runtime.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100})})
  const option={cwd:s.header.cwd,emergency:false,budget:1200,trigger:'manual',cutoff:0}
  return {root,file,s,runtime,entry,db,request:{file,sid:s.id,expectedRevision:handoffRevision(db,s.id),option}}
}
test('worker renders the same handoff from an unchanged private read-only snapshot',async t=>{
  const {file,s,db,request}=await fixture(t),before=readFileSync(file)
  const main=await renderInDb(db,s.id,request.option)
  const inWorker=await runHandoffWorker(request)
  assert.equal(inWorker,main);assert.match(inWorker,/UTC/);assert.match(inWorker,/验证解析器/)
  assert.deepEqual(readFileSync(file),before)
})
test('worker rejects stale ledger revisions, and only flags real coverage errors for fallback',async t=>{
  const {s,runtime,request,entry}=await fixture(t,false)
  await assert.rejects(runHandoffWorker(request),e=>e.code==='CTX_MOD_LEDGER_STALE')
  await runtime.ledgerAppend(s,entry)
  await assert.rejects(runHandoffWorker(request),e=>/改变|更改|变更/.test(e.message)&&e.code!=='CTX_MOD_LEDGER_STALE')
})
test('pre-abort, queued abort and active-worker abort never yield a checkpoint; slot remains reusable',async t=>{
  const {request}=await fixture(t)
  const pre=new AbortController;pre.abort()
  await assert.rejects(runHandoffWorker({...request,signal:pre.signal}),{name:'AbortError'})
  const a=new AbortController,b=new AbortController
  const p1=assert.rejects(runHandoffWorker({...request,signal:a.signal}),{name:'AbortError'})
  const p2=assert.rejects(runHandoffWorker({...request,signal:b.signal}),{name:'AbortError'})
  b.abort();a.abort()
  await Promise.all([p1,p2])
  assert.match(await runHandoffWorker(request),/UTC/)
})
test('worker missing, malformed or linked files fail closed, leaving original bytes alone',async t=>{
  const {root,file,request}=await fixture(t), malformed=join(root,'corrupt.sqlite')
  await assert.rejects(runHandoffWorker({...request,file:join(root,'absent')}))
  writeFileSync(malformed,'retained broken data',{mode:0o600})
  await assert.rejects(runHandoffWorker({...request,file:malformed}),e=>e.code!=='CTX_MOD_LEDGER_STALE')
  assert.equal(readFileSync(malformed,'utf8'),'retained broken data')
  if(process.platform!=='win32'){
    const alias=join(root,'link');symlinkSync(file,alias)
    await assert.rejects(runHandoffWorker({...request,file:alias}),/私有档案/)
  }
})

// Intercept a *real* worker reply at the parent process boundary. A separate
// SQLite connection commits the competing change after child render/check and
// before the parent accepts the result; no sleeps, production hooks or mocks.
async function raceFixture(t,book=false){
  const base=await fixture(t,false), {s,runtime,file,entry}=base
  const read=s.readEvents.bind(s);s.seq=8192
  s.readEvents=async(a=0,b=s.seq)=>{
    const rows=[];for(let i=a;i<b;i++)rows.push(i===0?(await read(0,1))[0]:{seq:i,type:'step/start',time:17+i,data:{}})
    return rows
  }
  await runtime.sync(s);if(book)await runtime.ledgerAppend(s,entry)
  function intercept(update){
    let seen=0
    const cb=w=>w.prependOnceListener('message',msg=>{seen++;const db=new DatabaseSync(file);try{update(msg,db)}finally{db.close()}})
    process.once('worker',cb);t.after(()=>process.removeListener('worker',cb))
    return ()=>assert.equal(seen,1,'real worker reply not intercepted')
  }
  return {...base,intercept}
}
test('late fresh ledger after worker semantic failure prevents stale fallback in parent',async t=>{
  const {runtime,s,entry,intercept}=await raceFixture(t), observed=intercept((m,w)=>{
    assert.equal(m.error?.code,'CTX_MOD_LEDGER_STALE')
    w.prepare('INSERT INTO ledger VALUES (?,?,?)').run(s.id,1,JSON.stringify({...entry,seq:1,window:1,ts:Date.now()}))
  })
  await assert.rejects(runtime.handoff(s,{budget:1200,trigger:'manual'}),e=>e.code!=='CTX_MOD_LEDGER_STALE'&&/变更|改变|更改/.test(e.message))
  observed()
})
test('late revocation or permanent removal prevents success even after child accepted a snapshot',async t=>{
  const {s,runtime,intercept}=await raceFixture(t,true)
  const revoked=intercept((m,w)=>{assert.equal(m.ok,true);w.prepare('INSERT INTO decision_revoked VALUES (?,?,?,?)').run(s.id,'late-decision',20,0)})
  await assert.rejects(runtime.handoff(s,{budget:1200,trigger:'manual'}),/变更|改变|更改/);revoked()
  const removed=intercept((m,w)=>{assert.equal(m.ok,true);w.prepare('INSERT INTO tombstone VALUES (?,?)').run(s.id,Date.now())})
  await assert.rejects(runtime.handoff(s,{budget:1200,trigger:'manual'}),/删|清除/);removed()
})
test('bounded queue and deadline discard work instead of leaving the caller hanging',async t=>{
  const {request}=await fixture(t)
  const controller=new AbortController; // use distinct signals to avoid an artificial listener warning
  const controllers=Array.from({length:17},()=>new AbortController)
  const expected=controllers.map(c=>assert.rejects(runHandoffWorker({...request,signal:c.signal}),{name:'AbortError'}))
  await assert.rejects(runHandoffWorker({...request,signal:controller.signal}),/队列繁忙/)
  for(const c of controllers)c.abort()
  await Promise.all(expected)
  t.mock.timers.enable({apis:['setTimeout']})
  const expired=assert.rejects(runHandoffWorker(request),e=>e.code!=='CTX_MOD_LEDGER_STALE'&&/超时/.test(e.message))
  t.mock.timers.tick(120001)
  await expired
})
test('unexpected child exit is not a semantic fallback',async t=>{
  const {request}=await fixture(t,false)
  const stop=w=>{void w.terminate()};process.once('worker',stop)
  try{await assert.rejects(runHandoffWorker(request),e=>e.code!=='CTX_MOD_LEDGER_STALE'&&/未完成|异常/.test(e.message))}
  finally{process.removeListener('worker',stop)}
})
test('replacing the archived file after a stale reply strips fallback eligibility',{skip:process.platform==='win32'?'POSIX rename of an open file':false},async t=>{
  const {file,request}=await fixture(t,false),old=file+'.saved';let replaced=false
  const onWorker=w=>w.prependOnceListener('message',m=>{
    assert.equal(m.error?.code,'CTX_MOD_LEDGER_STALE')
    renameSync(file,old);replaced=true;writeFileSync(file,'not the same archive',{mode:0o600})
  })
  process.once('worker',onWorker)
  try{await assert.rejects(runHandoffWorker(request),e=>e.code==='CTX_ARCHIVE_IDENTITY_CHANGED'&&/更换|身份/.test(e.message));assert(replaced)}
  finally{process.removeListener('worker',onWorker);if(replaced){rmSync(file,{force:true});renameSync(old,file)}}
})
test('large or non-JSON handoff metadata is rejected before worker startup and never treated as coverage failure',async t=>{
  const {request}=await fixture(t)
  for(const agents of [[{id:'x'.repeat(256*1024)}],new Map([['non-JSON','not a worker request']])]){
    let workers=0;const spawned=()=>workers++;process.on('worker',spawned)
    try{
      await assert.rejects(runHandoffWorker({...request,option:{...request.option,agents}}),e=>/元数据/.test(e.message)&&e.code!=='CTX_MOD_LEDGER_STALE')
      assert.equal(workers,0)
    }finally{process.removeListener('worker',spawned)}
  }
  assert.match(await runHandoffWorker(request),/UTC/)
})
