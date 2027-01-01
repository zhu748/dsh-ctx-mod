// Cold/heavy archive projection. One disposable writer thread, bounded queue,
// bounded outstanding log reads. The main thread owns the authoritative DSH
// Session and does not expose arbitrary host RPC, methods, files or secrets.
import {Worker} from 'node:worker_threads'
import {fileIdentity,assertFileIdentity} from './dispatch.js'
import {HOST_BATCH,transportPrefix} from './event-budget.js'
import {hostRead} from './host-read.js'
const MAX_QUEUE=16,JOB_TIMEOUT=12*60*1000
const queue=[];let active=false
const int=n=>Number.isSafeInteger(n)&&n>=0
const abortError=()=>Object.assign(Error('归档投影已取消；已提交批次保留，未换窗'),{name:'AbortError',code:'ABORT_ERR'})
function transferError(e){
  const out=Error(String(e?.message??e).slice(0,500))
  if(['CTX_DB_BUSY','CTX_ARCHIVE_IDENTITY_CHANGED','CTX_SESSION_IDENTITY_CHANGED','CTX_SESSION_DELETED'].includes(e?.code))out.code=e.code
  return out
}
function pump(){
  if(active)return
  const job=queue.shift();if(!job)return
  if(job.done)return pump()
  active=true;job.running=true
  const {file,end}=job.data
  const reads=new AbortController
  let worker,failed,reported,received=false,reply,reading=false,lastId=0,closing=false
  const fail=e=>{
    failed??=e;reads.abort(failed)
    if(worker&&!closing){closing=true;void worker.terminate().catch(()=>{})}
  }
  job.abortActive=fail
  function finish(e){
    if(job.done)return
    job.done=true;reads.abort();job.cleanup();active=false
    if(e)job.reject(e);else job.resolve(reply)
    queueMicrotask(pump)
  }
  function checkFile(){
    assertFileIdentity(file,job.identity)
  }
  try{
    if(job.signal?.aborted)return finish(abortError())
    checkFile()
    worker=new Worker(new URL('./projection-worker.js',import.meta.url),{
      workerData:{...job.data,identity:job.identity},execArgv:[],env:{},resourceLimits:{maxOldGenerationSizeMb:512},
    })
    worker.once('error',e=>fail(Error('归档工作线程异常，未换窗：'+String(e.message??e).slice(0,500))))
    worker.once('messageerror',()=>fail(Error('归档工作线程响应无法解码，未换窗')))
    worker.on('message',async m=>{
      if(failed)return
      try{
        if(!m||received||reading)throw Error('归档工作线程协议无效，未换窗')
        if(m.type==='read'){
          if(!int(m.id)||m.id!==lastId+1||!int(m.begin)||!int(m.stop)||m.stop<=m.begin||
            m.stop>end||m.stop-m.begin>HOST_BATCH)throw Error('归档工作线程请求超出宿主事件边界')
          lastId=m.id;reading=true
          checkFile();const events=await hostRead(job.readEvents,m.begin,m.stop,reads.signal)
          // A cancelled or terminated worker must not receive a late host reply.
          if(failed||job.done)return
          job.signal?.throwIfAborted();checkFile()
          if(!Array.isArray(events)||events.length!==m.stop-m.begin)throw Error('宿主日志缺口或编号不连续；保留已提交归档')
          for(let i=0;i<events.length;i++)if(!events[i]||events[i].seq!==m.begin+i)throw Error('宿主日志缺口或编号不连续；保留已提交归档')
          worker.postMessage({type:'events',id:m.id,events:transportPrefix(events)})
          reading=false;return
        }
        if(m.type!=='result'||typeof m.ok!=='boolean')throw Error('归档工作线程结果协议无效，未换窗')
        received=true
        if(m.ok){
          const {cursor,tail}=m.value??{}
          if(!int(cursor)||cursor!==end||!(cursor===0?tail===null:typeof tail==='string'&&/^[A-Fa-f0-9]{64}$/.test(tail)))throw Error('归档工作线程返回游标无效，未换窗')
          reply={cursor,tail}
        }else reported=transferError(m.error??'归档投影失败')
      }catch(e){fail(job.signal?.aborted?abortError():transferError(e))}
    })
    worker.once('exit',code=>{
      if(job.signal?.aborted)return finish(abortError())
      if(failed)return finish(failed)
      if(code!==0||!received)return finish(Error('归档工作线程未完成；从已提交批次恢复'))
      try{checkFile()}catch(e){return finish(e)}
      finish(reported)
    })
  }catch(e){finish(e)}
}
export function runProjectionWorker({file,sid,birth,hostSeq,end,trust,readEvents,signal}){
  if(signal?.aborted)return Promise.reject(abortError())
  if(typeof sid!=='string'||!sid||sid.length>4096||!Number.isSafeInteger(birth)||!int(hostSeq)||!int(end)||end>hostSeq||typeof readEvents!=='function')return Promise.reject(Error('无效的归档投影边界'))
  if(trust&&(!int(trust.cursor)||trust.cursor>end||!(trust.cursor===0?trust.tail===null:typeof trust.tail==='string'&&/^[A-Fa-f0-9]{64}$/.test(trust.tail))))return Promise.reject(Error('无效的已核验归档前缀'))
  if(queue.length>=MAX_QUEUE)return Promise.reject(Error('归档队列繁忙，请稍后重试'))
  return new Promise((resolve,reject)=>{
    const identity=fileIdentity(file),data={file,sid,birth,hostSeq,end,trust:trust?{cursor:trust.cursor,tail:trust.tail}:undefined}
    const job={data,identity,signal,readEvents,resolve,reject,done:false,running:false}
    const stop=e=>{
      if(job.done)return
      if(job.running)return job.abortActive(e)
      job.done=true;const i=queue.indexOf(job);if(i>=0)queue.splice(i,1)
      job.cleanup();reject(e)
    }
    const abort=()=>stop(abortError())
    const timeout=setTimeout(()=>stop(Error('归档投影超时；已提交批次保留，未换窗')),JOB_TIMEOUT)
    job.cleanup=()=>{clearTimeout(timeout);signal?.removeEventListener('abort',abort)}
    signal?.addEventListener('abort',abort,{once:true})
    if(signal?.aborted)return abort()
    queue.push(job);pump()
  })
}
