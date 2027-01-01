// Frozen v0.1.0 audit regressions. Real official DSH, scripted LlmAdapter.
// Run all cases against a specific release: DSH_CLI_BIN=... DSH_TEST_TARBALL=... node test/real-dsh/regressions.mjs
// Optional DSH_TEST_OLD_TARBALL enables the in-place upgrade scenario; CASES=ptc,overflow restricts the matrix.
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,readdirSync,copyFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir,platform,arch} from 'node:os'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
const repo=fileURLToPath(new URL('../../',import.meta.url)), lab=mkdtempSync(join(tmpdir(),'ctx-mod-regressions-'))
const bin=realpathSync(process.env.DSH_CLI_BIN??join(repo,'node_modules/@deepseek-ai/dsh/lib/bin.js'))
const home=join(lab,'dsh-home'),profile=join(home,'profiles','headless'),work=join(lab,'work'),trace=join(lab,'trace.jsonl')
for(const p of [home,profile,work,join(lab,'home')])mkdirSync(p,{recursive:true})
const env={...process.env,HOME:join(lab,'home'),DSH_HOME:home,DSH_AGENTS_HOME:join(lab,'agents'),
  DSH_CTX_MOD_HOME:join(lab,'state'),DEEPSEEK_API_KEY:'',DSH_TELEMETRY_DISABLED:'1',DSH_PERMISSION_MODE:'workspace-write',E2E_DSH_BIN:bin,E2E_TRACE:trace,
  npm_config_cache:process.env.npm_config_cache??join(lab,'npm-cache')}
for(const [key,part] of Object.entries({XDG_DATA_HOME:'data',XDG_CONFIG_HOME:'config',XDG_CACHE_HOME:'cache',XDG_STATE_HOME:'state',XDG_RUNTIME_DIR:'run',PNPM_HOME:'pnpm'})){
  env[key]=join(lab,'isolated',part);mkdirSync(env[key],{recursive:true,mode:0o700})
}
for(const k of Object.keys(env))if(/^(DSH_DEFAULT|DSH_USER|DSH_PROFILE|DSH_MODEL|DSH_PROVIDER|DSH_SETTINGS)/.test(k))delete env[k]
const spawn=(command,args,opts={})=>spawnSync(command,args,{cwd:work,env,encoding:'utf8',maxBuffer:20*1024*1024,timeout:180000,...opts})
const exec=(command,args,opts={})=>{
  const r=spawn(command,args,opts)
  if(r.status!==0||r.error)throw Error(command+' failed: '+(r.error||r.signal||r.status)+'\n'+r.stderr?.slice(-3000)+'\n'+r.stdout?.slice(-1000))
  return r
}
const cli=args=>exec(process.execPath,[bin,...args])
const jsonLines=txt=>txt.trim().split('\n').filter(Boolean).map(l=>JSON.parse(l))
const rows=()=>jsonLines(readFileSync(trace,'utf8'))
writeFileSync(trace,'')
for(const filename of ['original.log','second.log']){
  const content=Array.from({length:700},(_,i)=>i+': synthetic compiler transcript: parsed fixture and validated expected format.')
  if(filename==='original.log')content[320]='CENTER_ONLY_α_EXIT_19: preserve  both  spaces'
  writeFileSync(join(work,filename),content.join('\n')+'\n')
}
const version=cli(['--version']).stdout.trim()
const tgz=resolve(process.env.DSH_TEST_TARBALL??join(lab,JSON.parse(exec('npm',['pack','--json','--pack-destination',lab],{cwd:repo}).stdout)[0].filename))
const sha256=p=>createHash('sha256').update(readFileSync(p)).digest('hex')
const fixture=new URL('regression-fixture.mjs',import.meta.url).href
// The official worker must be visible INSIDE DSH's sandbox execution world.
// Copy the exact published bootstrap, unchanged, into this disposable workspace;
// the default bootstrap's /tmp path can otherwise be hidden by the test sandbox.
const worker=join(work,'official-ptc-worker.mjs')
const workerOriginal=createRequire(bin).resolve('@deepseek-ai/dsh-ptc-runtime-node/process')
copyFileSync(workerOriginal,worker)
assert.equal(sha256(worker),sha256(workerOriginal))
const manifest=()=>JSON.parse(readFileSync(join(profile,'package.json')))
function install(pkg,label){
  const r=cli(['plugin','--profile','headless','add',pkg]);writeFileSync(join(lab,'install-'+label+'.log'),r.stdout+r.stderr)
  assert.ok(manifest().dsh.profile.bundles.includes('dsh-ctx-mod'))
  const m=JSON.parse(readFileSync(join(profile,'node_modules','dsh-ctx-mod','package.json')))
  return {version:m.version,sha256:sha256(pkg)}
}
const patch=(model,ptc)=>writeFileSync(join(profile,'cordis.patch.yml'),`- id: agent-default-model
  config:
    provider: ctx-regression
    model: ${model}
- id: tool-registry-native
  disabled: ${ptc}
- id: tool-registry-ptc
  disabled: ${!ptc}
- id: ptc-runtime
  config:
    launch:
      kind: node-script
      executable: ${JSON.stringify(process.execPath)}
      bootstrapPath: ${JSON.stringify(worker)}
- id: llm-deepseek
  disabled: true
- id: session-title-llm
  disabled: true
- id: session-persistence-jsonl
  config:
    root: ${JSON.stringify(join(home,'sessions'))}
    compression: none
- insert:
    - id: regression-fixture
      name: ${JSON.stringify(fixture)}
`)
let sid,runCount=0
function run(phase,prompt,{model='large',ptc=false,commands=[],allowCommandFailure=[],extra={},expectedKill=false,allowTurnFailure=false}={}){
  patch(model,ptc);const before=rows().length
  const r=spawn(process.execPath,[bin,'--profile','headless','--json',...(sid?['--session-id',sid]:[]),'--approval-policy','never',prompt],{env:{...env,E2E_PLAN:JSON.stringify({phase,commands,allowCommandFailure,...extra})}})
  const f=join(lab,String(++runCount).padStart(2,'0')+'-'+phase)
  writeFileSync(f+'.stdout.jsonl',r.stdout||'');writeFileSync(f+'.stderr.txt',r.stderr||'')
  const events=(r.stdout||'').split('\n').filter(Boolean).flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}})
  const observed=events.find(e=>e.type==='session')?.sessionId
  if(sid&&observed)assert.equal(observed,sid,'same durable DSH session')
  sid=observed??sid
  const result={events,rows:rows().slice(before),exit:r.status,signal:r.signal,reason:events.findLast(e=>e.type==='final')?.reason}
  if(expectedKill)assert.equal(r.signal,'SIGKILL','fault injection must kill ONLY disposable DSH child')
  else if(!allowTurnFailure){
    assert.equal(r.status,0,phase+' failed: '+r.stderr?.slice(-2500))
    assert.equal(result.reason?.kind,'completed',phase+' did not complete')
  }
  return result
}
const durable=()=>{
  const p=readdirSync(join(home,'sessions'),{recursive:true}).find(s=>s.endsWith(sid+'/session.v4.jsonl'))
  assert.ok(p,'durable host JSONL file exists')
  return jsonLines(readFileSync(join(home,'sessions',p),'utf8'))
}
const command=(r,line)=>r.rows.find(x=>x.kind==='command'&&x.line===line)?.result
const status=r=>JSON.parse(command(r,'/ctx-mod json').text)
const final=r=>r.events.findLast(e=>e.type==='final')?.text||''
const sample=(r,kind)=>r.rows.find(x=>x.kind===kind)?.text||''
const traceKind=(r,kind)=>r.rows.filter(x=>x.kind===kind)
const successful=e=>e.type==='compaction/end'&&!e.data.error
console.log('Disposable lab:',lab)
console.log('Official DSH:',version,process.version,platform(),arch())
console.log('Test tarball:',tgz,sha256(tgz))
const cases=new Set((process.env.CASES??'ptc,input,overflow,crash,backoff,emergency,migration').split(','))
const results=[]
async function test(name,fn){
  if(!cases.has(name))return
  sid=undefined
  try{
    const detail=await fn()
    results.push({case:name,pass:true,...detail});console.log('PASS',name,JSON.stringify(detail))
  }catch(error){
    const detail=String(error?.message||error)
    results.push({case:name,pass:false,error:detail});console.error('FAIL',name,detail)
  }
}
const old=process.env.DSH_TEST_OLD_TARBALL?resolve(process.env.DSH_TEST_OLD_TARBALL):null
const installed=install(tgz,'target')

await test('ptc',()=>{
  const seed=run('ptcSeed','Create the timestamp parser and preserve exact evidence.',{ptc:true,commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']})
  assert.equal(readFileSync(join(work,'ptc-fixture.js'),'utf8'),"export const omittedLatestWrite = 'AFTER_LEDGER_PTC_B';\n")
  const read=seed.rows.find(x=>x.type==='tool/ptc-dispatch'&&x.name==='read'&&x.args?.file_path==='ptc-fixture.js')
  const mutation=seed.rows.findLast(x=>x.type==='tool/ptc-dispatch'&&x.name==='write'&&!x.error)
  const error=seed.rows.find(x=>x.type==='tool/ptc-dispatch'&&x.name==='read'&&x.error&&x.args?.file_path==='missing-ptc-file.txt')
  const book=seed.rows.findLast(x=>x.type==='tool/ptc-dispatch'&&x.name==='ctx_ledger_append'&&!x.error)
  assert.ok(read&&mutation&&error&&book&&mutation.seq>book.seq)
  const guard=run('ptcRebook','Find the failed read, verify the post-ledger write and book it.',{ptc:true,commands:['/compact','/ctx-mod json'],allowCommandFailure:['/compact'],extra:{errorSeq:error.seq}})
  const report=run('ptcResume','Resume the real coding work after checkpoint.',{ptc:true,commands:['/compact','/ctx-mod json'],allowCommandFailure:['/compact'],extra:{readSeq:read.seq}})
  const problems=[]
  if(!sample(seed,'ptc-search').includes('#'+read.seq))problems.push('nested read search lost #'+read.seq)
  if(!sample(seed,'ptc-read').includes('ORIGINAL_PTC_A'))problems.push('nested raw read unavailable')
  if(!sample(seed,'ptc-anchor').includes('#L'))problems.push('nested verified read cannot support ledger anchor')
  if(command(guard,'/compact')?.kind!=='error'||guard.rows.some(x=>x.type==='compaction/end'&&!x.error)||!status(guard).logs.some(x=>x.phase==='failure'&&/未记账写操作\s*1/.test(x.reason||'')))problems.push('strict /compact accepted a nested post-ledger write')
  if(!sample(guard,'ptc-error-search').includes('#'+error.seq)||!sample(guard,'ptc-error-raw').includes('missing-ptc-file.txt')||!sample(guard,'ptc-error-raw').includes('not found'))problems.push('nested error evidence missing')
  if(!sample(guard,'ptc-rebook').includes('#L'))problems.push('verified latest nested write cannot be rebooked with source anchor')
  if(command(report,'/compact')?.kind!=='success')problems.push('fresh ledger did not permit native manual checkpoint')
  if(!report.rows.some(x=>x.kind==='request'&&x.checkpoint?.includes("export const omittedLatestWrite = 'AFTER_LEDGER_PTC_B';")&&x.checkpoint?.includes('ptc-fixture.js')))problems.push('resume checkpoint omits latest verified file/anchor')
  if(!sample(report,'ptc-restored-raw').includes('ORIGINAL_PTC_A'))problems.push('original nested read not recoverable across restart/compaction')
  assert.deepEqual(problems,[])
  const auditNative=[...seed.rows,...guard.rows,...report.rows].filter(x=>x.kind==='request'&&x.purpose!=='conversation');assert.equal(auditNative.length,0)
  return {readSeq:read.seq,writeSeq:mutation.seq,errorSeq:error.seq,auxiliaryCalls:[...seed.rows,...guard.rows,...report.rows].filter(x=>x.kind==='request'&&x.purpose!=='conversation').length}
})

await test('input',()=>{
  run('bookSeed','UTC timestamps are mandatory; read the build log and continue.',{model:'medium',commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']})
  const large=run('largePrompt','Analyze the supplied sample carefully: '+'The next application record is valid. '.repeat(2400)+'ADMISSION_END_MARKER',{model:'medium',commands:['/ctx-mod json'],allowTurnFailure:true})
  const pressure=status(large),requests=traceKind(large,'request')
  assert.ok(pressure.usedTokens<pressure.thresholdTokens,'existing history starts below threshold')
  assert.equal(large.exit,0,'recoverable new input must not fail')
  assert.equal(final(large),'LARGE_INPUT_DONE')
  assert.ok(large.rows.some(x=>x.kind==='large-input-preserved'&&x.hasMarker))
  assert.equal(traceKind(large,'provider-overflow').length,0,'forecast should avoid oversize provider request entirely')
  const report=run('report','Report status.',{model:'medium',commands:['/ctx-mod json']})
  const success=status(report).logs.find(x=>x.phase==='success'&&x.trigger==='pressure')
  assert.ok(success&&success.before<success.thresholdTokens&&success.projectedBefore>=success.thresholdTokens&&success.projectedAfter<success.projectedBefore,'actual audit must distinguish existing surface from estimated admission')
  assert.ok(requests[0].checkpoint.includes('UTC timestamps are mandatory'))
  return {existing:pressure.usedTokens,threshold:pressure.thresholdTokens,projectedBefore:success.projectedBefore,projectedAfter:success.projectedAfter,sent:requests[0].pressure}
})

await test('overflow',()=>{
  const flow=run('overflow','Read the two diagnostic files, then recover the first hidden marker exactly.',{model:'wide-but-rejects',commands:['/ctx-mod threshold 95%','/ctx-mod fallback off'],allowTurnFailure:true})
  assert.equal(flow.exit,0,'recoverable native tool overflow must not end the turn')
  assert.equal(final(flow),'OVERFLOW_RECOVERED')
  assert.ok(traceKind(flow,'provider-overflow').length>=2,'both provider-confirmed overflows must be recovered even when estimates fall below advertised capacity')
  assert.ok(flow.rows.filter(x=>x.type==='compaction/prune').length>=2,'both large tool results need bounded pruning within the same turn')
  assert.ok(sample(flow,'pruned-original-read').includes('CENTER_ONLY_α_EXIT_19: preserve  both  spaces'),'pruned middle must be recoverable exactly')
  const original=flow.rows.find(x=>x.kind==='pruned-original-id');assert.ok(original&&original.id===original.pruneSeq&&flow.rows.some(x=>x.type==='compaction/prune'&&x.shadowed?.includes(original.id)),'history points to actual shadowed original, not a summary or derived replacement')
  assert.equal(flow.rows.filter(x=>x.kind==='request'&&x.purpose!=='conversation').length,0)
  const report=run('report','Report prior context recovery.',{model:'wide-but-rejects',commands:['/ctx-mod json']})
  const log=status(report).logs.filter(x=>x.strategy==='tool-result-prune'&&x.trigger==='context-overflow'&&x.phase==='success')
  assert.ok(log.length>=2&&log.every(x=>x.surfaceChanged&&x.after<x.before))
  return {prunes:flow.rows.filter(x=>x.type==='compaction/prune').length,providerOverflows:traceKind(flow,'provider-overflow').length,audit:log.map(x=>({before:x.before,after:x.after}))}
})

await test('crash',()=>{
  run('bookSeed','Read and book work before a fault injection.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  run('postAuditKill','Next task must stop exactly after the automatic transaction.',{commands:['/ctx-mod threshold 7.5%'],expectedKill:true})
  const persisted=durable(),persistedIds=new Set(persisted.filter(successful).map(x=>x.data.compactionId))
  const report=run('report','Recover after interruption without re-running old work.',{commands:['/ctx-mod json','/ctx-mod threshold 95%']})
  const logs=status(report).logs
  const orphaned=logs.filter(x=>x.phase==='success'&&x.hostCompactionId&&!persistedIds.has(x.hostCompactionId))
  assert.deepEqual(orphaned.map(x=>({attempt:x.attempt,startSeq:x.startSeq,before:x.before,after:x.after})),[],'the plugin must not report a successful checkpoint absent from the durable host log')
  assert.ok(persistedIds.size||logs.some(x=>['interrupted','recovered','failure'].includes(x.phase)),'explicit recovery outcome required')
  return {durableCheckpointCount:persistedIds.size,successes:logs.filter(x=>x.phase==='success').length,resumedPressure:status(report).usedTokens}
})

await test('backoff',()=>{
  run('noBookSeed','Read and retain the log without making a ledger yet.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  const repeat=run('repeat','Continue through five small tool steps while the optional summary route refuses requests.',{commands:['/ctx-mod fallback on','/ctx-mod threshold 7.5%']})
  assert.equal(final(repeat),'REPEATED_READS_DONE')
  const calls=repeat.rows.filter(x=>x.kind==='request'&&x.purpose==='compaction').length
  assert.ok(calls>=1&&calls<=2,'persistent identical summary failure must be bounded, got '+calls+' auxiliary requests')
  run('report','Turn fallback back off after the test.',{commands:['/ctx-mod fallback off','/ctx-mod json']})
  sid=undefined
  run('noBookSeed','Read and retain another log without a ledger.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  const revoked=run('fallbackRevoke','Continue while the optional summary authorization is withdrawn.',{commands:['/ctx-mod fallback on','/ctx-mod threshold 7.5%']})
  const revCalls=revoked.rows.filter(x=>x.kind==='request'&&x.purpose==='compaction').length
  assert.equal(revCalls,1,'the user withdrawal occurs during one actual optional request')
  assert.equal(command(revoked,'/ctx-mod fallback off')?.kind,'success')
  assert.ok(!revoked.rows.some(x=>x.type==='compaction/summary'||x.type==='compaction/end'&&!x.error),'a returned summary must not create a checkpoint after authorization is withdrawn')
  const report=run('report','Verify the withdrawn authorization and the retained context.',{commands:['/ctx-mod json','/ctx-mod threshold 95%']})
  const denied=status(report)
  assert.equal(denied.summaryFallback,false)
  assert.ok(denied.logs.some(x=>x.phase==='failure'&&x.fallback==='host-llm'&&!x.surfaceChanged),'the refused summary must leave a failure audit without changing the surface')
  return {ordinary:repeat.rows.filter(x=>x.kind==='request'&&x.purpose==='conversation').length,auxiliary:calls,withdrawnFallbackRequests:revCalls,withdrawnFallbackCommitted:false}
})

await test('emergency',()=>{
  const seed=run('emergencySeed','UTC timestamps are mandatory; inspect the diagnostic but leave the ledger empty.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  assert.ok(sample(seed,'model-emergency-probe').length,'the model-only invalid action must settle')
  assert.ok(durable().some(e=>e.type==='tool/result'&&e.data?.message?.isError),'the invalid model emergency action must be denied as a tool error')
  const read=durable().find(e=>e.type==='tool/result'&&e.data?.message?.content?.some(b=>b.type==='text'&&b.text.includes('synthetic compiler transcript')))
  assert.ok(read)
  assert.ok(!seed.rows.some(e=>e.type==='compaction/end'&&!e.error),'model cannot enter the human emergency route')
  const guarded=run('report','Wait for the next explicit human action.',{
    commands:['/compact','/ctx-mod emergency'],allowCommandFailure:['/compact','/ctx-mod emergency']})
  assert.equal(command(guarded,'/compact')?.kind,'error','normal stale manual compaction stays strict')
  assert.equal(command(guarded,'/ctx-mod emergency')?.kind,'error','unconfirmed emergency cannot compact')
  // A failed native maintenance releases the queued headless prompt. Resume
  // without a new overlapping maintenance; a real human would likewise wait
  // until idle before confirming another command.
  const explicit=run('emergencyResume','Recover work using only the original archived evidence.',{
    commands:['/ctx-mod emergency confirm','/ctx-mod json'],
    allowCommandFailure:['/ctx-mod emergency confirm'],extra:{readSeq:read.seq}})
  assert.equal(command(explicit,'/ctx-mod emergency confirm')?.kind,'success','human explicitly confirmed local recovery')
  const log=status(explicit).logs.find(x=>x.phase==='success'&&x.strategy==='emergency-index')
  assert.ok(log&&log.after<log.before&&log.surfaceChanged)
  assert.ok(explicit.rows.some(x=>x.kind==='request'&&x.checkpoint?.includes('UTC timestamps are mandatory')))
  assert.ok(sample(explicit,'emergency-original').includes('synthetic compiler transcript'))
  assert.equal(explicit.rows.filter(x=>x.kind==='request'&&x.purpose!=='conversation').length,0)
  return {originalSeq:read.seq,before:log.before,after:log.after}
})

await test('worker',()=>{
  const seed=run('workerSeed','UTC timestamps are mandatory; collect many small observations and book diagnostic work.',{ptc:true,commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  const events=durable().filter(e=>Number.isSafeInteger(e.seq))
  const nested=events.filter(e=>e.type==='tool/ptc-dispatch'&&e.data.name==='fixture_echo'&&!e.data.isError)
  assert.ok(events.length>8192&&nested.length===4200,'actual host must generate enough settled events for worker threshold')
  assert.ok(sample(seed,'worker-book').includes('#L'))
  const original=nested.find(e=>e.data.arguments.value==='WORKER_ORIGINAL_α: preserve  both  spaces')
  assert.ok(original)
  const resumed=run('workerResume','Continue from the large-session checkpoint and recover the original observation.',{ptc:true,commands:['/compact','/ctx-mod json'],extra:{readSeq:original.seq}})
  const attestation=resumed.rows.find(x=>x.kind==='worker-checkpoint')
  assert.ok(attestation?.workerThreads>=1,'must observe actual plugin worker_threads creation from performance/dispatch.js during compaction')
  assert.ok(attestation.req&&attestation.next)
  assert.ok(resumed.rows.some(x=>x.type==='compaction/end'&&!x.error))
  assert.ok(sample(resumed,'worker-original').includes('WORKER_ORIGINAL_α: preserve  both  spaces'))
  assert.equal(resumed.rows.filter(x=>x.kind==='request'&&x.purpose!=='conversation').length,0)
  return {hostEvents:events.length,settledPtcCalls:nested.length,workerThreads:attestation.workerThreads,originalSeq:original.seq}
})

await test('migration',()=>{
  if(!old)return {skipped:true,reason:'DSH_TEST_OLD_TARBALL not provided'}
  // Older binaries must never open a schema newer than they support.
  // Make a fresh v1 sidecar isolated from the preceding current-version cases,
  // then upgrade that SAME sidecar/session in place.
  env.DSH_CTX_MOD_HOME=join(lab,'migration-state')
  const previous=install(old,'old')
  run('bookSeed','UTC timestamps are mandatory; verify old native coding work.',{commands:['/ctx-mod fallback off','/ctx-mod threshold 91%']})
  const nativeBook=run('report','Preserve native history in the old release.',{commands:['/compact','/ctx-mod json']})
  const oldNativeSid=sid,oldNativeLog=status(nativeBook).logs.find(x=>x.phase==='success'&&x.trigger==='manual')
  const nativeRead=durable().find(e=>e.type==='tool/result'&&e.data?.message?.content?.some(b=>b.type==='text'&&b.text.includes('synthetic compiler transcript')))
  assert.ok(oldNativeLog&&nativeRead)
  sid=undefined
  const seed=run('migrationSeed','Create an older v1 session with a real nested PTC history and ledger.',{ptc:true,commands:['/ctx-mod fallback on','/ctx-mod threshold 91%']})
  // The v1 global opt-in must not silently authorize every v2 Session to use
  // paid summaries. Ratio/history survive; v2 per-session fallback defaults off.
  const read=seed.rows.find(x=>x.type==='tool/ptc-dispatch'&&x.name==='read'&&x.args?.file_path==='ptc-fixture.js')
  assert.ok(read)
  const olderEvents=durable().filter(e=>e.type==='tool/ptc-dispatch'||e.type==='user/message').map(e=>({seq:e.seq,type:e.type,data:e.data}))
  install(tgz,'upgraded')
  const report=run('migrationReport','Resume the older session and look up original nested history.',{ptc:true,commands:['/ctx-mod json'],extra:{readSeq:read.seq}})
  const saved=status(report)
  assert.equal(saved.thresholdRatio,0.91)
  assert.equal(saved.summaryFallback,false)
  assert.ok(sample(report,'ptc-restored-raw').includes('ORIGINAL_PTC_A'),'v1 database migration must backfill historical nested results from the authoritative DSH log')
  assert.ok(sample(report,'ptc-restored-ledger').includes('Created the timestamp parser.'),'old confirmed ledger entry must survive')
  const events=durable()
  for(const e of olderEvents){assert.ok(events.some(x=>x.seq===e.seq&&x.type===e.type&&JSON.stringify(x.data)===JSON.stringify(e.data)),'host history was changed at #'+e.seq)}
  sid=oldNativeSid
  const native=run('migrationNativeReport','Resume previous native coding work and historical diagnostic.',{commands:['/ctx-mod json'],extra:{readSeq:nativeRead.seq}})
  const nativeStatus=status(native)
  assert.equal(nativeStatus.summaryFallback,false,'legacy global opt-in is not carried into unrelated v2 sessions')
  assert.ok(nativeStatus.logs.some(x=>['success','recovered'].includes(x.phase)&&x.hostCompactionId===oldNativeLog.hostCompactionId),'v1 successful durable audit does not disappear during migration')
  assert.ok(sample(native,'native-restored-raw').includes('synthetic compiler transcript'))
  assert.ok(sample(native,'native-restored-ledger').includes('UTC timestamps are mandatory'))
  return {from:previous.version,to:installed.version,originalSeq:read.seq,nativeSeq:nativeRead.seq,nativeAuditPreserved:true,threshold:saved.thresholdRatio,legacyGlobalFallbackNotInherited:!saved.summaryFallback&&!nativeStatus.summaryFallback}
})
const removal=cli(['plugin','--profile','headless','remove','dsh-ctx-mod'])
writeFileSync(join(lab,'uninstall.log'),removal.stdout+removal.stderr)
assert.ok(!manifest().dsh.profile.bundles.includes('dsh-ctx-mod'))
const evidence={kind:'real official DSH + local scripted model',host:version,node:process.version,platform:platform(),arch:arch(),installed,uninstalled:true,results}
writeFileSync(join(lab,'regression-evidence.json'),JSON.stringify(evidence,null,2)+'\n')
console.log(JSON.stringify(evidence,null,2))
console.log('Evidence retained in',lab)
if(results.some(r=>!r.pass))process.exitCode=1
