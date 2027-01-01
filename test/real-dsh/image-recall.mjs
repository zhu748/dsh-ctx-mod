// Official DSH image-recall e2e. Uses two real transports and old tgz upgrade.
// No external provider or billing credentials; only generated test PNGs.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,appendFileSync,copyFileSync,realpathSync,readdirSync,renameSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {spawnSync,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {createRequire} from 'node:module'
import {deflateSync} from 'node:zlib'
import {verifyInstalledPayload} from './installed-payload.mjs'
const repo=fileURLToPath(new URL('../../',import.meta.url)),lab=mkdtempSync(join(tmpdir(),'ctx-image-recall-'))
const bin=realpathSync(process.env.DSH_CLI_BIN??join(repo,'test/performance/ci-host/node_modules/@deepseek-ai/dsh/lib/bin.js'))
const home=join(lab,'dsh'),work=join(lab,'work'),trace=join(lab,'trace.jsonl')
const sha=data=>createHash('sha256').update(data).digest('hex'),shaFile=p=>sha(readFileSync(p))
for(const d of [work,home,join(lab,'home')]) mkdirSync(d,{recursive:true})
const env={...process.env,HOME:join(lab,'home'),DSH_HOME:home,DSH_CTX_MOD_HOME:join(lab,'state'),DSH_AGENTS_HOME:join(lab,'agents'),DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'',DSH_PERMISSION_MODE:'workspace-write',E2E_DSH_BIN:bin,E2E_TRACE:trace,npm_config_cache:process.env.npm_config_cache??join(lab,'npm-cache')}
for(const key of ['XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','XDG_RUNTIME_DIR','PNPM_HOME']){
  env[key]=join(lab,key);mkdirSync(env[key],{recursive:true,mode:0o700})
}
for(const k of Object.keys(env))if(/^(DSH_DEFAULT|DSH_USER|DSH_PROFILE|DSH_MODEL|DSH_PROVIDER|DSH_SETTINGS)/.test(k))delete env[k]
const exec=(cmd,args,cwd=work)=>{
  const r=spawnSync(cmd,args,{env,cwd,encoding:'utf8',timeout:180000,maxBuffer:10*1024*1024})
  if(r.status!==0||r.error)throw Error(cmd+' failed '+(r.error??r.signal??r.status)+'\n'+r.stderr?.slice(-2500)+'\n'+r.stdout?.slice(-1500))
  return r
}
writeFileSync(trace,'')
const jsonLines=p=>readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse),rows=()=>jsonLines(trace)
const worker=join(work,'official-ptc-worker.mjs'),workerSource=createRequire(bin).resolve('@deepseek-ai/dsh-ptc-runtime-node/process')
copyFileSync(workerSource,worker);assert.equal(shaFile(worker),shaFile(workerSource))
const version=exec(process.execPath,[bin,'--version']).stdout.trim();assert.equal(version,'0.4.1-alpha.2')
const target=resolve(process.env.DSH_TEST_TARBALL??join(lab,JSON.parse(exec('npm',['pack','--json','--pack-destination',lab],repo).stdout)[0].filename))
const targetSha=shaFile(target)
if(process.env.DSH_TEST_SHA256)assert.equal(targetSha,process.env.DSH_TEST_SHA256)
const old=process.env.DSH_TEST_IMAGE_OLD_TARBALL?resolve(process.env.DSH_TEST_IMAGE_OLD_TARBALL):null
const oldSha=old?shaFile(old):null
if(process.env.DSH_TEST_IMAGE_OLD_SHA256)assert.equal(oldSha,process.env.DSH_TEST_IMAGE_OLD_SHA256)
console.log('Disposable lab:',lab)
console.log('Official DSH:',version,process.version,process.platform,process.arch)
console.log('Target:',target,targetSha)
const fixture=new URL('image-recall-fixture.mjs',import.meta.url).href
const profilePath=name=>join(home,'profiles',name)
function install(pkg,profile,label){
  const r=exec(process.execPath,[bin,'plugin','--profile',profile,'add',pkg])
  writeFileSync(join(lab,'install-'+label+'.log'),r.stdout+r.stderr)
  const dir=profilePath(profile),m=JSON.parse(readFileSync(join(dir,'package.json')))
  assert.ok(m.dsh.profile.bundles.includes('dsh-ctx-mod'))
  const actual=join(dir,'node_modules','dsh-ctx-mod')
  const files=verifyInstalledPayload(pkg,actual)
  return {version:JSON.parse(readFileSync(join(actual,'package.json'))).version,sha256:shaFile(pkg),filesVerified:files}
}
function uninstall(profile){
  const r=exec(process.execPath,[bin,'plugin','--profile',profile,'remove','dsh-ctx-mod'])
  writeFileSync(join(lab,'uninstall-'+profile+'.log'),r.stdout+r.stderr)
  assert.ok(!JSON.parse(readFileSync(join(profilePath(profile),'package.json'))).dsh.profile.bundles.includes('dsh-ctx-mod'))
}
function patch(profile,model){
  mkdirSync(profilePath(profile),{recursive:true})
  writeFileSync(join(profilePath(profile),'cordis.patch.yml'),`- id: agent-default-model
  config:
    provider: ctx-image-fixture
    model: ${model}
${profile==='sdk-preset'?`- id: agent-preset-registry
  config:
    default: ctx-mod`:`- id: tool-registry-ptc
  disabled: true
- id: tool-registry-native
  disabled: false`}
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
    - id: image-recall-fixture
      name: ${JSON.stringify(fixture)}
`)
}
// Distinct real PNGs generated locally using only Node built-ins (no package,
// computer UI, image generator, local real screenshot or external image).
function crc32(buf){
  let v=0xffffffff;for(const x of buf){v^=x;for(let i=0;i<8;i++)v=(v>>>1)^((v&1)?0xedb88320:0)}
  return (v^0xffffffff)>>>0
}
function png(rgb){
  const w=100,h=100
  const ih=Buffer.alloc(13);ih.writeUInt32BE(w,0);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=2
  const pixels=Buffer.alloc(h*(w*3+1));for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let c=0;c<3;c++)pixels[y*(w*3+1)+1+x*3+c]=(rgb[c]+(x+y)%7)%256
  const chunk=(name,data)=>{const n=Buffer.alloc(4),b=Buffer.concat([Buffer.from(name),data]),crc=Buffer.alloc(4);n.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(b));return Buffer.concat([n,b,crc])}
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))])
}
const A=png([128,45,188]),B=png([28,118,224]),C=png([32,200,90]),D=png([240,114,30])
writeFileSync(join(work,'comparison.png'),C);writeFileSync(join(work,'generated-test.png'),png([83,88,91]))
const img=(name,data)=>({type:'image',mimeType:'image/png',name,data:data.toString('base64')})
const textBlock=text=>({type:'text',text})
const sid='ctx-image-recall-A',other='ctx-image-recall-B',native='ctx-image-recall-native'
let sdkNo=0
async function withSdk(host,{profile='sdk-preset',model='vision',plan={}}={},workFn){
  patch(profile,model)
  const n=String(++sdkNo).padStart(2,'0')+'-'+host,rpcTrace=join(lab,n+'.rpc.jsonl')
  writeFileSync(rpcTrace,'')
  const child=spawn(process.execPath,[bin,'--profile',profile],{cwd:work,env:{...env,E2E_IMAGE_PLAN:JSON.stringify({host,...plan})},stdio:['pipe','pipe','pipe']})
  const rl=createInterface({input:child.stdout})
  let count=0,stderr='',closed=false
  const pending=new Map(),notifications=[]
  const stopError=e=>{for(const item of pending.values())item.reject(e);pending.clear()}
  const exited=new Promise((ok,no)=>{child.once('error',e=>{closed=true;stopError(e);no(e)});child.once('close',(code,signal)=>{closed=true;stopError(Error('SDK exited '+(signal??code)+': '+stderr.slice(-2000)));ok({code,signal})})})
  void exited.catch(()=>{})
  child.stderr.on('data',b=>{stderr+=String(b);if(stderr.length>2*1024*1024)stderr=stderr.slice(-1024*1024)})
  rl.on('line',line=>{
    try {
      const message=JSON.parse(line);appendFileSync(rpcTrace,JSON.stringify(message)+'\n')
      const item=pending.get(message.id)
      if(item){pending.delete(message.id);item.resolve(message)}
      else notifications.push(message)
    }catch(e){stopError(e)}
  })
  const rpc=(method,params)=>new Promise((res,rej)=>{
    if(closed){rej(Error('SDK process closed'));return}
    const id=++count,t=setTimeout(()=>{pending.delete(id);rej(Error('SDK timeout '+host+' '+method+' '+stderr.slice(-1000)))},120000)
    pending.set(id,{resolve:m=>{clearTimeout(t);if(m.error)rej(Error(method+' '+JSON.stringify(m.error)+' '+stderr.slice(-1000)));else res(m.result)},reject:e=>{clearTimeout(t);rej(e)}})
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,...params===undefined?{}:{params}})+'\n')
  })
  const turn=async(sessionId,phase,expected,images=[])=>{
    const before=notifications.length
    const msg='[PHASE:'+phase+'] Additional coding notes for bounded manual compaction: '+('Preserve historical picture provenance. '.repeat(350))
    await rpc('session/prompt',{sessionId,contentBlocks:[textBlock(msg),...images]})
    await rpc('session/wait',{sessionId})
    const events=notifications.slice(before).filter(m=>m.method==='session.event'&&m.params?.sessionId===sessionId).map(m=>m.params.event)
    const final=events.findLast(e=>e.type==='assistant/message')
    assert.ok(final?.data.message?.content?.some(b=>b.type==='text'&&b.text.includes(expected)),phase+' missing expected final reply: '+String(JSON.stringify(final?.data)).slice(0,900))
    return events
  }
  const command=async(sessionId,cmd)=>{
    const result=await rpc('session/query',{sessionId,contentBlocks:[textBlock(cmd)]})
    await rpc('session/wait',{sessionId})
    assert.ok(result.kind==='command'&&result.execution?.result?.kind==='success','command failed '+cmd+' '+JSON.stringify(result))
    return result
  }
  let succeeded=false
  try{
    await rpc('initialize',{cwd:work,provider:'ctx-image-fixture',model})
    const result=await workFn({rpc,turn,command})
    await rpc('shutdown');succeeded=true
    return result
  }finally{
    rl.close();child.stdin.end()
    if(!closed)child.kill('SIGTERM')
    const result=await exited
    writeFileSync(join(lab,n+'.stderr.txt'),stderr)
    if(succeeded&&result.code!==0&&result.signal!=='SIGTERM')throw Error(host+' exited '+(result.signal??result.code))
  }
}
function eventLog(sessionId){
  const file=readdirSync(join(home,'sessions'),{recursive:true}).find(p=>p.endsWith(sessionId+'/session.v4.jsonl'))
  assert.ok(file,'no authoritative host session '+sessionId)
  return jsonLines(join(home,'sessions',file))
}
const source=phase=>rows().find(r=>r.kind==='source-upload'&&r.phase===phase)
const controlOf=phase=>{
  const x=rows().find(r=>r.kind==='source-tool'&&r.phase===phase);assert.ok(x)
  return {...x.images[0],id:x.source.id,index:1}
}
const controlEventsOf=phase=>rows().find(r=>r.kind==='source-tool'&&r.phase===phase).events
function assertShadowed(sessionId,sourceIds){
  const events=eventLog(sessionId),covered=new Set(events.filter(e=>e.type==='compaction/summary').flatMap(e=>e.data.shadowedSeqs))
  for(const id of sourceIds)assert.ok(covered.has(id),'source #'+id+' was not genuinely shadowed')
  return events
}
const installed=old?install(old,'sdk-preset','old'):install(target,'sdk-preset','target-seed')
if(old)assert.ok(['0.0.1','0.0.2'].includes(installed.version))
const knownV4={
  'e7ed8afdecf2c06dac69c9dfa89d7b20fb44e85af8a86a8fd46d8e82cea57e9d':'legacy',
  '4f1f8370e6270f1b4e279a44b51e0afe68b5d05a57ca676b4d4bfc5cdf94e4d3':'fixed'
}
// v0.0.2 is reused for two genuinely different prior packages. Exercise
// a positive baseline on the already-fixed release, not an expected failure
// borrowed from the earlier name-truncation/forwarding bug. For a locally
// rebuilt v4 artifact callers must choose its expectation explicitly.
const v4Override=process.env.DSH_TEST_IMAGE_OLD_V4_EXPECTATION
const v4Expectation=knownV4[oldSha]??v4Override
if(old&&installed.version==='0.0.2'){
  assert.ok(['legacy','fixed'].includes(v4Expectation),'Unknown v4 predecessor SHA; set DSH_TEST_IMAGE_OLD_V4_EXPECTATION=legacy or fixed for this exact input.')
  if(v4Override!==undefined)assert.equal(v4Override,v4Expectation,'Explicit expectation conflicts with frozen predecessor SHA')
}
await withSdk('seed',{},async({turn,command})=>{
  await turn(sid,'seedA','IMAGE_SEED_DONE seedA',[img('first-screenshot.png',A),{type:'file',attachment:rows().find(r=>r.host==='seed'&&r.kind==='saved-file').ref},img('second-screenshot.png',B)])
  await command(sid,'/compact')
  await turn(sid,'seedB','IMAGE_SEED_DONE seedB',[img('u'.repeat(254)+'🙂.png',D)])
  await command(sid,'/compact')
})
const originalUploads=[...source('seedA').images,...source('seedB').images],control=controlOf('seedA'),controlEvents=controlEventsOf('seedA')
assert.equal(new Set([...originalUploads,control].map(x=>x.digest)).size,4)
const previousEvents=assertShadowed(sid,[...new Set(originalUploads.map(x=>x.id)),...controlEvents.filter(e=>e.kind==='tool/result').map(e=>e.id)])
const offload=previousEvents.find(e=>e.type==='image/offload')
assert.deepEqual(offload?.data.targets,[{seq:originalUploads[0].id,imageIndexes:[0]}],'official Host must durably offload exactly first original')
assert.deepEqual(rows().find(r=>r.kind==='verified-offload-retry').remaining,[originalUploads[1].digest])
const previousWitnesses=previousEvents.filter(e=>[...originalUploads.map(x=>x.id),...controlEvents.map(x=>x.id)].includes(e.seq))
const raw=JSON.stringify(previousWitnesses.find(e=>e.seq===originalUploads[0].id).data.content)
const at=raw.indexOf(originalUploads[0].ref.attachmentId);assert.ok(at>=0)
assert.ok(!originalUploads[2].ref.name.isWellFormed(),'Host split a surrogate in the display label while admitting the image')
const file={id:originalUploads[0].id,ref:rows().find(r=>r.kind==='saved-file').ref}
const plan={originals:originalUploads,control,controlEvents,canonicalControlEvents:controlEvents.filter(e=>e.kind==='tool/ptc-dispatch'),file,rawOffset:Math.max(0,at-150)}
assert.equal(plan.canonicalControlEvents.length,1);plan.forwarded={...control,id:controlEvents.find(e=>e.kind==='tool/result').id}
if(old){
  await withSdk('legacy',{plan},async({rpc,turn})=>{
    await rpc('session/resume',{sessionId:sid})
    if(installed.version==='0.0.1')await turn(sid,'legacyProbe','OLD_REFERENCE_ONLY')
    else if(v4Expectation==='fixed')await turn(sid,'oldV4Correct','OLD_V4_CORRECT')
    else await turn(sid,'oldV4Mismatch','OLD_V4_MISMATCH')
  })
  console.log('PASS frozen baseline image expectation:',installed.version,v4Expectation??'legacy-v0.0.1')
}
const finalInstalled=old?install(target,'sdk-preset','upgraded'):installed
await withSdk('recall',{plan},async({rpc,turn,command})=>{
  await rpc('session/resume',{sessionId:sid})
  await turn(sid,'recover','IMAGE_RECOVERY_DONE')
  await command(sid,'/compact')
  await turn(sid,'again','IMAGE_REPEAT_DONE');await turn(sid,'fileRecall','FILE_HANDLE_RECOVERY_DONE');await turn(sid,'forwardAlias','EXTRA_RECALL_DONE')
})
const after=eventLog(sid)
for(const original of previousWitnesses)assert.deepEqual(after.find(e=>e.seq===original.seq),original,'do not mutate original DSH event')
assert.ok(after.filter(e=>e.type==='compaction/end'&&!e.data.error).length>=3)
console.log('PASS same-session history '+(old?'upgrade, ':'')+'multiple originals, pagination, exact typed recall and recompaction')
// No images in another session: the old seq could exist, but cannot address
// an image from Session A (the global Host store still contains its bytes).
await withSdk('isolated-session',{plan},async({turn})=>{await turn(other,'otherSession','IMAGE_ISOLATION_DONE')})
await withSdk('text-only',{model:'text',plan},async({rpc,turn})=>{
  await rpc('session/resume',{sessionId:sid})
  await turn(sid,'textOnly','IMAGE_DENIAL_DONE textOnly')
})
// Local, disposable test object only. Keep actual session refs untouched.
const missing=originalUploads[0].digest,object=join(home,'attachments','v1','objects',missing.slice(0,2),missing),held=object+'.test-held'
assert.ok(existsSync(object))
renameSync(object,held)
try{
  await withSdk('missing',{plan},async({rpc,turn})=>{
    await rpc('session/resume',{sessionId:sid})
    await turn(sid,'missing','IMAGE_DENIAL_DONE missing')
  })
}finally{renameSync(held,object)}
console.log('PASS cross-session, text-only route and missing object denial')
// Independently exercise the SDK flat native tool registry, not merely the
// PTC program facade; the initial read_image is a real host-native file tool.
const nativeInstalled=install(target,'sdk','native')
await withSdk('native-seed',{profile:'sdk'},async({turn,command})=>{
  await turn(native,'seedNative','IMAGE_SEED_DONE seedNative',[{type:'file',attachment:rows().find(r=>r.host==='native-seed'&&r.kind==='saved-file').ref}])
  await command(native,'/compact')
})
const nc=controlOf('seedNative'),ne=controlEventsOf('seedNative')
assert.ok(ne.length===1&&ne[0].kind==='tool/result','native source must not be PTC')
const generated=rows().find(r=>r.kind==='generated-source')
generated.id=eventLog(native).find(e=>e.type==='assistant/message'&&e.data.message.content.some(b=>b.type==='image'&&b.attachment.attachmentId===generated.ref.attachmentId)).seq
generated.index=1;assertShadowed(native,[nc.id,generated.id])
await withSdk('native-recall',{profile:'sdk',plan:{control:nc,controlEvents:ne,canonicalControlEvents:ne,generated,file:{id:source('seedNative').id,ref:rows().find(r=>r.host==='native-seed'&&r.kind==='saved-file').ref}}},async({rpc,turn})=>{
  await rpc('session/resume',{sessionId:native})
  await turn(native,'nativeRecall','IMAGE_REPEAT_DONE');await turn(native,'fileRecall','FILE_HANDLE_RECOVERY_DONE');await turn(native,'assistantRecall','EXTRA_RECALL_DONE')
})
assert.ok(rows().some(r=>r.host==='native-recall'&&r.toolNames?.includes('ctx_image')))
uninstall('sdk');uninstall('sdk-preset')
const traceRows=rows(),modelCalls=traceRows.filter(r=>r.kind==='model-call'),verified=traceRows.filter(r=>r.kind==='verified-recall')
assert.ok(modelCalls.length&&modelCalls.every(r=>r.purpose==='conversation'),'no auxiliary requests')
assert.equal(verified.length,8);assert.equal(traceRows.filter(r=>r.kind==='restored-file-handle').length,2)
assert.equal(traceRows.filter(r=>r.kind==='verified-denial').length,4)
assert.equal(shaFile(target),targetSha)
const evidence={kind:'Actual official DSH SDK + native/PTC tools and scripted local image-capable adapter',host:version,node:process.version,platform:process.platform,arch:process.arch,
  installed:finalInstalled,old:old?installed:null,oldExpectation:v4Expectation??(old?'legacy-v0.0.1':null),nativeInstalled,uninstalled:true,sourceImages:originalUploads,control,
  originalEventsUnchanged:previousWitnesses.length,compactions:after.filter(e=>e.type==='compaction/end'&&!e.data.error).length,
  offload:{seq:offload.seq,targets:offload.data.targets},fileHandles:traceRows.filter(r=>r.kind==='restored-file-handle'),frozenFindings:traceRows.filter(r=>r.kind.startsWith('old-v4-')),canonicalPTCSourceCount:plan.canonicalControlEvents.length,recovered:verified,refusals:traceRows.filter(r=>r.kind==='verified-denial'),ordinaryModelCalls:modelCalls.length,auxiliaryCalls:0}
writeFileSync(join(lab,'image-recall-evidence.json'),JSON.stringify(evidence,null,2)+'\n')
if(process.env.DSH_IMAGE_EVIDENCE_OUT)writeFileSync(resolve(process.env.DSH_IMAGE_EVIDENCE_OUT),JSON.stringify(evidence,null,2)+'\n')
console.log('PASS',JSON.stringify({imageRecalls:verified.length,denials:4,auxiliaryCalls:0,oldUpgrade:!!old,installed:finalInstalled}))
console.log('Evidence retained in',lab)
