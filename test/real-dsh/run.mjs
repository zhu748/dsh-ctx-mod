// Integration test against a separately installed, official, UNMODIFIED DSH CLI.
// DSH_CLI_BIN=/abs/path/to/node_modules/@deepseek-ai/dsh/lib/bin.js node test/real-dsh/run.mjs
// DSH_TEST_TARBALL=/absolute/plugin.tgz can test a release payload instead of packing the checkout.
import {verifyInstalledPayload} from './installed-payload.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir,platform,arch } from 'node:os'
import { createHash } from 'node:crypto'
const lab=mkdtempSync(join(tmpdir(),'ctx-mod-session-'))
const repo=fileURLToPath(new URL('../../',import.meta.url))
const bin=realpathSync(process.env.DSH_CLI_BIN??join(repo,'node_modules/@deepseek-ai/dsh/lib/bin.js'))
const home=join(lab,'dsh-home'), profile=join(home,'profiles','headless'), work=join(lab,'work'), trace=join(lab,'trace.jsonl')
for(const dir of [work,profile,join(lab,'home')])mkdirSync(dir,{recursive:true})
const cleanEnv={...process.env,HOME:join(lab,'home'),DSH_HOME:home,DSH_AGENTS_HOME:join(lab,'agents'),
  DSH_CTX_MOD_HOME:join(lab,'state'),DEEPSEEK_API_KEY:'',DSH_TELEMETRY_DISABLED:'1',DSH_PERMISSION_MODE:'workspace-write',E2E_DSH_BIN:bin,E2E_TRACE:trace,
  npm_config_cache:process.env.npm_config_cache??join(lab,'npm-cache')}
for (const [k,v] of Object.entries({XDG_DATA_HOME:'data',XDG_CONFIG_HOME:'config',XDG_CACHE_HOME:'cache',XDG_STATE_HOME:'state',XDG_RUNTIME_DIR:'run',PNPM_HOME:'pnpm'})){cleanEnv[k]=join(lab,'isolated',v);mkdirSync(cleanEnv[k],{recursive:true,mode:0o700})}
for (const k of Object.keys(cleanEnv)) if (/^(DSH_DEFAULT|DSH_USER|DSH_PROFILE|DSH_MODEL|DSH_PROVIDER|DSH_SETTINGS)/.test(k)) delete cleanEnv[k]
const exec=(cmd,args,opts={})=>{
 const result=spawnSync(cmd,args,{cwd:work,env:cleanEnv,encoding:'utf8',maxBuffer:16*1024*1024,timeout:150000,...opts})
 if (result.error||result.status!==0) throw Error([cmd,...args].join(' ')+' FAILED: '+(result.error||result.status)+'\n'+(result.stderr||'').slice(-3200)+'\n'+(result.stdout||'').slice(-1700)+'\nLab: '+lab)
 return result
}
writeFileSync(trace,'')
const original='E2E_ORIGINAL_B42: exit=19; path=fixtures/α.log;  preserve  both  spaces.'
for (const [name,marker] of [['original.log',original],['second.log','Different second-window build output']]) {
  const lines=[marker,...Array.from({length:700},(_,i)=>i+': synthetic compile transcript: parsed fixture and validated its expected format.')]
  writeFileSync(join(work,name),lines.join('\n')+'\n')
}
console.log('Disposable lab:',lab)
const version=exec(process.execPath,[bin,'--version']).stdout.trim()
console.log('Official CLI:',version,process.version,platform(),arch())
const pkg=process.env.DSH_TEST_TARBALL || join(lab,JSON.parse(exec('npm',['pack','--json','--pack-destination',lab],{cwd:repo}).stdout)[0].filename)
const add=exec(process.execPath,[bin,'plugin','--profile','headless','add',resolve(pkg)])
writeFileSync(join(lab,'install.log'),add.stdout+add.stderr)
assert.ok(JSON.parse(readFileSync(join(profile,'package.json'))).dsh.profile.bundles.includes('dsh-ctx-mod'),'CLI must activate the installed bundle')
const plugin={version:JSON.parse(readFileSync(join(profile,'node_modules','dsh-ctx-mod','package.json'))).version,sha256:createHash('sha256').update(readFileSync(pkg)).digest('hex')}
verifyInstalledPayload(pkg,join(profile,'node_modules','dsh-ctx-mod'))
console.log('Installed test package:',plugin.version,plugin.sha256)
const fixture=new URL('fixture.mjs',import.meta.url).href
const patch=model=>writeFileSync(join(profile,'cordis.patch.yml'),`- id: agent-default-model
  config:
    provider: ctx-e2e
    model: ${model}
- id: tool-registry-native
  disabled: false
- id: tool-registry-ptc
  disabled: true
- id: llm-deepseek
  disabled: true
- id: session-title-llm
  disabled: true
- id: session-persistence-jsonl
  config:
    root: ${JSON.stringify(join(home,'sessions'))}
    compression: none
- insert:
    - id: e2e-ctx-mod
      name: ${JSON.stringify(fixture)}
`)
let sid
function run(plan,prompt,model='large') {
  patch(model)
  const out=exec(process.execPath,[bin,'--profile','headless','--json',...(sid?['--session-id',sid]:[]),'--approval-policy','never',prompt],{env:{...cleanEnv,E2E_PLAN:JSON.stringify(plan)}})
  writeFileSync(join(lab,plan.phase+'.stdout.jsonl'),out.stdout)
  writeFileSync(join(lab,plan.phase+'.stderr.txt'),out.stderr)
  const events=out.stdout.trim().split('\n').map(s=>JSON.parse(s)), session=events.find(e=>e.type==='session')
  assert.ok(session);if(sid)assert.equal(session.sessionId,sid);sid=session.sessionId
  const final=events.at(-1);assert.equal(final.type,'final');assert.equal(final.reason.kind,'completed')
  console.log(plan.phase+':',final.text?.slice(0,100))
}
if(process.env.E2E_CODING_ONLY==='1'){
 run({phase:'codeSeed',commands:['/ctx-mod threshold 95%']},'Create the timestamp parser fixture; timestamps must be UTC, and then record the next implementation step.')
 assert.equal(readFileSync(join(work,'parser-fixture.js'),'utf8'),'export const timestampZone = "UTC";\n')
 run({phase:'codeResume',commands:['/compact']},'Continue the recorded implementation from your checkpoint.')
 const expected='export const timestampZone = "UTC";\nexport const logVersion = 2;\n'
 assert.equal(readFileSync(join(work,'parser-fixture.js'),'utf8'),expected)
 const rows=readFileSync(trace,'utf8').trim().split('\n').map(l=>JSON.parse(l))
 assert.ok(rows.some(r=>r.kind==='coding-handoff'&&r.hasExactAnchor))
 assert.equal(rows.filter(r=>r.kind==='stream'&&r.purpose!=='conversation').length,0)
 assert.ok(rows.some(r=>r.type==='compaction/end'&&!r.error))
 exec(process.execPath,[bin,'plugin','--profile','headless','remove','dsh-ctx-mod'])
 const result={sessionId:sid,cli:version,plugin,stage:'actual native write/read -> active ledger with source anchor -> native /compact -> checkpoint -> native read/edit',model:'local scripted',finalFile:expected,exactAnchorInCheckpoint:true,auxiliaryCalls:0}
 writeFileSync(join(lab,'coding-evidence.json'),JSON.stringify(result,null,2)+'\n');console.log(result)
 process.exit(0)
}
run({phase:'seed',commands:['/ctx-mod threshold 95%'],lower:'7.5%'},'Implement parser; confirmed requirement: UTC timestamps are mandatory. Read the diagnostic fixture, record progress, and continue.')
run({phase:'cycle'},'Continue the same task; check the second output, log progress and keep working.')
run({phase:'retrieve',commands:['/ctx-mod json','/ctx-mod logs']},'Recover the original build diagnostic exactly, using archived tool output.', 'small')
run({phase:'switchcase',commands:['/ctx-mod threshold 95%']},'Read the next build output, book the next step, then switch to the smaller model without dropping work.')
run({phase:'manualseed',commands:['/ctx-mod threshold 95%']},'Prepare for a manual checkpoint; gather the build output and log current work.')
run({phase:'manual',commands:['/compact','/ctx-mod logs']},'Continue after the manual checkpoint.')
run({phase:'crashseed',commands:['/ctx-mod threshold 95%']},'Collect final diagnostic evidence and book progress before a forced interruption.')
patch('large')
const crash=spawnSync(process.execPath,[bin,'--profile','headless','--json','--session-id',sid,'--approval-policy','never','This task must not reach the model.'],{cwd:work,env:{...cleanEnv,E2E_PLAN:JSON.stringify({phase:'crash',commands:['/compact']})},encoding:'utf8',timeout:60000})
assert.equal(crash.signal,'SIGKILL','must kill the real DSH child at a compaction/start event: '+crash.stderr)
run({phase:'recover',commands:['/ctx-mod json','/ctx-mod logs']},'Recover the diagnostic exactly after interruption.')
run({phase:'fallbackPrep'},'Read the second diagnostic again without writing a new ledger entry.')
run({phase:'fallback',commands:['/ctx-mod fallback on','/ctx-mod threshold 7.5%']},'Continue with the explicitly authorized scripted fallback.')
run({phase:'fallbackReport',commands:['/ctx-mod json','/ctx-mod fallback off']},'Confirm fallback was recorded, then turn it off.')
const lines=readFileSync(trace,'utf8').trim().split('\n').map(s=>JSON.parse(s))
const control=lines.find(x=>x.phase==='seed'&&x.kind==='command'&&x.line==='/ctx-mod threshold 7.5%')
const previousThreshold=JSON.parse(lines.find(x=>x.line==='/ctx-mod json'&&x.phase==='seed').result.text).thresholdTokens
assert.ok(control?.pressure>=15000 && control.pressure<previousThreshold,'same-process pressure must sit between new and previous thresholds')
assert.equal(lines.filter(x=>x.kind==='stream'&&x.phase!=='fallback'&&x.purpose!=='conversation').length,0,'no auxiliary/summary calls')
const json=JSON.parse(lines.find(x=>x.line==='/ctx-mod json'&&x.phase==='retrieve').result.text)
assert.equal(json.model,'small');assert.equal(json.windowTokens,100000);assert.equal(json.thresholdTokens,7500)
const success=json.logs.filter(x=>x.phase==='success'&&x.trigger==='pressure')
assert.ok(success.length>=2,'expected at least two real automatic compactions')
for(const row of success){
  assert.equal(row.thresholdTokens,15000);assert.ok(row.before>=row.thresholdTokens && row.after<row.before)
  const start=lines.find(x=>x.type==='compaction/start'&&x.id===row.hostCompactionId)
  const end=lines.find(x=>x.type==='compaction/end'&&x.id===row.hostCompactionId)
  assert.equal(start?.pressure,row.before,'before measurement must match independent tokenMeter observation')
  assert.equal(end?.pressure,row.after,'after measurement must match independent tokenMeter observation')
}
// The unbooked tool tail cannot be consumed. A useful-net-savings preflight
// may now decline the remaining eligible span even before the stale-ledger
// check. Both outcomes must preserve the original model context exactly;
// dedicated stale-ledger/backoff regressions still require a ledger failure.
const fail=json.logs.find(x=>x.surfaceChanged===false&&x.before===x.after&&(
  x.phase==='failure'&&x.reason?.includes('账本')||
  x.phase==='no-change'&&x.reason?.includes('预计节省不足')&&x.projectedBefore>=x.thresholdTokens&&x.projectedBefore===x.projectedAfter));
assert.ok(fail,'unbooked work: no replacement, explicit safe refusal');
const auditAfter=JSON.parse(lines.find(x=>x.line==='/ctx-mod json'&&x.phase==='recover').result.text).logs
const manualSuccess=auditAfter.find(x=>x.phase==='success'&&x.trigger==='manual')
assert.ok(manualSuccess&&manualSuccess.after<manualSuccess.before,'real /compact must compact')
const switched=auditAfter.find(x=>x.phase==='success'&&x.trigger==='model-switch')
assert.ok(switched&&switched.model==='small'&&switched.windowTokens===100000&&switched.thresholdTokens===12000&&switched.before>=12000&&switched.before<24000,'same-turn model switch crosses new threshold, not old one')
assert.ok(auditAfter.some(x=>x.phase==='interrupted'||x.phase==='recovered'),'reconcile crash explicitly')
assert.equal(lines.filter(x=>x.kind==='original'&&x.phase==='recover').length,1)
const sessionFile=readdirSync(join(home,'sessions'),{recursive:true}).find(p=>p.endsWith(sid+'/session.v4.jsonl'))
assert.ok(sessionFile)
const events=readFileSync(join(home,'sessions',sessionFile),'utf8').trim().split('\n').map(l=>JSON.parse(l))
const handoff=lines.filter(x=>x.kind==='stream'&&x.checkpoints>0)
assert.ok(handoff.some(x=>x.hasNext&&x.hasRequirement),'next real request must carry requirement and next step in its checkpoint')
const recovered=lines.find(x=>x.kind==='original');assert.equal(recovered.original,original);assert.ok(Number.isInteger(recovered.foundId))
const rawEvent=events.find(x=>x.type==='tool/result'&&x.seq===recovered.foundId)
assert.ok(rawEvent?.data.message.content.some(block=>block.type==='text'&&block.text.includes(original)))
assert.ok(events.filter(e=>e.type==='compaction/summary').some(e=>e.data.shadowedSeqs.includes(recovered.foundId)),'selected seq was genuinely shadowed')
const fb=JSON.parse(lines.find(x=>x.phase==='fallbackReport'&&x.line==='/ctx-mod json').result.text)
const fallbackCalls=lines.filter(x=>x.kind==='stream'&&x.purpose==='compaction'&&x.phase==='fallback').length
assert.equal(fallbackCalls,1);assert.ok(fb.logs.some(x=>x.phase==='success'&&x.fallback==='host-llm'))
assert.ok(events.some(e=>e.type==='compaction/summary'&&e.data.llmStreamCall===true&&e.data.summary.some(b=>b.type==='text'&&b.text.includes('TEST_MODEL_FALLBACK'))))
const result={kind:'real DSH CLI + deterministic in-process model (no external provider)',dsh:version,plugin,node:process.version,platform:platform(),arch:arch(),sessionId:sid,
  oldThresholdTokens:previousThreshold,newThresholdTokens:15000,pressureAtChange:control.pressure,modelAfterSwitch:json.model,switchedThreshold:json.thresholdTokens,
  auto:success.map(({trigger,before,after,thresholdTokens,startSeq,endSeq,shadowedNodes})=>({trigger,before,after,thresholdTokens,startSeq,endSeq,shadowedNodes})),
  modelSwitch:{before:switched.before,after:switched.after,threshold:switched.thresholdTokens,oldThreshold:24000},
  manual:{before:manualSuccess.before,after:manualSuccess.after,source:'native /compact'},
  incompleteLedger:{phase:fail.phase,before:fail.before,after:fail.after,surfaceChanged:fail.surfaceChanged,reason:fail.reason},
  interruption:{phase:auditAfter.find(x=>['recovered','interrupted'].includes(x.phase))?.phase,recoveredOriginal:true},
  originalEventSeq:recovered.foundId,normalConversationCalls:lines.filter(x=>x.kind==='stream'&&x.purpose==='conversation').length,defaultAuxiliaryCalls:0,explicitFallbackSummaryCalls:fallbackCalls}
writeFileSync(join(lab,'evidence.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2))
const remove=exec(process.execPath,[bin,'plugin','--profile','headless','remove','dsh-ctx-mod'])
assert.ok(!JSON.parse(readFileSync(join(profile,'package.json'))).dsh.profile.bundles.includes('dsh-ctx-mod'))
console.log('Uninstall OK; local logs/evidence retained in '+lab)
