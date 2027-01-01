// Conservative *estimate*, not an exact JS heap or SQLite allocation measure.
// Read lengths and keys, never stringify/flatten large strings on the host to
// choose a route. Cap traversal before building an unbounded array of values.
// Soft routing cutover preserves the old ~256K UTF-16-unit single-event
// cutoff, now expressed as estimated bytes and applied to the *whole* batch.
export const HOST_BATCH=128,SMALL=256*1024,ROUTE_BYTES=512*1024,CHUNK=2*1024*1024,SINGLE=64*1024*1024
export function estimateEvent(event,ceiling=SMALL){
  const stack=[event];let bytes=0,nodes=0,edges=0
  while(stack.length){
    const v=stack.pop()
    if(typeof v==='string')bytes+=v.length*2
    else if(v&&typeof v==='object'){
      if(++nodes>4096)return ceiling
      bytes+=32
      if(Array.isArray(v)){
        if(v.length>4096||(edges+=v.length)>32768)return ceiling
        bytes+=v.length*8
        for(let i=0;i<v.length;i++)stack.push(v[i])
      }else{
        const proto=Object.getPrototypeOf(v);if(proto!==null&&proto!==Object.prototype)return ceiling // not a JSON record
        for(const key in v){
          if(++edges>32768)return ceiling
          if(!Object.hasOwn(v,key))continue
          bytes+=key.length*2+8;if(bytes>=ceiling)return ceiling
          stack.push(v[key])
        }
      }
    }else bytes+=8
    if(bytes>=ceiling)return ceiling
  }
  return bytes
}
// The host read must have supplied its *entire* requested interval. Only
// transport chunks (not truncated host reads) may be shorter than requested.
export function transportPrefix(events){
  let bytes=0,i=0
  for(;i<events.length;i++){
    const n=estimateEvent(events[i],SINGLE)
    if(i&&bytes+n>CHUNK)break
    if(n>=SINGLE)throw Error('单个宿主事件超过归档安全内存预算；原始宿主日志和已提交批次保留，未换窗')
    bytes+=n
  }
  return i===events.length?events:events.slice(0,i)
}
