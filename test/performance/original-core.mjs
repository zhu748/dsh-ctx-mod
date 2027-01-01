// Direct, host-independent source cross-check: reads a checked-out ctx-mod,
// never starts Claude's hooks. No summarizer, provider or network calls.
import {pathToFileURL} from 'node:url'
import {resolve,join} from 'node:path'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const [upstream,baseline,candidate]=process.argv.slice(2)
assert(upstream&&baseline&&candidate,'usage: node original-core.mjs <ctx-mod source dir> <old DSH tgz extracted> <candidate tgz extracted>')
const results=[],rows=Array.from({length:1024},(_,i)=>({seq:i+1,window:1+Math.floor(i/512),text:'必须保存输入格式。Decision '+(i+1),ts:1700000000000+i}))
for(const [name,path] of [['original',join(upstream,'hooks/lib/decisions.ts')],['published',join(baseline,'src/core/ported/decisions.js')],['candidate',join(candidate,'src/core/ported/decisions.js')]]){
  const {renderDecisions}=await import(pathToFileURL(resolve(path)))
  renderDecisions(rows.slice(0,10),2500,2)
  const trials=[];let text
  for(let i=0;i<3;i++){const t=performance.now();text=renderDecisions(rows,2500,2);trials.push(+(performance.now()-t).toFixed(2))}
  const ids=[...text.matchAll(/^- \[#(\d+)\]/gm)].map(x=>+x[1])
  assert.equal(ids.at(-1),1024);assert.equal(new Set(ids).size,ids.length)
  for(let i=1;i<ids.length;i++)assert.equal(ids[i-1]+1,ids[i])
  assert(text.length<=2500);results.push({name,moduleSha256:createHash('sha256').update(readFileSync(path)).digest('hex'),ms:trials,firstRetained:ids.at(0),lastRetained:ids.at(-1),numRetained:ids.length,chars:text.length})
}
console.log(JSON.stringify({node:process.version,scope:'pure renderDecisions only; 1024 deterministic source rows, 2500-character budget, 3 trials; no host or provider',results},null,2))
