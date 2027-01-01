// One bounded, disposable pool for long handoffs and exact large-event checks.
// A source check receives one event, never the live Session, RPC or provider handles.
import {Worker} from 'node:worker_threads'
import {lstatSync} from 'node:fs'
import {dirname,isAbsolute} from 'node:path'
import {estimateEvent,SMALL,SINGLE} from './event-budget.js'
import {validFileRef,validImageRef} from '../image-index.js'
const MAX_QUEUE=16, JOB_TIMEOUT=120_000
let active=false,retainedSourceBytes=0
const queue=[]
function validSourceReply(v,kind){
  if(!v||typeof v.hash!=='string'||!/^[0-9A-F]{64}$/.test(v.hash))return false
  return kind==='file'?validFileRef(v.ref):validImageRef(v.ref)&&
    ['user','assistant','tool'].includes(v.role)&&['native','ptc'].includes(v.transport)
}
const abortError=()=>Object.assign(new Error('交接已取消；保留原上下文'),{name:'AbortError',code:'ABORT_ERR'})
export function fileIdentity(file){
  if(typeof file!=='string'||!isAbsolute(file))throw Error('交接工作线程需要绝对数据库路径')
  const root=lstatSync(dirname(file),{bigint:true}),db=lstatSync(file,{bigint:true})
  if(!root.isDirectory()||!db.isFile()||db.nlink!==1n||
     (process.platform!=='win32'&&((db.mode&0o077n)!==0n||(root.mode&0o077n)!==0n)))throw Error('数据库或数据目录身份不符合私有档案约束')
  // Do not include mtime or size: writes to unrelated sessions are permitted.
  return [root.dev,root.ino,db.dev,db.ino,db.birthtimeNs].map(String).join(':')
}
export function assertFileIdentity(file,expected){
  let cause
  try{if(fileIdentity(file)===expected)return}catch(e){cause=e}
  throw Object.assign(Error('交接或归档期间数据库文件身份改变，未换窗',{cause}),{code:'CTX_ARCHIVE_IDENTITY_CHANGED'})
}
function pump(){
  if(active)return
  const job=queue.shift();if(!job)return
  if(job.finished)return pump()
  active=true;job.running=true
  let worker,reply,reported,received=false,failed,closing=false
  const fail=error=>{failed??=error;if(worker&&!closing){closing=true;void worker.terminate().catch(()=>{})}}
  job.abortActive=fail
  const finish=err=>{
    if(job.finished)return;job.finished=true;job.cleanup();active=false
    if(err)job.reject(err);else job.resolve(reply)
    queueMicrotask(pump)
  }
  try{
    if(job.signal?.aborted)return finish(abortError())
    assertFileIdentity(job.data.file,job.identity)
    worker=new Worker(new URL('./worker.js',import.meta.url),{
      workerData:{...job.data,identity:job.identity},execArgv:[],env:{},
      resourceLimits:{maxOldGenerationSizeMb:512},
    })
    worker.once('error',e=>fail(Error('交接工作线程异常，未换窗：'+String(e.message??e).slice(0,500))))
    worker.on('message',m=>{
      if(failed)return
      if(received||!m||typeof m.ok!=='boolean')return fail(Error('交接工作线程返回无效响应，未换窗'))
      received=true
      if(m.ok){
        if(job.data.operation==='image-source'){
          if(!validSourceReply(m.value,job.data.kind))
            return fail(Error('图片来源工作线程返回无效引用'))
        }else if(typeof m.value!=='string'||!m.value||m.value.length>262144)return fail(Error('只读工作线程返回空或过长文本'))
        reply=m.value
      }else{
        const e=Error(typeof m.error?.message==='string'?m.error.message.slice(0,800):'只读交接失败，未换窗')
        // Only the runtime's explicit semantic coverage failure is eligible for host fallback.
        if(['CTX_MOD_LEDGER_STALE','CTX_ARCHIVE_IDENTITY_CHANGED','CTX_SESSION_IDENTITY_CHANGED','CTX_SESSION_DELETED'].includes(m.error?.code))e.code=m.error.code
        reported=e // wait for normal exit and recheck file identity even on semantic errors
      }
    })
    worker.once('messageerror',()=>fail(Error('交接工作线程响应无法解码，未换窗')))
    worker.once('exit',code=>{
      if(job.signal?.aborted)return finish(abortError())
      if(failed)return finish(failed)
      if(code!==0||!received)return finish(Error('交接工作线程未完成，未换窗'))
      try{assertFileIdentity(job.data.file,job.identity)}catch(e){return finish(e)}
      finish(reported)
    })
  }catch(e){finish(e)}
}
// Search has no host callbacks in the child. The caller supplies only its
// validated durable boundary and bounded search arguments, never a Session.
export function runSearchWorker({file,sid,birth,cursor,input,signal}){
  if(typeof sid!=='string'||!sid||sid.length>4096||!Number.isSafeInteger(birth)||
     !Number.isSafeInteger(cursor)||cursor<0||input?.action!=='search')return Promise.reject(Error('无效历史检索边界'))
  return enqueueRead({operation:'history-search',file,sid,birth,cursor,input},signal,false)
}
export function runHandoffWorker({file,sid,option,expectedRevision,signal}){
  return enqueueRead({file,sid,option,expectedRevision},signal,false)
}
// A large immutable source event is cloned exactly once, by Worker construction.
// Borrow its host reference only within the common queue's aggregate byte cap;
// never preclone multi-MiB objects or start an unbounded number of workers.
export function runImageVerifyWorker({file,sid,birth,event,index,signal,kind='image'}){
  if(!Number.isSafeInteger(event?.seq)||event.seq<0||!Number.isSafeInteger(index)||index<1||
     typeof sid!=='string'||!sid||sid.length>4096||!Number.isSafeInteger(birth)||!['image','file'].includes(kind))return Promise.reject(Error('无效历史图片来源边界'))
  return enqueueRead({operation:'image-source',file,sid,birth,event,index,kind},signal,true)
}
function enqueueRead(request,signal,image){
  if(signal?.aborted)return Promise.reject(abortError())
  if(queue.length>=MAX_QUEUE)return Promise.reject(Error('只读交接队列繁忙，未换窗；请稍后重试'))
  return new Promise((resolve,reject)=>{
    const weight=image?estimateEvent(request,SINGLE):0
    if(image&&(weight>=SINGLE||retainedSourceBytes+weight>SINGLE))throw Error('历史图片来源超过只读工作队列安全内存预算；请稍后重试')
    if(!image&&estimateEvent(request)>=SMALL)throw Error('交接元数据超过安全内存预算，未换窗')
    const identity=fileIdentity(request.file),data=image?request:structuredClone(request)
    retainedSourceBytes+=weight
    const job={data,identity,signal,resolve,reject,running:false,finished:false}
    const stop=e=>{
      if(job.finished)return
      if(job.running)return job.abortActive(e)
      job.finished=true;const i=queue.indexOf(job);if(i>=0)queue.splice(i,1)
      job.cleanup();reject(e)
    }
    const abort=()=>stop(abortError())
    const timer=setTimeout(()=>stop(Error('只读交接超时，未换窗')),JOB_TIMEOUT)
    job.cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);retainedSourceBytes-=weight}
    signal?.addEventListener('abort',abort,{once:true})
    if(signal?.aborted)return abort()
    queue.push(job);pump()
  })
}
