// Coarse smoke limits for a 10k x 2 synthetic fixture, not a latency SLA or a model benchmark.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const r=JSON.parse(readFileSync(process.argv[2],'utf8'));assert.equal(r.schema,1);assert.equal(r.success,true,r.error)
assert.equal(r.parameters.eventsPerSession,10000)
assert.equal(r.parameters.sessions,2)
assert(r.activeHomeTokens<=1800,'active ledger home exceeded output bound')
assert(r.activeHandoffTokens<=1200 && r.runtimeHandoffTokens<=1200)
const by=new Map(r.rows.map(x=>[x.name,x]))
for(const [name,maxMs,maxGap] of [
  ['sync.cold.parallel-sessions',30000,2000],
  ['sync.warm.parallel-sessions',1000,1000],
  ['ledger.exact',1000,1000],
  ['history.exact.deep-page',750,750],
  ['history.search.burst-8',10000,1500],
  ['handoff.runtime.large-history',12000,10000],
  ['decisions.render.many',2500,2500],
]){
 const e=by.get(name);assert(e&&e.ms<=maxMs&&e.maxHeartbeatGapMs<=maxGap, name+': '+JSON.stringify(e))
}
assert(Math.max(...r.rows.map(x=>x.processPeakRssMiB))<1024,'smoke process exceeded 1 GiB peak RSS')
console.log('Passed coarse smoke ceilings on this environment; see docs/PERFORMANCE.md for limitations.')
