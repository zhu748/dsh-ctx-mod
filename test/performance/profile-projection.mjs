// Profile a temporary clone of the candidate, NEVER a deployed plugin/session.
// Usage: node test/performance/profile-projection.mjs [target checkout] [output JSON] [repeated|mixed]
import {copyFileSync,cpSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
const root=fileURLToPath(new URL('../../',import.meta.url)),target=resolve(process.argv[2]??root),out=resolve(process.argv[3]??'test-results/projection-profile.json'),payload=process.argv[4]??'mixed'
assert(['repeated','mixed'].includes(payload))
const lab=mkdtempSync(join(tmpdir(),'dsh-projection-profile-')),copy=join(lab,'package'),src=join(copy,'src'),probeDir=join(lab,'samples')
mkdirSync(copy);mkdirSync(probeDir)
try{
  cpSync(join(target,'src'),src,{recursive:true});copyFileSync(join(target,'package.json'),join(copy,'package.json'))
  const worker=join(src,'performance','projection-worker.js')
  let code=readFileSync(worker,'utf8')
  const anchor='const r=await projectInline(db,session,end,trust,{readChunk:readEvents})'
  assert(code.includes(anchor),'profile hook does not match this projection-worker version')
  copyFileSync(fileURLToPath(new URL('./projection-profile-probe.mjs',import.meta.url)),join(src,'performance','_profile-projection.mjs'))
  code="import {profileProjection} from './_profile-projection.mjs'\n"+code.replace(anchor,`const r=await profileProjection(${JSON.stringify(probeDir)}+'/worker-'+sid+'-'+Date.now()+'.json', wrap=>projectInline(db,session,end,trust,{readChunk:wrap(readEvents)}))`)
  writeFileSync(worker,code)
  const cmd=spawnSync(process.execPath,[fileURLToPath(new URL('./run.mjs',import.meta.url)),'--target',copy,'--events','10000','--sessions','1','--tasks','32','--payload',payload,'--phase','cold','--root',lab,'--json',join(lab,'benchmark.json')],{encoding:'utf8',timeout:180000,maxBuffer:1024*1024})
  if(cmd.error||cmd.status!==0)throw Error(cmd.error??cmd.stderr??cmd.stdout)
  const bench=JSON.parse(readFileSync(join(lab,'benchmark.json'),'utf8'))
  assert(bench.success)
  const samples=readdirSync(probeDir).map(f=>JSON.parse(readFileSync(join(probeDir,f),'utf8')))
  assert(samples.length>0)
  const result={kind:'instrumented temporary clone; diagnostic only (do not compare throughput to normal run)',payload,benchmark:bench,profiles:samples}
  mkdirSync(resolve(out,'..'),{recursive:true});writeFileSync(out,JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify({payload,profiles:samples.map(s=>({wallMs:s.wallMs,readWaitMs:s.readWaitMs,sql:s.sql.slice(0,8),cpu:s.cpuSelfSamples.slice(0,8)}))},null,2))
} finally {rmSync(lab,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
