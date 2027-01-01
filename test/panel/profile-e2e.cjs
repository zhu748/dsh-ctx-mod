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
 install('headless')
 setPatch('headless',basePatch);assert.equal(headless('/ctx-mod json').result.kind,'success')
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
 console.log(JSON.stringify({host:host('headless','--version').stdout.trim(),headlessComponentDisableRestoresStock:true,reEnableCtx:true,removeRestoresStock:true,customStockPolicyPreserved:true,dynamicallyDisabledPresetPreservesFlatEngine:true,
  sdkPresetExplicitSelection:true,customPresetBashRemainsDisabled:true,customPresetHmrDisablesWebForNewSession:true,lab},null,2))
})().catch(e=>{console.error(e);process.exit(1)})
