// Print a Markdown digest from checked-in raw samples, keeping unlike profile data separate.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const dir=new URL('./evidence/',import.meta.url)
const get=(version,group)=>JSON.parse(readFileSync(new URL(version+'/'+group+'.json',dir)))
const cases=[['10k-two-sessions','10k × 2'],['100k','100k × 1'],['200k','200k × 1'],['16m-long-field','16 MiB × 1']]
const fields=[['索引冷启动','sync.cold.parallel-sessions'],['账本写','ledger.append'],['账本精确查','ledger.exact'],['原文深页','history.exact.deep-page'],['8 次搜索','history.search.burst-8'],['交接','handoff.runtime.large-history']]
console.log('| 负载 | '+fields.map(([name])=>name+' ms').join(' | ')+' | 冷投影最大心跳间隔 ms | 全程峰值 RSS MiB |')
console.log('|'+Array(fields.length+3).fill('---').join('|')+'|')
const fmt=n=>n<10?n.toFixed(1):Math.round(n).toString()
for(const [key,name] of cases){
 const [old,now]=['v0.1.0','v0.2.0'].map(version=>get(version,key))
 assert(old.success&&now.success);assert.deepEqual(old.parameters,now.parameters)
 const out=new Map(now.rows.map(x=>[x.name,x])),op=x=>old.rows.find(o=>o.name===x)
 const pair=(a,b)=>fmt(a)+' → '+fmt(b)
 console.log('| '+[name,...fields.map(([,x])=>pair(op(x).ms,out.get(x).ms)),pair(op(fields[0][1]).maxHeartbeatGapMs,out.get(fields[0][1]).maxHeartbeatGapMs),pair(Math.max(...old.rows.map(r=>r.processPeakRssMiB)),Math.max(...now.rows.map(r=>r.processPeakRssMiB)))].join(' | ')+' |')
}
