import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {signature,searchMask,mightContain} from '../../src/search-index.js'
test('Bloom substring pruning is never stronger than SQLite ASCII-lower instr (seeded Unicode fuzz)',()=>{
 const db=new DatabaseSync(':memory:')
 const exact=db.prepare('SELECT instr(lower(?),lower(?)) n')
 let x=0x6b37bf85
 const rand=n=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return x%n}
 const alphabet=['a','Z','Q','0','%','_','"','\\','\0','\n',' ', 'é','É','İ','Σ','ß','中','😃','𠮷','\uD800','\uDC00','é','Ａ']
 function str(n){let out='';for(let i=0;i<n;i++)out+=alphabet[rand(alphabet.length)];return out}
 try{
   for(let i=0;i<3000;i++){
     const fields=[str(rand(70)),str(rand(35)),str(rand(20)),str(rand(35))]
     const sig=signature(fields),source=fields[rand(fields.length)]
     const start=rand(source.length+1),end=start+rand(18)
     const q=i%3===0?str(rand(18)):i%3===1?source.slice(start,end):source.slice(start,end).replace(/[a-zA-Z]/g,m=>m===m.toUpperCase()?m.toLowerCase():m.toUpperCase())
     const wanted=fields.some(f=>exact.get(f,q).n>0),mask=searchMask(q)
     if(wanted&&mask)assert.equal(mightContain(sig,mask),1,'false negative: '+JSON.stringify({fields,q}))
   }
   for(const q of ['','a','😃','ab','x'.repeat(70000)])assert.equal(searchMask(q),null)
   assert.equal(signature(['x'.repeat(70000)]),null)
   assert.equal(mightContain(null,searchMask('xyz')),1)
 }finally{db.close()}
})

test('Unicode Bloom admits every folded literal and large native markers never claim Unicode-only casing',async()=>{
 const {fold,rowSignature,literalPosition}=await import('../../src/search-index.js')
 let seed=23
 const next=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n)
 const chars=Array.from('abKİKΟΣςßÉé𐐀𐐨中🙂\0\uFFFD')
 for(let i=0;i<3000;i++){
  const value=Array.from({length:next(80)},()=>chars[next(chars.length)]).join('')
  const normalized=fold(value),a=next(normalized.length+1),needle=normalized.slice(a,a+3+next(8))
  const mask=searchMask(needle)
  if(mask&&fold(value).includes(fold(needle)))assert.equal(mightContain(rowSignature([value]),mask),1)
 }
 const big='报告🙂 A_'.repeat(17000),safe=rowSignature([big])
 assert.deepEqual(safe,Buffer.from([0xa5]))
 for(const ch of ['İ','K','É','Σ','ς','𐐀'])assert.equal(rowSignature([big+ch]),null)
 assert.equal(literalPosition('xİ😃K',fold('K')),5)
 assert.equal(literalPosition('xİ😃K',fold('\u0307')),2)
})
