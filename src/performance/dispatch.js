// Bounded, disposable workers for long handoffs. No DSH objects, RPC methods,
// credentials, or model/provider handles are sent to the read-only worker.
import {Worker} from 'node:worker_threads'
import {lstatSync} from 'node:fs'
import {dirname,isAbsolute} from 'node:path'
import {estimateEvent,SMALL} from './event-budget.js'
const MAX_QUEUE=16, JOB_TIMEOUT=120_000
let active=false
const queue=[]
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
        if(typeof m.value!=='string'||!m.value||m.value.length>262144)return fail(Error('交接工作线程返回无效交接文本，未换窗'))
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
export function runHandoffWorker({file,sid,option,expectedRevision,signal}){
  if(signal?.aborted)return Promise.reject(abortError())
  if(queue.length>=MAX_QUEUE)return Promise.reject(Error('只读交接队列繁忙，未换窗；请稍后重试'))
  return new Promise((resolve,reject)=>{
    const request={file,sid,option,expectedRevision}
    if(estimateEvent(request)>=SMALL)throw Error('交接元数据超过安全内存预算，未换窗')
    const identity=fileIdentity(file),data=structuredClone(request)
    const job={data,identity,signal,resolve,reject,running:false,finished:false}
    const stop=e=>{
      if(job.finished)return
      if(job.running)return job.abortActive(e)
      job.finished=true;const i=queue.indexOf(job);if(i>=0)queue.splice(i,1)
      job.cleanup();reject(e)
    }
    const abort=()=>stop(abortError())
    const timer=setTimeout(()=>stop(Error('只读交接超时，未换窗')),JOB_TIMEOUT)
    job.cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
    signal?.addEventListener('abort',abort,{once:true})
    if(signal?.aborted)return abort()
    queue.push(job);pump()
  })
}
