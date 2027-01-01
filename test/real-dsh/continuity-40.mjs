// DSH_CLI_BIN=/path/to/official/bin.js [DSH_TEST_TARBALL=/path/to/plugin.tgz] node test/real-dsh/continuity-40.mjs
// For a negative-control run against the previous 80% release, set DSH_TEST_SEED_THRESHOLD=40%
// to isolate decision bugs from the changed default; leave unset for candidate validation.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,realpathSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID,createHash} from 'node:crypto'
import {verifyInstalledPayload} from './installed-payload.mjs'
const repo=fileURLToPath(new URL('../../',import.meta.url))
const lab=mkdtempSync(join(tmpdir(),'ctx40-long-')),work=join(lab,'work'),dsh=join(lab,'dsh'),profile=join(dsh,'profiles','headless'),trace=join(lab,'trace.jsonl')
const bin=realpathSync(process.env.DSH_CLI_BIN??join(repo,'node_modules/@deepseek-ai/dsh/lib/bin.js'))
const env={...process.env,HOME:join(lab,'home'),DSH_HOME:dsh,DSH_AGENTS_HOME:join(lab,'agents'),DSH_CTX_MOD_HOME:join(lab,'store'),DEEPSEEK_API_KEY:'',DSH_TELEMETRY_DISABLED:'1',DSH_PERMISSION_MODE:'workspace-write',E2E_DSH_BIN:bin,E2E_TRACE:trace,npm_config_cache:process.env.npm_config_cache??join(lab,'npm-cache')}
for(const key of Object.keys(env))if(/^(DSH_DEFAULT|DSH_USER|DSH_PROFILE|DSH_MODEL|DSH_PROVIDER|DSH_SETTINGS)/.test(key))delete env[key]
for(const key of ['XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','XDG_RUNTIME_DIR','PNPM_HOME'])env[key]=join(lab,key)
for(const p of [work,profile,env.HOME,...Object.keys(env).filter(k=>/^(XDG_|PNPM_HOME$)/.test(k)).map(k=>env[k])])mkdirSync(p,{recursive:true,mode:0o700})
function exec(file,args,options={}){
  const r=spawnSync(file,args,{cwd:work,env,timeout:150000,encoding:'utf8',maxBuffer:24*1024*1024,...options})
  if(r.status!==0||r.error)throw Error(file+' '+args.join(' ')+' failed: '+(r.error??r.signal??r.status)+'\n'+String(r.stderr).slice(-3000)+'\n'+String(r.stdout).slice(-1200))
  return r.stdout
}
const cli=(args,opts)=>exec(process.execPath,[bin,...args],opts)
const decode=s=>s.trim().split('\n').filter(Boolean).map(l=>JSON.parse(l))
console.log('Disposable evidence:',lab)
const hostVersion=cli(['--version']).trim(),tarball=resolve(process.env.DSH_TEST_TARBALL??join(lab,JSON.parse(exec('npm',['pack','--json','--pack-destination',lab],{cwd:repo}))[0].filename))
cli(['plugin','--profile','headless','add',tarball])
verifyInstalledPayload(tarball,join(profile,'node_modules','dsh-ctx-mod'))
writeFileSync(join(profile,'cordis.patch.yml'),`- id: agent-default-model
  config:
    provider: ctx-40
    model: build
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
    root: ${JSON.stringify(join(dsh,'sessions'))}
    compression: none
- insert:
    - id: continuity-40
      name: ${JSON.stringify(new URL('continuity-40-fixture.mjs',import.meta.url).href)}
`)
const receipt=randomUUID(),file='result-'+randomUUID().slice(0,8)+'.txt'
const filler=Array.from({length:780},(_,i)=>'Build verification run '+i+': checked the local parser fixture for determinism and consistent timestamps.').join('\n')
writeFileSync(join(work,'build.log'),filler+'\n')
writeFileSync(join(work,'archive.log'),'BUILD_RECEIPT='+receipt+'\n'+filler+'\n')
let sid
const inputs=new Map()
function run(phase,prompt,plan={}){
  const out=cli(['--profile','headless','--json',...(sid?['--session-id',sid]:[]),'--approval-policy','never',prompt],{env:{...env,E2E_PLAN:JSON.stringify({phase,...plan})}})
  writeFileSync(join(lab,phase+'.jsonl'),out)
  const events=decode(out),id=events.find(e=>e.type==='session').sessionId
  if(sid)assert.equal(id,sid);sid=id
  assert.equal(events.at(-1)?.reason?.kind,'completed',phase+' did not complete: '+JSON.stringify(events.at(-1)))
  inputs.set(phase,prompt)
}
run('seed','Do not modify the archived fixture. Always write a detailed run report. Inspect the archived receipt and verify the build report in stages.',{threshold:process.env.DSH_TEST_SEED_THRESHOLD})
unlinkSync(join(work,'archive.log')) // the archived occurrence is now the only source of the receipt
run('answer','Yes.')
run('correct','I withdraw the requirement “Always write a detailed run report.”')
for(let n=1;n<=6;n++)run('build'+n,'Verify build stage '+n+' and record the next step.'+(n===2?' Keep the generated report locally, right?':''))
run('resume','Save the receipt to '+file+'. Retrieve it from the original archived tool result, not by rerunning the read.')
const rows=decode(readFileSync(trace,'utf8')),sessionFile=readdirSync(join(dsh,'sessions'),{recursive:true}).map(String).find(p=>p.endsWith(sid+'/session.v4.jsonl'))
assert.ok(sessionFile)
const events=decode(readFileSync(join(dsh,'sessions',sessionFile),'utf8'))
const streams=rows.filter(r=>r.kind==='stream'),summaries=events.filter(e=>e.type==='compaction/summary')
const active=rows.find(r=>r.phase==='resume'&&r.kind==='decisions').body.split('\n').filter(l=>/^D\d+-/.test(l))
const answer=rows.find(r=>r.phase==='answer'&&r.kind==='decisions').body
const lastStage=streams.find(r=>r.phase==='resume'&&r.call===1)
const sourceId=rows.find(r=>r.kind==='restored').sourceId
// The status route has a bounded recent-log page; de-duplicate each turn's
// observation against native, immutable compaction IDs, not just the last page.
const success=[...new Map(rows.filter(r=>r.kind==='status').flatMap(r=>r.logs).filter(l=>l.phase==='success'&&l.trigger==='pressure').map(l=>[l.hostCompactionId,l])).values()]
const checkpointRules=lastStage.checkpoints.join('\n').match(/关键用户约束（以较新更正为准）：\n([\s\S]*?)(?:\n\n|$)/)?.[1]??''
const report={hostVersion,pluginSHA256:createHash('sha256').update(readFileSync(tarball)).digest('hex'),threshold:rows.find(r=>r.kind==='status').threshold,sessions:1,turns:inputs.size,providerCalls:streams.length,auxiliaryCalls:streams.filter(r=>r.purpose!=='conversation').length,
  automaticCheckpoints:success.length,sourceId,sourceActuallyShadowed:summaries.some(e=>e.data.shadowedSeqs.includes(sourceId)),latestStepInResumedHandoff:lastStage.checkpoints.some(s=>s.includes('STEP_build6_NEXT')),fileRecovered:readFileSync(join(work,file),'utf8')===receipt+'\n',
  retainedProhibition:active.some(l=>l.includes('] Do not modify the archived fixture.')),
  checkpointRulesCarryProhibition:checkpointRules.includes('Do not modify the archived fixture.'),
  checkpointRulesRejectQuestion:!checkpointRules.includes('Keep the generated report locally, right?'),
  queriedRule:rows.find(r=>r.phase==='answer'&&r.kind==='filtered').body.includes('] Always write a detailed run report.'),
  revokedAbsent:!active.some(l=>l.includes('] Always write a detailed run report.')),
  tentativeAskAbsent:!active.some(l=>l.includes('] Keep the generated report locally, right?')),
  withdrawnQuestionNotApproved:!/^D\d+-[^\n]+\] Yes\./m.test(answer)}
writeFileSync(join(lab,'evidence.json'),JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify(report,null,2))
cli(['plugin','--profile','headless','remove','dsh-ctx-mod'])
assert.equal(report.threshold,.4,'fresh no-setting host must use 40 percent')
assert.equal(report.auxiliaryCalls,0);assert.equal(report.providerCalls,rows.filter(r=>r.kind==='call').length+inputs.size,'one model request per scripted tool plus final reply in each turn; no implicit retries')
assert.ok(report.automaticCheckpoints>=3,'several independent automatic checkpoints needed')
assert.deepEqual(new Set(success.map(l=>l.hostCompactionId)),new Set(summaries.map(e=>e.data.compactionId)),'every successful compaction attested in both the plugin audit and the native session');
assert.ok(success.every(l=>l.thresholdTokens===19200&&l.after<l.before&&l.durability==='confirmed'&&l.strategy==='template'))
assert.ok(summaries.every(e=>e.data.llmStreamCall!==true))
assert.ok(rows.find(r=>r.kind==='source')?.observed)
assert.ok(report.sourceActuallyShadowed&&report.fileRecovered)
assert.ok(rows.filter(r=>r.kind==='ledger').every(r=>/已记账 #L/.test(r.body)))
assert.ok(rows.filter(r=>r.kind==='buildRead').every(r=>r.ok))
for(const [phase,input] of inputs){
  const first=streams.find(r=>r.phase===phase&&r.call===1);assert.deepEqual(first.realUsers.filter(s=>s===input),[input],'new human request must be admitted exactly once: '+phase)
}
for(const key of ['latestStepInResumedHandoff','retainedProhibition','checkpointRulesCarryProhibition','checkpointRulesRejectQuestion','queriedRule','revokedAbsent','tentativeAskAbsent','withdrawnQuestionNotApproved'])assert.ok(report[key],key)
