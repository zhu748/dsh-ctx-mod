import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,renameSync,writeFileSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore,sql,state,project} from '../../src/store.js'
import {runProjectionWorker} from '../../src/performance/projection-dispatch.js'
import {createRuntime} from '../../src/runtime.js'
const sid='cold-worker',birth=1700000000000
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'dsh-projection-worker-')),file=join(root,'state.sqlite'),db=openStore(root)
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100})})
  const command=JSON.stringify({command:'printf UTC'})
  function event(i){
    let type,data
    switch(i%4){
      case 0:type=i===0?'user/message':'step/start';data=i===0?{role:'user',source:{kind:'user'},content:[{type:'text',text:'必须保留 UTC'}]}:{};break
      case 1:type='assistant/message';data={message:{role:'assistant',content:[{type:'text',text:'继续解析'}]}};break
      case 2:type='tool/call';data={callId:'call-'+(i-2),name:'bash',arguments:command};break
      case 3:type='tool/result';data={message:{toolCallId:'call-'+(i-3),isError:false,content:[{type:'text',text:'原文 😃\0 '+i+'  两个空格\r\n'}]}};break
    }
    return {seq:i,time:birth+i,type,data}
  }
  const requests=[]
  const readEvents=async(a,b)=>{requests.push([a,b]);return Array.from({length:b-a},(_,i)=>event(a+i))}
  function options(end=256,extra={}){return {file,sid,birth,hostSeq:end,end,readEvents,...extra}}
  const session={id:sid,header:{id:sid,createdAt:birth,cwd:'/no-workspace'},seq:256,readEvents}
  const witness=()=>{
    const r=state(db,sid),cursor=r?.cursor??0
    return {cursor,tail:sql(db,'SELECT hex(hash) h FROM event_hash WHERE sid=? AND seq=?').get(sid,cursor-1)?.h??null}
  }
  return {root,file,db,options,event,session,requested:requests,witness}
}
test('streams only bounded host batches; same archive, original NUL and Unicode body, fixed durable boundary',async t=>{
  const {root,db,options,session,requested,witness,event}=fixture(t)
  const observed=await runProjectionWorker(options(128,{hostSeq:256}))
  assert.deepEqual(observed,witness());assert.equal(observed.cursor,128)
  assert(requested.length>0&&requested.every(([a,b])=>a>=0&&b<=128&&b>a&&b-a<=1024))
  const r=createRuntime(root);try{
  // Independent Session object revalidates all committed hashes before extending.
  const resumed=await r.sync(session);assert.equal(resumed.cursor,256)
  assert.match(await r.history(session,{action:'read',id:123}),/原文 😃\0 123  两个空格\r\n/)
  assert.equal(sql(db,'SELECT COUNT(*) n FROM event_hash WHERE sid=?').get(sid).n,256)
  assert.equal(event(123).data.message.content[0].text,'原文 😃\0 123  两个空格\r\n')
  }finally{r.close()}
})
test('read failure after a committed batch preserves its prefix, and exact resume does not duplicate history',async t=>{
  const {db,options,witness,session}=fixture(t)
  let lastStop=0
  // Lightweight RPC batches may share a single FULL-sync transaction. Allow
  // multiple committed boundaries before inducing the failure.
  await assert.rejects(runProjectionWorker(options(2048,{readEvents:async(a,b)=>{
    if(a>=1024)throw Error('模拟权威日志临时不可读')
    lastStop=b;return session.readEvents(a,b)
  }})),/不可读/)
  assert(lastStop>0&&lastStop<2048)
  const prefix=witness();assert(prefix.cursor>0&&prefix.cursor<=lastStop)
  const ok=await runProjectionWorker(options(2048,{trust:prefix}))
  assert.equal(ok.cursor,2048);assert.equal(sql(db,'SELECT COUNT(*) n FROM event_hash WHERE sid=?').get(sid).n,2048)
})
test('cancellation, queued cancellation, and terminated child leave reusable complete-prefix semantics',async t=>{
  const {options,witness}=fixture(t)
  const a=new AbortController,b=new AbortController
  const one=assert.rejects(runProjectionWorker(options(256,{signal:a.signal,readEvents:async()=>{a.abort();return []}})),{name:'AbortError'})
  const two=assert.rejects(runProjectionWorker(options(256,{signal:b.signal})),{name:'AbortError'});b.abort()
  await Promise.all([one,two]);assert.equal(witness().cursor,0)
  const stop=w=>{void w.terminate()};process.once('worker',stop)
  try{await assert.rejects(runProjectionWorker(options()),/未完成|异常/)}
  finally{process.removeListener('worker',stop)}
  assert.equal((await runProjectionWorker(options())).cursor,256)
})
test('an invalid trust witness forces full verification and a changed immutable prefix fails closed',async t=>{
  const {options,witness,session}=fixture(t)
  await runProjectionWorker(options(128))
  const prefix=witness()
  const reads=[]
  const recovered=await runProjectionWorker(options(256,{trust:{...prefix,tail:'F'.repeat(64)},readEvents:async(a,b)=>{
    reads.push([a,b]);return session.readEvents(a,b)
  }}))
  assert.equal(recovered.cursor,256);assert(reads.some(([a])=>a===0),'invalid trust was not discarded')
  const stable=witness()
  await assert.rejects(runProjectionWorker(options(256,{readEvents:async(a,b)=>{
    const rows=await session.readEvents(a,b)
    if(a===0)rows[0].data.content[0].text='伪造的用户请求'
    return rows
  }})),/校验|变更|不一致|分叉/)
  await assert.rejects(runProjectionWorker(options(256,{hostSeq:20})),/边界/)
  assert.deepEqual(witness(),stable)
})
test('late durable deletion excludes a worker and prevents archive resurrection',async t=>{
  const {options,db,witness,session}=fixture(t)
  await runProjectionWorker(options(128))
  const before=witness(), observed=[]
  await assert.rejects(runProjectionWorker(options(256,{trust:before,readEvents:async(a,b)=>{
    observed.push([a,b])
    sql(db,'INSERT INTO tombstone VALUES (?,?)').run(sid,Date.now())
    return session.readEvents(a,b)
  }})),/删除/)
  assert(observed.length>0);assert.equal(witness().cursor,before.cursor)
  await assert.rejects(runProjectionWorker(options(256)),/删除/)
})
test('projection queue is bounded, cancellation removes queued jobs, and timeout does not yield a cursor',async t=>{
  const {options,witness}=fixture(t)
  const controllers=Array.from({length:17},()=>new AbortController)
  const jobs=controllers.map(c=>assert.rejects(runProjectionWorker(options(256,{signal:c.signal})),{name:'AbortError'}))
  await assert.rejects(runProjectionWorker(options()),/队列繁忙/)
  for(const c of controllers)c.abort()
  await Promise.all(jobs);assert.equal(witness().cursor,0)
  t.mock.timers.enable({apis:['setTimeout']})
  const timed=assert.rejects(runProjectionWorker(options(256,{readEvents:()=>new Promise(()=>{})})),/超时/)
  t.mock.timers.tick(12*60*1000+1)
  await timed;assert.equal(witness().cursor,0)
})
test('a missing archive or identity replacement at result adoption cannot yield successful projection',{skip:process.platform==='win32'?'POSIX open-file rename':false},async t=>{
  const {file,options}=fixture(t),backup=file+'.retained'
  await assert.rejects(runProjectionWorker(options(256,{file:file+'.missing'})))
  let moved=false
  const listener=w=>{
    w.prependListener('message',m=>{
      if(m?.type==='result'&&m.ok){
        renameSync(file,backup);moved=true;writeFileSync(file,'unrelated archive',{mode:0o600})
      }
    })
  }
  process.once('worker',listener)
  try{
    await assert.rejects(runProjectionWorker(options()),e=>e.code==='CTX_ARCHIVE_IDENTITY_CHANGED'&&/身份改变/.test(e.message))
    assert(moved);assert.equal(readFileSync(file,'utf8'),'unrelated archive')
  }finally{
    process.removeListener('worker',listener)
    if(moved){rmSync(file,{force:true});renameSync(backup,file)}
  }
})
test('the main project wrapper refuses changed Session identity while waiting for authority log',async t=>{
  const {session,db,witness}=fixture(t),read=session.readEvents.bind(session)
  session.seq=4096
  session.readEvents=async(a,b)=>{
    const rows=await read(a,b);session.header.createdAt++
    return rows
  }
  await assert.rejects(project(db,session),/历史.*改变|会话.*改变/)
  assert.equal(witness().cursor,0)
})
test('saturated archive batch estimate is rejected before structured cloning any oversized event',async t=>{
  const {session,db,witness}=fixture(t)
  session.seq=1
  // V8 repeated strings are cheap until materialized. Intercept the worker
  // transport as a second safety net; a regression must not really clone it.
  const huge='z'.repeat(64*1024*1024+1)
  session.readEvents=async()=>[{seq:0,time:birth,type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:huge}]}}]
  let posted=false
  const listen=w=>{
    const post=w.postMessage.bind(w)
    w.postMessage=(msg,...rest)=>{
      if(msg?.type==='events'){posted=true;throw Error('test prevented oversized structured clone')}
      return post(msg,...rest)
    }
  }
  process.once('worker',listen)
  try{
    await assert.rejects(project(db,session),/安全内存预算|归档批.*过大/)
    assert.equal(posted,false);assert.equal(witness().cursor,0)
  }finally{process.removeListener('worker',listen)}
})
test('small inline projections consume the authority batch once; identity drift or an aborted probe cannot advance a cursor',async t=>{
  const {session,db,requested,witness}=fixture(t);session.seq=4
  assert.equal((await project(db,session)).cursor,4)
  assert.deepEqual(requested,[[0,4]])
  const base=witness(),read=session.readEvents
  session.seq=8;session.readEvents=async(a,b)=>{
    const rows=await read(a,b);session.header.createdAt++;return rows
  }
  await assert.rejects(project(db,session),/身份|历史/)
  assert.deepEqual(witness(),base)
  session.header.createdAt=birth
  const c=new AbortController;let finish,entered
  const waiting=new Promise(r=>{entered=r})
  session.readEvents=(a,b)=>{entered();return new Promise(r=>{finish=()=>r(read(a,b))})}
  const aborted=assert.rejects(project(db,session,undefined,{signal:c.signal}),{name:'AbortError'})
  await waiting;c.abort();await aborted
  assert.deepEqual(witness(),base)
  finish()
})
test('same live Session after a peer commit verifies its previous boundary and every new event, not the old prefix',async t=>{
  const {session,db,requested,options,witness}=fixture(t)
  session.seq=1024;await project(db,session);const before=witness()
  // Independent writer, same unmodified authoritative log, four more events.
  await runProjectionWorker(options(1028,{trust:before}))
  session.seq=1028;requested.length=0
  await project(db,session)
  assert.deepEqual(requested,[[1023,1028]])
  // A bad peer gap may never be accepted as our immutable prefix.
  await runProjectionWorker(options(1032,{trust:witness()}))
  session.seq=1032;const original=session.readEvents
  session.readEvents=async(a,b)=>{const rows=await original(a,b);for(const row of rows)if(row.seq===1029)row.data.other='conflicting peer';return rows}
  await assert.rejects(project(db,session),/分叉/)
})
test('adaptive transport sends only valid contiguous prefixes; a short authority reply is never mistaken for a partial transport',async t=>{
  const {options,db,event,witness}=fixture(t)
  const blob='ab😃'.repeat(92_000),packets=[],reads=[]
  const post=w=>{const send=w.postMessage.bind(w);w.postMessage=(m,...rest)=>{if(m.type==='events')packets.push(m.events.map(x=>x.seq));return send(m,...rest)}}
  process.once('worker',post)
  try{
    const out=await runProjectionWorker(options(24,{readEvents:async(a,b)=>{
      reads.push([a,b]);return Array.from({length:b-a},(_,j)=>({...event(a+j),archiveFixture:blob}))
    }}))
    assert.equal(out.cursor,24);assert(packets.length>=8)
    assert.deepEqual(packets.flat(),Array.from({length:24},(_,i)=>i))
    assert(reads.some(([a,b])=>a>0&&b-a<=4),'next range did not shrink')
    assert.equal(sql(db,'SELECT count(*) n FROM event_hash WHERE sid=?').get(sid).n,24)
  }finally{process.removeListener('worker',post)}
  const base=witness()
  await assert.rejects(runProjectionWorker(options(30,{trust:base,readEvents:async(a,b)=>Array.from({length:Math.max(0,b-a-1)},(_,i)=>event(a+i))})),/缺口/)
  assert.deepEqual(witness(),base)
})
test('budget counts property names and container slots, not just string values',async()=>{
  const {estimateEvent,transportPrefix,CHUNK}=await import('../../src/performance/event-budget.js')
  assert.equal(estimateEvent({['k'.repeat(600)]:false},1000),1000)
  assert.equal(estimateEvent(Array(2048).fill(0),1000),1000)
  const many=Array.from({length:8},(_,seq)=>({seq,text:'A'.repeat(CHUNK/8)}))
  const first=transportPrefix(many);assert(first.length>0&&first.length<many.length)
  assert.deepEqual(first,many.slice(0,first.length))
})
test('cancelled underlying host I/O remains counted until real settlement; no unbounded abandoned reads',async()=>{
  const {hostRead}=await import('../../src/performance/host-read.js'),release=[]
  try{
    for(let i=0;i<16;i++){
      const c=new AbortController,p=assert.rejects(hostRead(()=>new Promise(r=>release.push(r)),0,1,c.signal),{name:'AbortError'})
      c.abort();await p
    }
    assert.throws(()=>hostRead(()=>{throw Error('read should not start')},0,1),/繁忙/)
  }finally{release.forEach(r=>r([]));await Promise.resolve()}
  assert.deepEqual(await hostRead(()=>['usable'],0,1),['usable'])
})
