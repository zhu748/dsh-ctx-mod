import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,renameSync,copyFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createRuntime} from '../../src/runtime.js'
import {markPendingDeletion} from '../../src/store.js'
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'dsh-image-index-')),r=createRuntime(dir)
  t.after(()=>{r.close();rmSync(dir,{recursive:true,force:true})})
  return {r,dir,file:join(dir,'state.sqlite')}
}
function ref(label='A'){
  return {attachmentId:'opaque-asset:'+label,mediaType:'image/png',bytes:25,width:2,height:3,
    name:'test-'+label+'.png',originalDimensions:{width:4,height:6},coordinateSpace:{width:8,height:9}}
}
const image=(label,extra={})=>({type:'image',attachment:ref(label),...extra})
const text=text=>({type:'text',text})
function Session(id='s',birth=7){
  const e=[]
  return {id,header:{id,createdAt:birth},e,reads:[],get seq(){return e.length},
    async readEvents(a,b){this.reads.push([a,b]);return e.slice(a,b)},
    add(type,data,extra={}){e.push({seq:e.length,time:1+e.length,type,data,...extra});return e.length-1},
    user(content,kind='user',extra={}){return this.add('user/message',{source:{kind},content},extra)},
    assistant(content){return this.add('assistant/message',{message:{content}})},
    call(name,id){return this.add('tool/call',{name,callId:id,arguments:'{}'})},
    result(callId,content,extra={}){return this.add('tool/result',{message:{toolCallId:callId,content}},extra)},
    ptc(root,sub,name,content){
      const data={rootCallId:root,parentCallId:root,subCallId:sub,name,arguments:{}}
      this.add('tool/ptc-dispatch-start',data)
      return this.add('tool/ptc-dispatch',{...data,content,isError:false})
    }
  }
}
const coordinates=page=>page.items.map(({id,index,role})=>[id,index,role])
const get=(r,s,id,index=1,opts={})=>r.images(s,{action:'get',id,index},opts)
const list=(r,s,input={},opts={})=>r.images(s,{action:'list',...input},opts)
test('original user/assistant/native/PTC occurrences survive reopen, ordered stable pages, no ref or payload in listing',async t=>{
  const {r,file}=setup(t),s=Session()
  const u=s.user([text('prompt'),image('A'),{type:'image',attachment:{data:'BOGUS_INLINE_BYTES'}},image('B',{offloaded:true})])
  const a=s.assistant([image('C')])
  s.call('read_image','native')
  const native=s.result('native',[text('native'),image('A')])
  s.call('run_code','root')
  const nested=s.ptc('root','sub','read_image',[image('D')])
  const root=s.result('root',[image('D')])
  // Never flatten old image markers or data embedded in text/tool args.
  s.user([text('{"type":"image","attachmentId":"not-authorized"}')])
  await r.sync(s);r.close()
  const page=await list(r,s,{limit:2}),p2=await list(r,s,{...page.next,limit:2}),p3=await list(r,s,{...p2.next,limit:3})
  assert.equal(page.total,5)
  assert.deepEqual([...coordinates(page),...coordinates(p2),...coordinates(p3)],[
    [nested,1,'tool'],[native,1,'tool'],[a,1,'assistant'],[u,3,'user'],[u,1,'user']
  ])
  assert.equal(p3.next,undefined);assert.equal(p3.total,5);assert.deepEqual((await get(r,s,root)).ref,ref('D'),'v4 forwarding address stays readable')
  assert.deepEqual(coordinates(await list(r,s,{role:'user'})),[[u,3,'user'],[u,1,'user']])
  assert.deepEqual((await get(r,s,u,3)).ref,ref('B'))
  await assert.rejects(get(r,s,u,2),/不存在/)
  await assert.rejects(get(r,s,u,0),/index/)
  await assert.rejects(get(r,s,u,4),/不存在/)
  await assert.rejects(list(r,s,{beforeIndex:1}),/分页/)
  assert.doesNotMatch(JSON.stringify(page),/opaque-asset|attachmentId|BOGUS_INLINE/)
  const db=new DatabaseSync(file,{readOnly:true});try{
    const raw=db.prepare('SELECT meta FROM image_history').all();assert.doesNotMatch(JSON.stringify(raw),/opaque-asset|attachmentId|BOGUS_INLINE/)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,4)
  }finally{db.close()}
})
test('derived replacements, checkpoint/deferred output, orphan results and recall echoes cannot become new originals',async t=>{
  const {r}=setup(t),s=Session()
  const original=s.user([image('A')])
  s.user([image('B')],'ptc-mode')
  s.add('compaction/start',{compactionId:'c'})
  const cp=s.user([image('C')],'compact-checkpoint')
  s.e[cp].data.source.compactionId='c'
  s.add('compaction/end',{compactionId:'c'})
  s.call('read_image','native')
  const old=s.result('native',[image('D')])
  const derived=s.result('native',[image('E')],{surfaceOp:{op:'replace'},sourceEventSeqs:[old]})
  s.call('ctx_image','recall')
  const recall=s.result('recall',[image('A')])
  s.call('run_code','root')
  const recovered=s.ptc('root','recall-sub','ctx_image',[image('D')])
  const inner=s.ptc('root','read-sub','read_image',[image('D'),image('F')])
  const root=s.result('root',[image('D'),image('F'),image('G')])
  s.call('run_code','next-root')
  const next=s.result('next-root',[image('D'),image('A')])
  const orphan=s.result('missing',[image('H')])
  const page=await list(r,s)
  assert.deepEqual(coordinates(page),[[root,3,'tool'],[inner,2,'tool'],[inner,1,'tool'],[old,1,'tool'],[original,1,'user']])
  for(const id of [cp,derived,recall,recovered,next,orphan])await assert.rejects(get(r,s,id),/不存在/)
  assert.equal((await get(r,s,root,2)).ref.attachmentId,ref('F').attachmentId)
})
test('scoped list and read only use this verified session and its exact flush boundary',async t=>{
  const {r}=setup(t),a=Session('a'),b=Session('b')
  a.user([image('A')]);a.user([image('B')])
  b.user([image('C')])
  assert.equal((await list(r,a,{}, {maxSeq:1})).total,1)
  await assert.rejects(get(r,a,1,1,{maxSeq:1}),/持久化边界/)
  assert.equal((await get(r,b,0)).ref.attachmentId,ref('C').attachmentId)
  await assert.rejects(get(r,b,1),/持久化边界/)
  assert.equal((await list(r,a)).total,2)
  await assert.rejects(list(r,a,{}, {maxSeq:1}),/持久化边界/)
  await assert.rejects(get(r,Session('a',8),0),{code:'CTX_SESSION_IDENTITY_CHANGED'})
})
test('witness permits later ordinary appends but rejects reused source, pending deletion, archive replacement',async t=>{
  const {r,dir,file}=setup(t),s=Session()
  s.user([image('A')])
  const first=await get(r,s,0)
  s.user([text('new message')]);await r.sync(s)
  assert.equal(await r.validateImageWitness(s,first.witness),true)
  // Host guarantees previously returned events immutable. Forge a different
  // source only to test fail-closed re-read of the exact event, not trust in cache.
  const original=s.e[0];s.e[0]=structuredClone(original);s.e[0].data.content[0].attachment=ref('X')
  await assert.rejects(r.validateImageWitness(s,first.witness),/分叉/)
  s.e[0]=original
  if(process.platform!=='win32'){
    const old=file+'.retained'
    renameSync(file,old);copyFileSync(old,file)
    await assert.rejects(r.validateImageWitness(s,first.witness),{code:'CTX_ARCHIVE_IDENTITY_CHANGED'})
    r.close()
  }
  markPendingDeletion(dir,s.id)
  await assert.rejects(r.validateImageWitness(s,first.witness),/删除|身份/)
  await assert.rejects(list(r,s),{code:'CTX_SESSION_DELETED'})
})
function downgrade(file){
  const db=new DatabaseSync(file)
  // This fixture deliberately models the old v3 layout and old image
  // placeholders; source ref was never in its history.raw columns.
  db.exec('DROP TRIGGER image_delete_on_tombstone; DROP TRIGGER image_delete_on_session; DROP TABLE image_history; DROP TABLE image_replay; DROP TABLE image_index_cursor; PRAGMA user_version=3')
  db.close()
}
test('v3 upgrade builds from original events in bounded batches; resumes cancellation; hot calls do not scan whole history',async t=>{
  const {r,file}=setup(t),s=Session()
  for(let i=0;i<640;i++)i%100===0?s.user([image(String(i))]):s.add('step/start',{})
  await r.sync(s);r.close();downgrade(file)
  const read=s.readEvents.bind(s),ctl=new AbortController()
  s.readEvents=async(a,b)=>{
    if(a>=256)ctl.abort()
    return read(a,b)
  }
  await assert.rejects(list(r,s,{}, {signal:ctl.signal}),{name:'AbortError'})
  const probe=new DatabaseSync(file,{readOnly:true});try{
    const n=probe.prepare('SELECT cursor FROM image_index_cursor WHERE sid=?').get(s.id)?.cursor
    assert(n>0&&n<=256, 'cancel left resumable complete prefix: '+n)
  }finally{probe.close()}
  s.readEvents=read;s.reads.length=0
  assert.equal((await list(r,s)).total,7)
  assert(s.reads.every(([a,b])=>b-a<=128))
  s.reads.length=0;assert.deepEqual((await get(r,s,600)).ref,ref('600'))
  assert(s.reads.every(([a,b])=>b-a===1),'hot source read incorrectly scanned old history')
})
test('legacy image migration never upgrades mismatching host event into an authorized ref',async t=>{
  const {r,file}=setup(t),s=Session();s.user([image('OLD')]);await r.sync(s);r.close();downgrade(file)
  const fake=Session();fake.user([image('NEW')])
  await assert.rejects(list(r,fake),/分叉/)
  const probe=new DatabaseSync(file,{readOnly:true});try{
    assert.equal(probe.prepare('SELECT count(*) n FROM image_history').get().n,0)
  }finally{probe.close()}
  assert.deepEqual((await get(r,s,0)).ref,ref('OLD'))
})
test('deletion cleans images/replay/cursor even if deletion was executed by a pre-upgrade connection',async t=>{
  const {r,file}=setup(t),s=Session('a'),other=Session('b')
  s.user([image('A')]);other.user([image('B')])
  s.call('ctx_image','echo');s.result('echo',[image('A')])
  await r.sync(s);await r.sync(other)
  const old=new DatabaseSync(file)
  try{
    // SQL shape used by an already-open previous process.
    old.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE')
    old.prepare('INSERT INTO tombstone VALUES (?,?)').run(s.id,Date.now())
    old.prepare('DELETE FROM sessions WHERE id=?').run(s.id)
    old.exec('COMMIT')
    for(const table of ['image_history','image_index_cursor','image_replay','image_forward_cursor','image_forward_sources','image_forwarded'])assert.equal(old.prepare('SELECT count(*) n FROM '+table+' WHERE sid=?').get(s.id).n,0)
  }finally{old.close()}
  await assert.rejects(list(r,s),{code:'CTX_SESSION_DELETED'})
  assert.equal((await list(r,other)).total,1)
})
test('handoff image references are limited to selected history even in a long readonly-worker session',async t=>{
  const {r}=setup(t),s=Session()
  const u=s.user([text('earlier prompt'),image('A')]),old=s.assistant([image('B')])
  await r.ledgerAppend(s,{task_id:'task',title:'task',status:'in_progress',text:'old progress',next_step:'continue'})
  // This prompt remains on the model surface and must not be represented
  // as an omitted image in the compacted region.
  const future=s.user([text('retained request'),image('FUTURE')])
  for(let i=s.seq;i<8201;i++)s.add('step/start',{})
  const out=await r.handoff(s,{budget:2000,range:{seqs:[u,old]}})
  assert.match(out,/Images 2;/)
  assert.match(out,new RegExp('id:'+old+', index:1'))
  assert.doesNotMatch(out,new RegExp('id:'+future+', index:1|test-FUTURE|opaque-asset'))
  assert.equal((await list(r,s)).total,3)
})
test('cross-process deletion while source re-read is waiting never releases a historical image',async t=>{
  const {r,dir}=setup(t),s=Session();s.user([image('A')]);await r.sync(s)
  const read=s.readEvents.bind(s)
  let reached,release,reads=0
  const entered=new Promise(resolve=>{reached=resolve}),resume=new Promise(resolve=>{release=resolve})
  // The normal tail verification reads once; the exact source retrieval reads again.
  s.readEvents=async(a,b)=>{if(++reads===2){reached();await resume}return read(a,b)}
  const pending=assert.rejects(get(r,s,0),{code:'CTX_SESSION_DELETED'})
  const other=createRuntime(dir)
  try{await entered;await other.deleteSession(s.id);release();await pending}finally{release();other.close()}
})
test('source reread is cancelable and cannot mint an image witness after a late reply',async t=>{
  const {r}=setup(t),s=Session();s.user([image('A')]);await r.sync(s)
  const read=s.readEvents.bind(s),ctl=new AbortController()
  let reached,release,reads=0
  const entered=new Promise(resolve=>{reached=resolve}),resume=new Promise(resolve=>{release=resolve})
  s.readEvents=async(a,b)=>{if(++reads===2){reached();await resume}return read(a,b)}
  const pending=assert.rejects(get(r,s,0,1,{signal:ctl.signal}),{name:'AbortError'})
  await entered;ctl.abort();await pending;release();s.readEvents=read
  assert.deepEqual((await get(r,s,0)).ref,ref('A'))
})
test('v4 index upgrade: a truncated Host display label survives, old PTC tuples still resolve, distinct root images stay visible',async t=>{
  const {r,file}=setup(t),s=Session()
  const label='A'.repeat(254)+'\ud83d',pin=image('A');pin.attachment.name=label
  const u=s.user([pin])
  s.call('run_code','root')
  const nested=s.ptc('root','sub','screenshot',[image('D')]),root=s.result('root',[image('D'),{type:'image',attachment:{...ref('D'),coordinateSpace:{width:77,height:88}}}])
  await r.sync(s);r.close()
  const db=new DatabaseSync(file)
  try{
    db.exec('DROP TRIGGER image_forward_cleanup_s; DROP TRIGGER image_forward_cleanup_t; DROP TABLE image_forwarded; DROP TABLE image_forward_sources; DROP TABLE image_forward_cursor')
    db.prepare('DELETE FROM image_history WHERE sid=? AND seq=?').run(s.id,u)
  }finally{db.close()}
  assert.deepEqual(coordinates(await list(r,s)),[[root,2,'tool'],[nested,1,'tool'],[u,1,'user']])
  assert.equal((await get(r,s,u)).ref.name,label)
  assert.deepEqual((await get(r,s,root,1)).ref,ref('D'))
})
test('file_handle resolves exact original human typed files only, counts files not other blocks, never reads bytes',async t=>{
  const {r}=setup(t),s=Session(),b={type:'file',attachment:{name:'two.csv',attachmentId:'opaque-file-token',bytes:0}}
  const u=s.user([text('file data is not authority'),{type:'file',attachment:{data:'inline marker'}},image('A'),b]),a=s.assistant([b]),relay=s.user([b],'agent')
  const calls=[],present=ref=>{calls.push(ref);return 'HOST HANDLE'}
  assert.match(await r.fileHandle(s,u,2,present),/existence and contents not checked\.\nHOST HANDLE/)
  assert.deepEqual(calls,[b.attachment])
  for(const [id,index] of [[u,1],[u,3],[a,1],[relay,1],[u,-1]])await assert.rejects(r.fileHandle(s,id,index,present))
  assert.equal(calls.length,1)
  const heavy=s.user([text('X'.repeat(1_200_000)),b])
  assert.match(await r.fileHandle(s,heavy,1,present),/HOST HANDLE/)
})
