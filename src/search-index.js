// Lossless search acceleration: a small per-row Bloom OR-set over UTF-16
// trigrams. False positives are always checked by exact literal search.
// Old signatures were ASCII-only; a mismatched encoding version MUST admit the candidate.
const WORDS=32,MAX_INDEXED=65536
// JavaScript lowercase, not SQLite's ASCII-only lower(). Normalize final
// sigma too so a literal uppercase substring at a word boundary still hits.
export const fold=value=>value.toLowerCase().replaceAll('ς','σ')
const string=v=>v instanceof Uint8Array?Buffer.from(v.buffer,v.byteOffset,v.byteLength).toString('utf16le'):v
export const searchParam=value=>value.isWellFormed()?value:Buffer.from(value,'utf16le')
export function literalPosition(source,needle){
  const v=string(source),q=string(needle),lower=fold(v),at=lower.indexOf(q)
  if(at<0)return 0
  if(lower.length===v.length)return at+1
  // U+0130 can expand to two units. Return a position in the original
  // field even when the match begins inside an expanded character.
  let off=0,lowerOff=0
  for(const ch of v){lowerOff+=ch.toLowerCase().length;if(at<lowerOff)break;off+=ch.length}
  return off+1
}
export const pathContains=(source,needle)=>fold(string(source).replaceAll('\\','/')).includes(string(needle))?1:0
const ascii=c=>c>=65&&c<=90?c+32:c
function addAll(bits,value){
  const v=fold(value)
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
  const result=Buffer.alloc(WORDS*4+1);result[WORDS*4]=2
  for(let i=0;i<WORDS;i++)result.writeUInt32LE(bits[i],i*4)
  return result
}
// Large fields do not receive a Bloom filter. A single-byte marker
// proves that Unicode folding of every searchable source field is exactly
// native SQLite ASCII lower(), so misses need not allocate giant JS strings.
const changesBeyondASCII=/[\p{Changes_When_Lowercased}--[A-Z]]|ς/v
export function rowSignature(fields){
  const sig=signature(fields)
  return sig??(fields.every(v=>!changesBeyondASCII.test(v))?Buffer.from([0xa5]):null)
}
export function searchMask(query){
  if(typeof query!=='string'||!query.isWellFormed()||query.length<3||query.length>MAX_INDEXED)return null
  return signature([query])
}
export function mightContain(sig,mask){
  if(!(sig instanceof Uint8Array)||sig.length!==WORDS*4+1||sig[WORDS*4]!==2||!(mask instanceof Uint8Array)||mask.length!==sig.length||mask[WORDS*4]!==2)return 1
  for(let i=0;i<WORDS*4;i++)if((sig[i]&mask[i])!==mask[i])return 0
  return 1
}
