// Isolated read-only projection/render step. Never opens the DB via a schema
// initializer, updates rows, touches a user workspace, or invokes a model.
import {workerData,parentPort} from 'node:worker_threads'
import {DatabaseSync} from 'node:sqlite'
import {assertFileIdentity} from './dispatch.js'
import {bindStoreIdentity} from '../store.js'
import {handoffRevision,renderInDb} from '../runtime.js'
if(!parentPort)throw Error('只能在只读交接工作线程中运行')
const {file,sid,option,expectedRevision,identity}=workerData
let db,reply
try{
  assertFileIdentity(file,identity)
  db=new DatabaseSync(file,{readOnly:true,allowExtension:false})
  bindStoreIdentity(db,identity)
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=100;')
  const want=JSON.stringify(expectedRevision)
  const check=()=>{
    assertFileIdentity(file,identity)
    if(want!==JSON.stringify(handoffRevision(db,sid)))throw Error('交接期间会话归档或账本已经更改，未采用过期结果')
  }
  check()
  let value
  try{value=await renderInDb(db,sid,option)}catch(e){
    // A coverage error may enable an explicitly approved host fallback. Never
    // label a mixed/stale projection as such merely because its render failed.
    if(e.code==='CTX_MOD_LEDGER_STALE')check()
    throw e
  }
  check()
  reply={ok:true,value}
}catch(e){reply={ok:false,error:{message:String(e.message??e).slice(0,800),...(['CTX_MOD_LEDGER_STALE','CTX_ARCHIVE_IDENTITY_CHANGED','CTX_SESSION_IDENTITY_CHANGED','CTX_SESSION_DELETED'].includes(e.code)?{code:e.code}:{})}}}
finally{
  try{db?.close()}catch{reply={ok:false,error:{message:'只读交接未能关闭档案，未换窗'}}}
}
parentPort.postMessage(reply)
parentPort.close()
