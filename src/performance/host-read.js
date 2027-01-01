// DSH's log read has no cancellation API. A caller can stop waiting, but the
// underlying read still owns its slot until it actually settles. This also
// bounds late reads left by worker exits, rather than just the worker count.
const MAX_READS=16,READ_TIMEOUT=12*60*1000
let inFlight=0
export function hostRead(read,begin,end,signal){
  signal?.throwIfAborted()
  if(inFlight>=MAX_READS)throw Error('宿主日志读取繁忙；未完成的读取仍占用名额，请稍后重试')
  inFlight++
  return new Promise((resolve,reject)=>{
    let timer
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
    const abort=()=>{cleanup();reject(signal.reason)}
    const settled=(handler,v)=>{inFlight--;cleanup();handler(v)}
    timer=setTimeout(()=>{cleanup();reject(Error('宿主日志读取超时；未采用未完成的事件'))},READ_TIMEOUT)
    signal?.addEventListener('abort',abort,{once:true})
    try{Promise.resolve(read(begin,end)).then(v=>settled(resolve,v),e=>settled(reject,e))}
    catch(e){settled(reject,e)}
  })
}
