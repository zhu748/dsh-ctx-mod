// Release gate for a PREBUILT artifact. Requires official CLI and three
// trusted older packages; never installs/publishes to a real user's profile.
// See docs/REAL-DSH-v04.zh.md for environment and acceptance boundaries.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,openSync,closeSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const dir=dirname(fileURLToPath(import.meta.url))
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex')
const required=name=>{assert.ok(process.env[name],name+' is required');return resolve(process.env[name])}
const target=required('DSH_TEST_TARBALL'),host=required('DSH_CLI_BIN'),v1=required('DSH_TEST_OLD_TARBALL'),v2=required('DSH_TEST_V02_TARBALL'),v3=required('DSH_TEST_PREVIOUS_TARBALL')
const hash=sha(target)
assert.match(process.env.DSH_TEST_SHA256??'',/^[a-f0-9]{64}$/,'set DSH_TEST_SHA256 to the frozen SHA, independently of the target path')
assert.equal(hash,process.env.DSH_TEST_SHA256)
for(const [pkg,digest] of [[v1,'b791d9fb96eb37f5b905bb1fbfed59338ba9327ec7ec4b518d37ff6b18f46e0b'],[v2,'3c8e9e90c65c85d32e4d4dfed7f1e273d7f1c2f573e2382bca9477ee451fd5a6'],[v3,'846bfc2405f1e2008e221be7dfa84aeab392a1a54c9bad13e458d03a784be01e']])assert.equal(sha(pkg),digest)
const out=process.env.DSH_TEST_OUTPUT_DIR?resolve(process.env.DSH_TEST_OUTPUT_DIR):mkdtempSync(join(tmpdir(),'dsh-ctx-release-'))
mkdirSync(out,{recursive:true});console.log('Release acceptance:',out,hash)
const env={...process.env,DSH_CLI_BIN:host,DSH_TEST_TARBALL:target,DSH_TEST_OLD_TARBALL:v1,DSH_TEST_PREVIOUS_TARBALL:v3}
const run=(key,mjs,extra={})=>new Promise((res,rej)=>{
  const log=join(out,key+'.log'),fd=openSync(log,'w'),child=spawn(process.execPath,[join(dir,mjs+'.mjs')],{env:{...env,...extra},stdio:['ignore',fd,fd]})
  closeSync(fd)
  child.once('error',rej);child.once('close',(code,signal)=>{console.log(key,code??signal,log);if(code!==0)rej(Error(key+' failed; see '+log));else res()})
})
const reg=(key,cases,extra={})=>run(key,'regressions',{CASES:cases,...extra})
const A='ptc,input,dynamicEnvelope,dynamicReserve,lateCap,clippedOrder,overflow,routeRevoke,overflowChain'
const B='crash,backoff,emergency,ptcCrash,initialAdmission,reusedId,reusedPtcId,unicodeAlias,migration'
const C='sourceObservations,retainedLedger,unicodeNativeInput,unicodeInputUpgrade,resumeCap,gateBoundary'
// Keep the timing-sensitive restart test separate: the assertion must be
// inside the actual cooldown even when several worker/bundler jobs are busy.
await reg('cooldown','restartBackoff')
const jobs=[
 ()=>reg('pressure',A),()=>reg('continuity',C),()=>reg('recovery',B),
 ()=>run('long','run',{E2E_CODING_ONLY:''}),()=>run('coding','run',{E2E_CODING_ONLY:'1'}),
 ()=>reg('worker','worker'),()=>reg('parallel-v02','parallelLarge',{DSH_TEST_PREVIOUS_TARBALL:v2}),
]
const parallel=Math.max(1,Math.min(4,parseInt(process.env.DSH_TEST_JOBS,10)||2))
const failures=[]
await Promise.all(Array.from({length:parallel},async()=>{for(let job;(job=jobs.shift());){try{await job()}catch(e){failures.push(e)}}}))
if(failures.length)throw new AggregateError(failures,'A release gate failed')
const get=(key,file)=>{
  const txt=readFileSync(join(out,key+'.log'),'utf8'),lab=/^Disposable lab: (.+)$/m.exec(txt)?.[1]
  assert.ok(lab);const data=JSON.parse(readFileSync(join(lab,file)));assert.equal((data.plugin??data.installed)?.sha256,hash)
  return data
}
const groups=Object.fromEntries(['cooldown','pressure','continuity','recovery','worker','parallel-v02'].map(key=>[key,get(key,'regression-evidence.json')]))
const results=Object.values(groups).flatMap(g=>{assert.equal(g.uninstalled,true);return g.results})
assert.equal(results.length,new Set(results.map(r=>r.case)).size)
assert.equal(results.length,27)
assert.ok(results.every(r=>r.pass&&!r.skipped))
assert.equal(results.find(r=>r.case==='migration').from,'0.1.0')
assert.equal(results.find(r=>r.case==='parallelLarge').migrationFrom,'0.2.0')
assert.equal(results.find(r=>r.case==='unicodeInputUpgrade').from.sha256,sha(v3))
const legacy=get('long','evidence.json'),coding=get('coding','coding-evidence.json')
assert.equal(legacy.defaultAuxiliaryCalls,0);assert.equal(legacy.explicitFallbackSummaryCalls,1);assert.equal(coding.auxiliaryCalls,0)
assert.equal(sha(target),hash,'artifact changed while tests ran')
const report={kind:'Unmodified official DSH CLI + native HTTP-free scripted LlmAdapter; Linux/Node results apply only to this environment',release:groups.cooldown.installed,host:groups.cooldown.host,node:process.version,platform:process.platform,arch:process.arch,regressionCases:results,legacyLongSession:legacy,nativeCoding: coding}
writeFileSync(join(out,'release-host-evidence.json'),JSON.stringify(report,null,2)+'\n');console.log('Verified',hash,'27/27 regression scenarios + long-session and coding suites')
