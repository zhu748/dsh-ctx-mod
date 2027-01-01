// Isolated read-only projection/render step. Never opens the DB via a schema
// initializer, updates rows, touches a user workspace, or invokes a model.
import {workerData,parentPort} from 'node:worker_threads'
import {DatabaseSync} from 'node:sqlite'
import {assertFileIdentity} from './dispatch.js'
import {bindStoreIdentity,assertActive,sessionBinding,state,verifyHash,registerSearchFunctions} from '../store.js'
import {eventImages,eventFileRef} from '../image-index.js'
import {handoffRevision,renderInDb,searchInDb} from '../runtime.js'
if(!parentPort)throw Error('只能在只读交接工作线程中运行')
const {file,sid,option,expectedRevision,identity}=workerData
let db,reply
try{
  assertFileIdentity(file,identity)
  db=new DatabaseSync(file,{readOnly:true,allowExtension:false})
  bindStoreIdentity(db,identity)
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=100;')
  let value
  if(workerData.operation==='image-source'){
    // The ref and hash come from the same exact structured-cloned event and
    // fingerprint check. Do not hold a SQLite read lock while JSON hashing
    // multi-MiB events: unrelated sessions may need to commit concurrently.
    const {event,index,birth}=workerData
    if(!sessionBinding(db,sid,birth)||event.seq<0||event.seq>=state(db,sid).cursor)throw Error('图片来源不在已核验归档内')
    const hash=Buffer.from(verifyHash(db,sid,event)).toString('hex').toUpperCase()
    if(workerData.kind==='file'){
      const ref=eventFileRef(event,index)
      if(!ref)throw Error('历史文件来源没有可恢复的原始引用')
      value={hash,ref}
    }else{
      const img=eventImages(event).find(x=>x.index===index)
      if(!img)throw Error('历史图片来源没有可恢复的原始引用')
      value={hash,role:img.role,transport:img.transport,ref:img.ref}
    }
    assertActive(db,sid)
  }else if(workerData.operation==='history-search'){
    const {birth,cursor,input}=workerData
    const check=()=>{
      assertFileIdentity(file,identity)
      if(!sessionBinding(db,sid,birth))throw Error('历史检索会话不存在')
      const s=state(db,sid)
      if(s.cursor!==cursor)throw Error('历史检索期间宿主归档边界改变，请重试')
      return s
    }
    registerSearchFunctions(db)
    value=await searchInDb(db,sid,check(),input)
    check()
    if(typeof value!=='string'||!value||value.length>262144)throw Error('历史检索结果超过安全传输预算；请缩小查询范围')
  }else{
    const want=JSON.stringify(expectedRevision)
    const check=()=>{
      assertFileIdentity(file,identity)
      if(want!==JSON.stringify(handoffRevision(db,sid)))throw Error('交接期间会话归档或账本已经更改，未采用过期结果')
    }
    check()
    try{value=await renderInDb(db,sid,option)}catch(e){
      // A coverage error may enable an explicitly approved host fallback. Never
      // label a mixed/stale projection as such merely because its render failed.
      if(e.code==='CTX_MOD_LEDGER_STALE')check()
      throw e
    }
    check()
  }
  reply={ok:true,value}
}catch(e){reply={ok:false,error:{message:String(e.message??e).slice(0,800),...(['CTX_MOD_LEDGER_STALE','CTX_ARCHIVE_IDENTITY_CHANGED','CTX_SESSION_IDENTITY_CHANGED','CTX_SESSION_DELETED'].includes(e.code)?{code:e.code}:{})}}}
finally{
  try{db?.close()}catch{reply={ok:false,error:{message:'只读交接未能关闭档案，未换窗'}}}
}
parentPort.postMessage(reply)
parentPort.close()
