// Durable projection only. This worker cannot access DSH's session methods,
// select compaction ranges, contact providers, or write host history.
import {parentPort,workerData} from 'node:worker_threads'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {assertFileIdentity} from './dispatch.js'
import {HOST_BATCH} from './event-budget.js'
import {projectInline,sql,assertActive,bindStoreIdentity} from '../store.js'
if(!parentPort)throw Error('仅在归档工作线程中运行')
const {file,sid,birth,hostSeq,end,trust,identity}=workerData
let db,pending,id=0,reply,span=HOST_BATCH
function checkFile(){
  assertFileIdentity(file,identity)
}
function readEvents(begin,stop){
  if(pending)throw Error('归档每次只允许请求一个事件批次')
  if(!Number.isSafeInteger(begin)||!Number.isSafeInteger(stop)||begin<0||stop<=begin||stop>end||stop-begin>HOST_BATCH)throw Error('归档事件请求超出宿主边界')
  checkFile()
  stop=Math.min(stop,begin+span)
  return new Promise((resolve,reject)=>{
    pending={resolve,reject,id:++id,n:stop-begin};parentPort.postMessage({type:'read',id,begin,stop})
  })
}
const onMessage=m=>{
  if(!pending||!m||m.type!=='events'||m.id!==pending.id||!Array.isArray(m.events)||!m.events.length||m.events.length>pending.n){
    const e=Error('归档宿主事件协议无效')
    if(!pending)throw e
    pending.reject(e);pending=undefined;return
  }
  const p=pending;pending=undefined
  // Narrow subsequent host reads after a heavy batch, ramp up on lighter rows.
  span=m.events.length<p.n?m.events.length:Math.min(HOST_BATCH,span*2)
  p.resolve(m.events)
}
parentPort.on('message',onMessage)
parentPort.once('messageerror',e=>{if(pending){const p=pending;pending=undefined;p.reject(e)}else throw e})
try{
  checkFile()
  // URI mode=rw forbids SQLite's default CREATE on a disappeared archive.
  const uri=pathToFileURL(file);uri.searchParams.set('mode','rw')
  db=new DatabaseSync(uri,{allowExtension:false})
  bindStoreIdentity(db,identity)
  // Existing private file only; migrations and pending-deletion replay belong
  // to the parent openStore path. This uses the same projection transactions.
  db.exec('PRAGMA busy_timeout=100; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;')
  checkFile()
  const session={id:sid,header:{id:sid,createdAt:birth},seq:hostSeq,readEvents}
  const r=await projectInline(db,session,end,trust,{readChunk:readEvents})
  assertActive(db,sid);checkFile()
  // Read witnesses in one SQLite statement, so another process cannot race
  // two independent cursor/tail queries into a falsely trusted prefix.
  const w=sql(db,`SELECT s.birth,s.cursor,v.cursor verified,
    (SELECT hex(hash) FROM event_hash WHERE sid=s.id AND seq=s.cursor-1) tail
    FROM sessions s JOIN v2_state v ON v.sid=s.id WHERE s.id=?`).get(sid)
  if(!w||w.birth!==birth||w.cursor!==r.cursor||w.verified!==r.cursor||w.cursor!==end||!(w.cursor===0?w.tail===null:typeof w.tail==='string'&&/^[A-Fa-f0-9]{64}$/.test(w.tail)))throw Error('已提交归档游标或校验见证改变，请重试')
  reply={type:'result',ok:true,value:{cursor:w.cursor,tail:w.tail}}
}catch(e){reply={type:'result',ok:false,error:{message:String(e.message??e).slice(0,500),...(['CTX_DB_BUSY','CTX_ARCHIVE_IDENTITY_CHANGED','CTX_SESSION_IDENTITY_CHANGED','CTX_SESSION_DELETED'].includes(e.code)?{code:e.code}:{})}}}
finally{
  try{db?.close()}catch{reply={type:'result',ok:false,error:{message:'归档工作线程无法关闭档案，请重试'}}}
}
parentPort.postMessage(reply)
parentPort.close()
