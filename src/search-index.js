// Lossless search acceleration: a small per-row Bloom OR-set over UTF-16
// trigrams. False positives are always checked by SQLite instr(lower(...)).
// It may never reject a substring accepted by that authoritative expression.
const WORDS=32,MAX_INDEXED=65536
const ascii=c=>c>=65&&c<=90?c+32:c
function addAll(bits,value){
  const v=value.isWellFormed()?value:value.toWellFormed()
  if(v.length<3)return
  let a=ascii(v.charCodeAt(0)),b=ascii(v.charCodeAt(1)),last=-1
  for(let i=2;i<v.length;i++){
    const c=ascii(v.charCodeAt(i))
    // Repeated trigrams are ubiquitous in generated or binary-like logs.
    let h=Math.imul(a,0x1e35a7bd)^Math.imul(b,0x9e3779b9)^Math.imul(c,0x85ebca6b)
    h=(h^(h>>>16))&1023
    if(h!==last){bits[h>>>5]|=1<<(h&31);last=h}
    if(a===b&&b===c){while(i+1<v.length&&ascii(v.charCodeAt(i+1))===c)i++}
    a=b;b=c
  }
}
export function signature(fields){
  let length=0
  for(const f of fields){length+=f.length;if(length>MAX_INDEXED)return null}
  const bits=new Uint32Array(WORDS)
  for(const f of fields)addAll(bits,f)
  // Explicit little-endian format, independent of host CPU byte order.
  const result=Buffer.alloc(WORDS*4)
  for(let i=0;i<WORDS;i++)result.writeUInt32LE(bits[i],i*4)
  return result
}
export function searchMask(query){
  if(typeof query!=='string'||query.length<3||query.length>MAX_INDEXED)return null
  return signature([query])
}
export function mightContain(sig,mask){
  if(!(sig instanceof Uint8Array)||sig.length!==WORDS*4||!(mask instanceof Uint8Array)||mask.length!==WORDS*4)return 1
  for(let i=0;i<sig.length;i++)if((sig[i]&mask[i])!==mask[i])return 0
  return 1
}
