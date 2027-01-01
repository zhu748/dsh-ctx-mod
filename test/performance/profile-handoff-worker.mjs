// Instrument a disposable clone's handoff worker on synthetic events only.
// Usage: node test/performance/profile-handoff-worker.mjs target output-json [events=100000] [repeat=3]
import {copyFileSync,cpSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
const root=fileURLToPath(new URL('../../',import.meta.url)),target=resolve(process.argv[2]??root),out=resolve(process.argv[3]??'test-results/handoff-worker-profile.json')
const events=Number(process.argv[4]??100000),repeat=Number(process.argv[5]??3)
assert(Number.isSafeInteger(events)&&events>=10000&&events<=200000)
assert(Number.isSafeInteger(repeat)&&repeat>=1&&repeat<=8)
// Prefer the workspace volume rather than tmpfs for long synthetic databases.
mkdirSync(join(root,'test-results'),{recursive:true})
const lab=mkdtempSync(join(root,'test-results','profile-')),copy=join(lab,'package'),src=join(copy,'src'),profiles=join(lab,'samples')
mkdirSync(copy);mkdirSync(profiles)
try{
  cpSync(join(target,'src'),src,{recursive:true});copyFileSync(join(target,'package.json'),join(copy,'package.json'))
  const worker=join(src,'performance','worker.js')
  let code=readFileSync(worker,'utf8')
  const anchor='value=await renderInDb(db,sid,option)'
  assert(code.includes(anchor),'profile hook does not match this worker version')
  copyFileSync(fileURLToPath(new URL('./projection-profile-probe.mjs',import.meta.url)),join(src,'performance','_profile-handoff.mjs'))
  code="import {profileProjection} from './_profile-handoff.mjs'\n"+code.replace(anchor,`value=await profileProjection(${JSON.stringify(profiles)}+'/handoff-'+sid+'-'+Date.now()+'.json',()=>renderInDb(db,sid,option))`)
  writeFileSync(worker,code)
  const cmd=spawnSync(process.execPath,[fileURLToPath(new URL('./run.mjs',import.meta.url)),'--target',copy,'--events',String(events),'--sessions','1','--tasks','32','--phase','hot','--repeat',String(repeat),'--profile-append','--root',lab,'--json',join(lab,'benchmark.json')],{encoding:'utf8',timeout:360000,maxBuffer:1024*1024})
  if(cmd.error||cmd.status!==0)throw Error(cmd.error??(cmd.stderr+'\n'+cmd.stdout))
  const benchmark=JSON.parse(readFileSync(join(lab,'benchmark.json'),'utf8'))
  assert(benchmark.success,benchmark.error)
  const samples=readdirSync(profiles).map(f=>JSON.parse(readFileSync(join(profiles,f),'utf8')))
  assert.equal(samples.length,repeat)
  const result={kind:'instrumented temporary clone; diagnostic SQL/CPU, not normal throughput',events,repeat,benchmark,handoffProfiles:samples}
  mkdirSync(resolve(out,'..'),{recursive:true});writeFileSync(out,JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify({events,repeat,hot:benchmark.rows.filter(r=>r.name.startsWith('hot.')).map(r=>({name:r.name,ms:r.ms,gap:r.maxHeartbeatGapMs})),handoffProfiles:samples.map(s=>({wallMs:s.wallMs,sql:s.sql.slice(0,4),cpu:s.cpuSelfSamples.slice(0,6)})),append:benchmark.appendDiagnostic},null,2))
}finally{rmSync(lab,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
