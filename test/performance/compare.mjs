// Report only; never compare dissimilar fixtures. A single ratio isn't a release guarantee.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const [a,b]=process.argv.slice(2).map(p=>JSON.parse(readFileSync(p,'utf8')))
assert(a.success&&b.success,'need two successful benchmark records')
assert.equal(a.schema,b.schema);assert.deepEqual(a.parameters,b.parameters,'fixture mismatch')
for(const k of ['os','arch','node'])assert.equal(a.host[k],b.host[k],'environment mismatch: '+k)
const rows=new Map(b.rows.map(x=>[x.name,x]))
const score=(a,b)=>b===0?'n/a':(a/b).toFixed(2)+'x'
console.log('Operation | Before ms | After ms | Before/after | Max gap before/after ms')
for(const p of a.rows){const q=rows.get(p.name);assert(q,'case missing '+p.name);console.log([p.name,p.ms,q.ms,score(p.ms,q.ms),p.maxHeartbeatGapMs+' / '+q.maxHeartbeatGapMs].join(' | '))}
