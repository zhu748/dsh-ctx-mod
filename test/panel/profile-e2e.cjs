/* Disposable DSH profile and custom preset acceptance; no Web/real model key.
 * DSH_CLI_BIN=/.../dsh/lib/bin.js node test/panel/profile-e2e.cjs
 * Optional DSH_TEST_TARBALL uses the release artifact.
 */
'use strict'
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const cp=require('node:child_process'),{pathToFileURL}=require('node:url'),{createRequire}=require('node:module'),{randomUUID}=require('node:crypto'),readline=require('node:readline')
const repo=path.resolve(__dirname,'../..'),bin=fs.realpathSync(process.env.DSH_CLI_BIN||path.join(repo,'node_modules/@deepseek-ai/dsh/lib/bin.js'))
const lab=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-ctx-profiles-')),home=path.join(lab,'dsh-home'),work=path.join(lab,'work')
const trace=path.join(lab,'trace.jsonl'),env={...process.env,HOME:path.join(lab,'home'),DSH_HOME:home,DSH_CTX_MOD_HOME:path.join(lab,'state'),
 DSH_AGENTS_HOME:path.join(lab,'agents'),DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'',E2E_DSH_BIN:bin,E2E_TRACE:trace}
for(const key of ['XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','XDG_RUNTIME_DIR','PNPM_HOME']){
 env[key]=path.join(lab,key);fs.mkdirSync(env[key],{mode:0o700})
}
for(const p of [home,work,env.HOME,path.join(home,'profiles','headless'),path.join(home,'profiles','sdk-preset')])fs.mkdirSync(p,{recursive:true})
for(const k of Object.keys(env))if(/^(DSH_DEFAULT|DSH_USER|DSH_PROFILE|DSH_MODEL|DSH_PROVIDER|DSH_SETTINGS)/.test(k))delete env[k]
function exec(cmd,args,extra={}){
 const r=cp.spawnSync(cmd,args,{env:{...env,...extra.env},cwd:extra.cwd||work,encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024})
 if(r.error||r.status!==0)throw Error(cmd+' '+args.join(' ')+' exited '+(r.error||r.status)+'\n'+r.stderr?.slice(-2500))
 return r
}
const tgz=process.env.DSH_TEST_TARBALL||path.join(lab,JSON.parse(exec('npm',['pack','--json','--pack-destination',lab],{cwd:repo}).stdout)[0].filename)
const host=(profile,...args)=>exec(process.execPath,[bin,'--profile',profile,...args])
const install=profile=>exec(process.execPath,[bin,'plugin','--profile',profile,'add',path.resolve(tgz)])
const fixture=pathToFileURL(path.join(repo,'test/real-dsh/fixture.mjs')).href
const basePatch=`- id: agent-default-model
  config:
    provider: ctx-e2e
    model: large
- id: llm-deepseek
  disabled: true
- id: session-title-llm
  disabled: true
- insert:
    - id: profile-fixture
      name: ${JSON.stringify(fixture)}
`
const setPatch=(profile,text)=>fs.writeFileSync(path.join(home,'profiles',profile,'cordis.patch.yml'),text)
const commands=()=>fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x)).filter(e=>e.kind==='command')
function headless(line){
 const r=exec(process.execPath,[bin,'--profile','headless','--json','Profile smoke test'],{env:{E2E_PLAN:JSON.stringify({phase:'smoke',commands:[line]})}})
 assert.equal(JSON.parse(r.stdout.trim().split('\n').at(-1)).reason.kind,'completed')
 assert.ok(!r.stderr.includes('waiting for service: compaction'),'compaction service must remain mounted')
 return commands().at(-1)
}
async function sdkRun(profile,between){
 const child=cp.spawn(process.execPath,[bin,'--profile',profile],{env:{...env,E2E_PLAN:JSON.stringify({phase:'smoke',commands:['/ctx-mod json']})},cwd:work,stdio:['pipe','pipe','pipe']})
 const rl=readline.createInterface({input:child.stdout}),awaiting=new Map(), notifications=[]
 let count=0,stderr=''
 child.stderr.on('data',d=>{stderr=(stderr+d).slice(-10000)})
 rl.on('line',line=>{try{const m=JSON.parse(line);if(awaiting.has(m.id)){awaiting.get(m.id)(m);awaiting.delete(m.id)}else notifications.push(m)}catch{}})
 async function request(method,params){
   const id=++count
   const result=await new Promise((ok,no)=>{
     const timer=setTimeout(()=>no(Error('SDK timeout '+method+' '+stderr)),60000);awaiting.set(id,m=>{clearTimeout(timer);ok(m)})
     child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,...params===undefined?{}:{params}})+'\n')
   })
   if(result.error)throw Error('SDK '+method+' '+JSON.stringify(result.error)+' '+stderr)
   return result.result
 }
 try {
   await request('initialize',{cwd:work,provider:'ctx-e2e',model:'large'})
   const sessionId='session-'+randomUUID()
   await request('session/prompt',{sessionId,contentBlocks:[{type:'text',text:'SDK custom preset smoke'}]})
   await request('session/wait',{sessionId})
   if(between){
     await between()
     const newId='session-'+randomUUID()
     await request('session/prompt',{sessionId:newId,contentBlocks:[{type:'text',text:'SDK new Session after source preset edit'}]})
     await request('session/wait',{sessionId:newId})
   }
   await request('shutdown')
   return {sessionId,notifications}
 } finally {rl.close();child.kill('SIGTERM')}
}
;(async()=>{
 const {verifyInstalledPayload}=await import('../real-dsh/installed-payload.mjs')
 install('headless')
 const headlessPayloadFiles=verifyInstalledPayload(tgz,path.join(home,'profiles','headless','node_modules','dsh-ctx-mod'))
 setPatch('headless',basePatch);assert.equal(headless('/ctx-mod json').result.kind,'success')
 // Test what a person actually types, not a fixture calling a service at
 // agent/created. Bare Headless treats even slash-prefixed text as a model
 // prompt. Only the explicit one-shot overlay sends a native human command.
 const controlOverlay=path.join(home,'profiles','headless','node_modules','dsh-ctx-mod','src','panel','headless-control.patch.yml')
 const cliEnv={E2E_PLAN:'{"phase":"smoke"}'}
 const logRoot=path.join(lab,'control-sessions')
 const logPatch='- id: session-persistence-jsonl\n  config:\n    root: '+JSON.stringify(logRoot)+'\n    compression: none\n'
 setPatch('headless',basePatch+logPatch)
 const ordinary=exec(process.execPath,[bin,'--profile','headless','--json','/ctx-mod fallback on'],{env:cliEnv})
 const lines=ordinary.stdout.trim().split('\n').map(s=>JSON.parse(s))
 const sid=lines.find(e=>e.type==='session')?.sessionId
 assert.ok(sid);assert.equal(lines.at(-1).reason.kind,'completed')
 const countStreams=()=>fs.readFileSync(trace,'utf8').trim().split('\n').map(s=>JSON.parse(s)).filter(e=>e.kind==='stream').length
 const eventFile=id=>path.join(logRoot,fs.readdirSync(logRoot,{recursive:true}).find(n=>n.endsWith(path.join(id,'session.v4.jsonl'))))
 const modelEvents=()=>fs.readFileSync(eventFile(sid),'utf8').trim().split('\n').map(JSON.parse).filter(e=>['request/header','model/selection','turn/start'].includes(e.type))
 const priorModelEvents=modelEvents();assert.ok(priorModelEvents.some(e=>e.type==='request/header'))
 // The CLI would normally adopt a new default route on resume; status must
 // retain the actual durable route, without adding model/selection or turns.
 setPatch('headless',basePatch.replace('model: large','model: small')+logPatch)
 const streams=countStreams(),snapshot=fs.readFileSync(path.join(home,'profiles','headless','cordis.patch.yml'),'utf8')
 const control=(line,{id=sid,cwd=work,expect=true}={})=>{
   const result=cp.spawnSync(process.execPath,[bin,'--profile','headless','--patch',controlOverlay,...(id?['--session-id',id]:[]),line],
     {env:{...env,...cliEnv},cwd,encoding:'utf8',timeout:40000,maxBuffer:1024*1024})
   if(result.error)throw result.error
   assert.equal(result.status,expect?0:1,line+'\n'+result.stderr+'\n'+result.stdout)
   return expect?result.stdout:result.stderr
 }
 const initialStatus=JSON.parse(control('/ctx-mod json'))
 assert.equal(initialStatus.summaryFallback,false);assert.equal(initialStatus.model,'large')
 assert.match(control('/ctx-mod threshold 73%'),/73%/);assert.match(control('/ctx-mod fallback on'),/开启/)
 assert.equal(JSON.parse(control('/ctx-mod json')).thresholdRatio,.73)
 assert.match(control('/ctx-mod compact',{expect:false}),/回退/)
 assert.match(control('/ctx-mod fallback off'),/关闭/)
 assert.equal(JSON.parse(control('/ctx-mod json')).summaryFallback,false)
 assert.match(control('/ctx-mod logs'),/记录|manual/)
 assert.match(control('normal model prompt',{expect:false}),/not a model prompt/)
 assert.match(control('/ctx-mod json',{id:'',expect:false}),/--session-id is required/)
 assert.match(control('/ctx-mod json',{id:'no-such-control-session',expect:false}),/not found|does not exist/)
 assert.match(control('/ctx-mod json',{cwd:lab,expect:false}),/original working directory/)
 assert.deepEqual(modelEvents(),priorModelEvents,'controls do not change Session model selection or start a new turn')
 // Park authentic, unconsumed user input in an isolated Session and exit
 // after the real host flush, before the ordinary runner submits anything.
 const parkedFile=path.join(lab,'parked-session-id'),parkedPatch=path.join(lab,'test-parked.yml')
 const helper=pathToFileURL(path.join(repo,'test/panel/park-input-fixture.mjs')).href
 fs.writeFileSync(parkedPatch,'- insert:\n    - id: test-park-input\n      name: '+JSON.stringify(helper)+'\n')
 const park=cp.spawnSync(process.execPath,[bin,'--profile','headless','--patch',parkedPatch,'prepare synthetic pending input'],
   {env:{...env,...cliEnv,CTX_TEST_PARKED_SESSION:parkedFile},cwd:work,encoding:'utf8',timeout:40000})
 assert.equal(park.status,73,park.stderr);const parked=fs.readFileSync(parkedFile,'utf8')
 const parkedBytes=fs.readFileSync(eventFile(parked))
 assert.match(control('/ctx-mod json',{id:parked,expect:false}),/pending or interrupted work/)
 assert.ok(parkedBytes.equals(fs.readFileSync(eventFile(parked))),'a refused control leaves the authentic pending Session log byte-identical')
 assert.equal(countStreams(),streams,'controls and rejections must not request a model')
 assert.equal(fs.readFileSync(path.join(home,'profiles','headless','cordis.patch.yml'),'utf8'),snapshot)
 setPatch('headless',basePatch+'- id: dsh-ctx-mod\n  disabled: true\n')
 const stock=headless('/compact');assert.equal(stock.result.kind,'success','stock manual compact restored on component disable')
 setPatch('headless',basePatch);assert.equal(headless('/ctx-mod json').result.kind,'success')
 // A dynamically disabled preset declaration must not misclassify a flat
 // profile as scoped and leave both compaction services disabled.
 setPatch('headless',basePatch+`- insert:
    - id: unused-preset
      name: '@deepseek-ai/dsh-agent-preset'
      disabled: !!js 'true'
`)
 assert.equal(headless('/ctx-mod json').result.kind,'success','dynamically disabled declaration does not suppress flat engine')
 // A customized stock engine must not be silently replaced; leave it active.
 setPatch('headless',basePatch+'- id: compaction-basic\n  config:\n    auto: false\n')
 assert.equal(headless('/compact').result.kind,'success','custom stock configuration preserved')
 setPatch('headless',basePatch)
 exec(process.execPath,[bin,'plugin','--profile','headless','remove','dsh-ctx-mod'])
 assert.equal(headless('/compact').result.kind,'success','stock manual compact available after full bundle removal')
 // SDK-preset has no picker. Select an explicit CTX default for *new* Sessions
 // and verify the derived tree actually retains a user's disabled tool row.
 install('sdk-preset')
 const sdkPayloadFiles=verifyInstalledPayload(tgz,path.join(home,'profiles','sdk-preset','node_modules','dsh-ctx-mod'))
 const presetDir=path.dirname(createRequire(bin).resolve('@deepseek-ai/dsh-sdk-preset/package.json'))
 const original=fs.readFileSync(path.join(presetDir,'presets','ptc.patch.yml'),'utf8')
 const sourceOverride=original.slice(original.indexOf('- insert:\n')+'- insert:\n'.length).replace(/^    /gm,'')
 const customized=sourceOverride.replace(/(\s+- id: tool-bash\n\s+name: ['"]?@deepseek-ai\/dsh-tool-bash['"]?\n\s+disabled: )[^\n]+/,'$1true')
 assert.notEqual(customized,sourceOverride)
 const probe=path.join(lab,'probe.mjs'),proof=path.join(lab,'custom-preset.json')
 fs.writeFileSync(probe,`import {writeFileSync} from 'node:fs';export const inject=['agentPresets'];
 export function apply(ctx){ctx.on('agent/created',async({agent})=>{
 const doc=await ctx.agentPresets.readDocument('ctx-mod');
 writeFileSync(${JSON.stringify(proof)},JSON.stringify({preset:ctx.agentPresets.composedPreset(agent.ctx),yaml:doc.content}))
 })}`)
 const sdkPatch=source=>basePatch+source+'\n- id: agent-preset-registry\n  config:\n    default: ctx-mod\n- insert:\n    - id: preset-probe\n      name: '+JSON.stringify(pathToFileURL(probe).href)+'\n'
 setPatch('sdk-preset',sdkPatch(customized))
 // indentation: use the name line's indentation for disabled, preserving YAML.
 const webCustomized=customized.replace(/(\n([ ]+)- id: tool-web\n[ ]+name: ['"]?@deepseek-ai\/dsh-tool-web['"]?\n)/,(_m,line,spaces)=>line+spaces+'  disabled: true\n')
 assert.notEqual(webCustomized,customized)
 await sdkRun('sdk-preset',async()=>{
   const initial=JSON.parse(fs.readFileSync(proof,'utf8'));assert.match(initial.yaml,/id: tool-bash\s+name: [^\n]*dsh-tool-bash[^\n]*\n\s+disabled: true/)
   setPatch('sdk-preset',sdkPatch(webCustomized))
   // HMR applies profile patches asynchronously. Existing Agents retain their
   // original mode revision; next created Session must get revised restrictions.
   await new Promise(ok=>setTimeout(ok,2200))
 })
 const doc=JSON.parse(fs.readFileSync(proof,'utf8'));assert.equal(doc.preset,'ctx-mod')
 assert.match(doc.yaml,/id: tool-bash\s+name: [^\n]*dsh-tool-bash[^\n]*\n\s+disabled: true/)
 assert.match(doc.yaml,/name: ['"]?dsh-ctx-mod\/engine/)
 assert.match(doc.yaml,/id: tool-web\s+name: [^\n]*dsh-tool-web[^\n]*\n\s+disabled: true/)
 const status=commands().at(-1);assert.equal(status.line,'/ctx-mod json')
 assert.equal(JSON.parse(status.result.text).model,'large')
 console.log(JSON.stringify({headlessPayloadFiles,sdkPayloadFiles,host:host('headless','--version').stdout.trim(),headlessComponentDisableRestoresStock:true,reEnableCtx:true,removeRestoresStock:true,customStockPolicyPreserved:true,dynamicallyDisabledPresetPreservesFlatEngine:true,
  publicHeadlessControlOverlay:true,ordinarySlashTextIsOnlyPrompt:true,controlNoModelCalls:true,controlRequiresExistingIdAndCwd:true,pendingInputRefusedWithoutModifyingLog:true,storedModelUnchangedUnderDifferentProfileDefault:true,sdkPresetExplicitSelection:true,customPresetBashRemainsDisabled:true,customPresetHmrDisablesWebForNewSession:true,lab},null,2))
})().catch(e=>{console.error(e);process.exit(1)})
