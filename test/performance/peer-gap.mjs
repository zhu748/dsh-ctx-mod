// Repeat the same multi-connection workload against an unpacked package root.
// Only the final reader sync is timed; each of the peer's four new events and
// the previously verified live-Session tail must still be checked.
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
const [target,output,location=tmpdir()]=process.argv.slice(2),N=20000
assert(target&&output,'node test/performance/peer-gap.mjs TARGET OUTPUT [TEMP-ROOT]')
const src=resolve(target),{createRuntime}=await import(pathToFileURL(join(src,'src/runtime.js'))),pkg=JSON.parse(readFileSync(join(src,'package.json'),'utf8'))
mkdirSync(location,{recursive:true});const root=mkdtempSync(join(resolve(location),'dsh-peer-gap-')),runs=[]
let live,peer
try{
  live=createRuntime(root);peer=createRuntime(root)
  const birth=1700000000000;let count=N,collector=null
  const event=seq=>({seq,time:birth+seq,type:'step/start',data:{note:'deterministic fixture '+seq}})
  const session=()=>({id:'peer-gap',header:{id:'peer-gap',createdAt:birth},get seq(){return count},async readEvents(a,b){if(collector)collector.push([a,b]);return Array.from({length:b-a},(_,i)=>event(a+i))}})
  const a=session(),b=session()
  await live.sync(a);await peer.sync(b)
  for(let i=0;i<5;i++){
    count+=4;await peer.sync(b)
    collector=[]
    let previous=performance.now(),maxGap=0
    const tick=()=>{const now=performance.now();maxGap=Math.max(now-previous,maxGap);previous=now}
    const heartbeat=setInterval(tick,5),start=performance.now(),cpu=process.cpuUsage();let ms,delta,out
    try{out=await live.sync(a);ms=performance.now()-start;delta=process.cpuUsage(cpu);await delay(10)}finally{clearInterval(heartbeat)}
    assert.equal(out.cursor,count)
    const reads=collector;collector=null
    runs.push({cursor:count,wallMs:+ms.toFixed(3),cpuMs:+((delta.user+delta.system)/1000).toFixed(2),maxHeartbeatGapMs:+maxGap.toFixed(2),ranges:reads.length,eventsRead:reads.reduce((n,[a,b])=>n+b-a,0),minSeq:Math.min(...reads.map(r=>r[0]))})
  }
}finally{peer?.close();live?.close();rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:100})}
const report={schema:1,synthetic:true,scenario:'same live Session, independent SQLite peer commits 4 more immutable log events before each sync',version:pkg.version,node:process.version,platform:process.platform,startEvents:N,runs}
writeFileSync(output,JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify(runs))
