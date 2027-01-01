// Frozen v0.1.0 audit regressions. Real official DSH, scripted LlmAdapter.
// Run all cases against a specific release: DSH_CLI_BIN=... DSH_TEST_TARBALL=... node test/real-dsh/regressions.mjs
// Optional DSH_TEST_OLD_TARBALL enables the in-place upgrade scenario; CASES=ptc,overflow restricts the matrix.
import {verifyInstalledPayload} from './installed-payload.mjs'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,readdirSync,copyFileSync,renameSync} from 'node:fs'
import {spawnSync,spawn as spawnChild} from 'node:child_process'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir,platform,arch} from 'node:os'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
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
  verifyInstalledPayload(pkg,join(profile,'node_modules','dsh-ctx-mod'))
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
// Two separate official CLI host processes, one shared SQLite archive but
// different durable session identities. A file barrier aligns idle commands.
async function parallelRun(phase,prompt,sessionId,extra){
  const traceFile=join(lab,phase+'.trace.jsonl');writeFileSync(traceFile,'')
  const result=await new Promise((resolve,reject)=>{
    let out='',err=''
    const c=spawnChild(process.execPath,[bin,'--profile','headless','--json','--session-id',sessionId,'--approval-policy','never',prompt],{
      cwd:work,env:{...env,E2E_TRACE:traceFile,E2E_PLAN:JSON.stringify({phase,commands:['/compact','/ctx-mod json'],...extra})}})
    const t=setTimeout(()=>{c.kill('SIGKILL');reject(Error(phase+' concurrent disposable host timed out'))},180000)
    c.stdout.setEncoding('utf8');c.stderr.setEncoding('utf8')
    c.stdout.on('data',v=>{out+=v;if(out.length>20*1024*1024)c.kill('SIGKILL')})
    c.stderr.on('data',v=>{err+=v;if(err.length>20*1024*1024)c.kill('SIGKILL')})
    c.once('error',e=>{clearTimeout(t);reject(e)})
    c.once('close',(status,signal)=>{clearTimeout(t);resolve({status,signal,out,err})})
  })
  writeFileSync(join(lab,phase+'.stdout.jsonl'),result.out);writeFileSync(join(lab,phase+'.stderr.txt'),result.err)
  assert.equal(result.status,0,phase+' failed: '+result.err.slice(-1500))
  const events=jsonLines(result.out)
  assert.equal(events.find(e=>e.type==='session')?.sessionId,sessionId)
  assert.equal(events.findLast(e=>e.type==='final')?.reason?.kind,'completed')
  return {events,rows:jsonLines(readFileSync(traceFile,'utf8'))}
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
const cases=new Set((process.env.CASES??'defaultThreshold,narrowSoftSwitch,fixedEnvelopeRepeat,serialForty,shellProof,replyTailRecovery,impossibleSwitchReserve,runtimeRebuildSwitch,softSwitchIndexBudget,clippedRetained,partialTail,coreParity,orderedImagePressure,peerRouteRevoke,obsoleteSystemSwitch,withdrawAdmission,regionBounds,liveChildCheckpoint,lateSwitchControls,manualSwitch,sourceObservations,retainedLedger,unicodeNativeInput,ptc,input,dynamicEnvelope,dynamicReserve,lateCap,clippedOrder,overflow,routeRevoke,overflowChain,crash,backoff,restartBackoff,emergency,ptcCrash,initialAdmission,reusedId,reusedPtcId,unicodeAlias,resumeCap,gateBoundary,migration').split(','))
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

await test('fixedEnvelopeRepeat',()=>{
  const prev=env.DSH_CTX_MOD_HOME;env.DSH_CTX_MOD_HOME=join(lab,'fixed-envelope-repeat-state');
  try{
    const seed=run('fixedEnvelopeRepeat','UTC timestamps are mandatory.',{model:'tiny'});
    assert.equal(final(seed),'FIXED_ENVELOPE_COMPLETE');
    const calls=traceKind(seed,'request');
    assert.equal(calls.length,23,'all twenty-two small ledger writes and the final reply completed');
    assert.ok(calls.every(r=>r.purpose==='conversation'&&r.pressure<11000));
    const starts=seed.rows.filter(r=>r.type==='compaction/start'), ends=seed.rows.filter(r=>r.type==='compaction/end');
    assert.equal(starts.length,ends.length);
    assert.ok(starts.length<=4,'a 4,800-token soft trigger below the fixed system cost must not open a new native window for every tiny ledger write');
    let requests=0,lastStart=-Infinity;
    for(const r of seed.rows){
      if(r.kind==='request')requests++;
      if(r.type==='compaction/start'){
        assert.ok(requests-lastStart>=2,'no back-to-back pressure windows on tiny book-only steps');lastStart=requests;
      }
    }
    // Durable plugin audit, not the last-20 panel slice, checks every native window.
    // An automatic transaction which commits must have an actual benefit.
    const db=new DatabaseSync(join(env.DSH_CTX_MOD_HOME,'state.sqlite'),{readOnly:true});
    const audit=db.prepare('SELECT event FROM audit ORDER BY id').all().map(r=>JSON.parse(r.event));db.close();
    const ok=audit.filter(r=>r.phase==='success'&&r.trigger==='pressure');
    assert.ok(ok.every(r=>r.projectedAfter<r.projectedBefore));
    assert.ok(ok.length>0&&ok.length<=4);
    assert.ok(audit.some(r=>r.phase==='no-change'&&r.surfaceChanged===false&&r.projectedBefore>=4800));
    return {requests:calls.length,compactions:ok.length,attempts:starts.length,maxPressure:Math.max(...calls.map(r=>r.pressure)),auxiliaryCalls:0};
  }finally{env.DSH_CTX_MOD_HOME=prev}
})
await test('narrowSoftSwitch',()=>{
  const prev=env.DSH_CTX_MOD_HOME;env.DSH_CTX_MOD_HOME=join(lab,'narrow-soft-state');
  try{
    const seed=run('clipSeed','UTC timestamps are mandatory.',{model:'large'});
    assert.match(sample(seed,'clip-book'),/#L1/);
    const flow=run('narrowSoftSwitch','Keep going.',{model:'tiny',allowTurnFailure:true});
    assert.equal(final(flow),'NARROW_SWITCH_CONTINUED',JSON.stringify(flow.reason));
    const calls=traceKind(flow,'request');
    assert.equal(calls.length,1);assert.equal(calls[0].model,'tiny');assert.equal(calls[0].purpose,'conversation');
    const original=traceKind(flow,'narrow-original-preserved')[0];
    assert.ok(original?.req&&original.admission&&original.book&&!original.checkpoint);
    assert.ok(!flow.rows.some(r=>r.type==='compaction/start'),'no native replacement if replay makes a tiny span unable to reduce soft pressure');
    assert.ok(calls[0].pressure<11000);
    const report=run('report','Inspect the actual narrow model switch.',{model:'tiny',commands:['/ctx-mod json']});
    const event=status(report).logs.find(r=>r.trigger==='model-switch'&&r.phase==='no-change');
    assert.ok(event&&event.thresholdTokens===4800&&event.windowTokens===12000&&event.surfaceChanged===false&&event.reason);
    assert.ok(event.projectedAfter>=event.thresholdTokens&&event.projectedAfter===event.projectedBefore&&event.projectedAfter<11000);
    return {requests:calls.length,threshold:event.thresholdTokens,projectedBefore:event.projectedBefore,projectedAfter:event.projectedAfter,actualRequest:calls[0].pressure,requirementPreserved:true,nativeTransaction:false};
  }finally{env.DSH_CTX_MOD_HOME=prev}
})

// No ratio-setting command is issued: the status surfaces and automatic
// pre-step policy must both read the runtime default, not separate UI values.
await test('defaultThreshold',()=>{
  const savedHome=env.DSH_CTX_MOD_HOME;
  env.DSH_CTX_MOD_HOME=join(lab,'default-threshold-state');
  try{
    const seed=run('bookSeed','UTC timestamps are mandatory; read and book the diagnostic.',{
      model:'small',commands:['/ctx-mod','/ctx-mod json']});
    const initial=status(seed);
    assert.deepEqual([initial.thresholdRatio,initial.windowTokens,initial.thresholdTokens],[.4,100000,40000]);
    assert.match(command(seed,'/ctx-mod').text,/配置比例：40%/);
    assert.match(command(seed,'/ctx-mod').text,/threshold 40%/);
    assert.ok(!seed.rows.some(r=>r.type==='compaction/start'),'below 40%: no transaction');
    const flow=run('firstLarge','Continue with this admitted sample. '+('The next application record is valid. '.repeat(2550))+'FIRST_UNANSWERED_END',{model:'small'});
    assert.equal(final(flow),'FIRST_INPUT_RETAINED');
    const calls=traceKind(flow,'request');assert.equal(calls.length,1);
    assert.ok(calls[0].checkpoint.includes('UTC timestamps are mandatory'));
    assert.ok(flow.rows.some(r=>r.kind==='initial-marker'&&r.intact));
    const report=run('report','Inspect the pressure audit.',{model:'small',commands:['/ctx-mod json']});
    const found=status(report).logs.find(r=>r.trigger==='pressure'&&r.phase==='success');
    assert.ok(found&&found.configuredRatio===.4&&found.thresholdTokens===40000);
    assert.ok(found.before<40000&&found.projectedBefore>=40000&&found.projectedBefore<80000&&found.projectedAfter<40000);
    // The real native tool catalog / system prompt alone can exceed a soft
    // threshold on a narrow route. Do not drop the first unanswered input,
    // synthesize a new window, or pay for a summary to meet that target.
    sid=undefined;
    const narrow=run('firstLarge','FIRST_UNANSWERED_END',{model:'tiny',commands:['/ctx-mod json']});
    assert.equal(final(narrow),'FIRST_INPUT_RETAINED');
    assert.deepEqual([status(narrow).windowTokens,status(narrow).thresholdTokens],[12000,4800]);
    assert.ok(narrow.rows.some(r=>r.kind==='initial-marker'&&r.intact));
    assert.ok(!narrow.rows.some(r=>r.type==='compaction/start'));
    assert.equal(traceKind(narrow,'request').length,1);
    const nr=run('report','Inspect the narrow first admission.',{model:'tiny',commands:['/ctx-mod json']});
    const no=status(nr).logs.find(r=>r.trigger==='pressure'&&r.phase==='no-change'&&r.surfaceChanged===false);
    assert.ok(no&&no.before+no.systemDeltaTokens>=4800&&no.projectedBefore>=4800&&no.projectedBefore<11000&&no.admissionTokens<4800);
    const precise=run('report','Inspect the saved fractional percentage.',{model:'small',commands:['/ctx-mod threshold 40.04%','/ctx-mod','/ctx-mod json']});
    for(const line of ['/ctx-mod threshold 40.04%','/ctx-mod'])assert.match(command(precise,line).text,/配置比例：40\.04%/);
    assert.equal(status(precise).thresholdRatio,40.04/100);
    const auxiliary=[seed,flow,report,narrow,nr,precise].flatMap(r=>traceKind(r,'request')).filter(r=>r.purpose!=='conversation').length;
    assert.equal(auxiliary,0);
    return {ratio:initial.thresholdRatio,window:initial.windowTokens,trigger:found.thresholdTokens,before:found.before,projected:found.projectedBefore,after:found.projectedAfter,narrowTrigger:no.thresholdTokens,narrowProjected:no.projectedBefore,narrowInputTokens:no.admissionTokens,narrowFirstInputPreserved:true,auxiliaryCalls:auxiliary};
  }finally{env.DSH_CTX_MOD_HOME=savedHome}
})

// Reuse historical session data from the exact last 80%-default release.
// Two independent archives distinguish "never saved" from explicitly saving
// 80%, which were indistinguishable on the predecessor's status screen.
await test('defaultThresholdUpgrade',()=>{
  const previousTar=process.env.DSH_TEST_DEFAULTS_OLD_TARBALL;
  assert.ok(previousTar,'Set DSH_TEST_DEFAULTS_OLD_TARBALL to the previous 80%-default package');
  const originalHome=env.DSH_CTX_MOD_HOME;
  const previous=install(resolve(previousTar),'defaults-predecessor');
  try{
    const archives=[];
    for(const explicit of [false,true]){
      sid=undefined;env.DSH_CTX_MOD_HOME=join(lab,'old-threshold-'+explicit);
      const out=run('report','Preserve this old session.',{model:'small',commands:[...(explicit?['/ctx-mod threshold 80%']:[]),'/ctx-mod json']});
      assert.equal(status(out).thresholdRatio,.8);
      archives.push({sid,home:env.DSH_CTX_MOD_HOME,explicit});
    }
    install(tgz,'defaults-upgrade');
    for(const a of archives){
      sid=a.sid;env.DSH_CTX_MOD_HOME=a.home;
      const out=run('report','Resume the same session after upgrade.',{model:'small',commands:['/ctx-mod json']});
      const p=status(out);assert.deepEqual([p.thresholdRatio,p.thresholdTokens],[a.explicit ? .8 : .4,a.explicit?80000:40000]);
      assert.equal(traceKind(out,'request').length,1);
    }
    return {from:previous.sha256,oldUnconfigured:.8,afterUnconfigured:.4,oldExplicit:.8,afterExplicit:.8};
  }finally{env.DSH_CTX_MOD_HOME=originalHome}
})

// Simulate an editor outside DSH changing files between launches. Only
// observations from subsequent real DSH reads are available to the plugin.
await test('coreParity',()=>{
  writeFileSync(join(work,'parity-old.ts'),'PARITY_OLD_LINE\n');
  const seed=run('coreParitySeed','Inspect the historical source and change the fixture files.');
  assert.match(sample(seed,'parity-first-anchor'),/已记账 #L1/);
  assert.equal(readFileSync(join(work,'parity-new.ts'),'utf8'),'NEW_FILE\n','official DSH applied mixed whitespace patch');
  assert.ok(!readdirSync(work).includes('parity-old.ts'),'old file was actually deleted by the native host');
  const proof=Number(sample(seed,'parity-result-id').match(/^#(\d+)\b/m)?.[1]);assert.ok(proof>0);
  const response=run('coreParityAnswer','Yes.',{extra:{proof}});
  const detail={nativePatchDeletedOldFile:true,proof,
    staleAnchorRejected:!/已记账 #L/.test(sample(seed,'parity-stale-anchor'))&&/锚点/.test(sample(seed,'parity-stale-anchor')),
    withdrawnQuestionNotPromoted:/共 0 条/.test(sample(response,'parity-decisions')),
    olderProofRejected:/早于/.test(sample(response,'parity-premature-done')),
    auxiliaryCalls:[...seed.rows,...response.rows].filter(x=>x.kind==='request'&&x.purpose!=='conversation').length};
  assert.ok(detail.staleAnchorRejected&&detail.withdrawnQuestionNotPromoted&&detail.olderProofRejected&&detail.auxiliaryCalls===0,JSON.stringify(detail));return detail;
})

// Real native ledger, persisted assistant reply and a separate CLI process
// asking for deterministic compaction; check what actually reached the model.
await test('replyTailRecovery',()=>{
  const seed=run('replyTailSeed','Read the fixture and record the blocker.',{commands:['/ctx-mod threshold 95%']});
  assert.match(sample(seed,'tail-book'),/已记账 #L1/);
  assert.ok(final(seed).endsWith('ASSISTANT_FINAL_DISPOSITION'));
  const probe=run('replyTailProbe','Resume work.',{commands:['/ctx-mod switch']});
  assert.equal(command(probe,'/ctx-mod switch')?.kind,'success');
  const request=traceKind(probe,'request').find(r=>r.purpose==='conversation');
  assert.ok(request.checkpoint.includes('ASSISTANT_FINAL_DISPOSITION'),'long prior assistant conclusion must survive the checkpoint');
  assert.ok(durable().some(successful));assert.equal(traceKind(probe,'request').filter(r=>r.purpose!=='conversation').length,0);
  return {persistedTailInCheckpoint:true,auxiliaryCalls:0};
})

await test('shellProof',()=>{
  const probe=run('shellProof','Run the local command checks and record the outcome.');
  const id=traceKind(probe,'shell-error-id')[0]?.id;
  const failure=durable().find(e=>e.type==='tool/result'&&e.seq===id);
  assert.equal(failure?.data.message.isError,false,'a nonzero command must be an actual successful DSH transport result');
  const body=sample(probe,'shell-observed-failure');assert.ok(body.length>300&&body.endsWith('[exit code: 17]'),body.slice(-240));
  const bad=sample(probe,'shell-failure-book'),good=sample(probe,'shell-success-book');
  const detail={exitCode:17,toolError:false,failedProofRejected:!bad.includes('已记账')&&bad.includes('命令'),successfulProofAccepted:good.includes('已记账'),auxiliaryCalls:traceKind(probe,'request').filter(r=>r.purpose!=='conversation').length};
  assert.ok(detail.failedProofRejected&&detail.successfulProofAccepted&&detail.auxiliaryCalls===0,JSON.stringify(detail));return detail;
})

await test('sourceObservations',()=>{
  const names=['empty-source.js','missing-source.js','long-source.js']
  for(const [i,m] of ['EMPTY_OLD_MARKER','MISSING_OLD_MARKER','LONG_OLD_MARKER'].entries())writeFileSync(join(work,names[i]),m+'\n')
  const seed=run('sourceSeed','Record the three exact verified source anchors.',{ptc:true})
  assert.ok(sample(seed,'source-seed-book').includes('#L1'),'real PTC reads must establish all three verified anchors')
  writeFileSync(join(work,names[0]),'')
  renameSync(join(work,names[1]),join(work,'moved-out-of-old-path.js'))
  writeFileSync(join(work,names[2]),'Z'.repeat(10000)+'\nAFTER_CLIPPED_VALID_MARKER\n')
  const seen=run('sourceObserve','Reread each file and reconcile the old anchors with the newest observations.')
  const observed=Array.from({length:3},(_,i)=>sample(seen,'source-observation-'+(i+1)))
  const books=Array.from({length:4},(_,i)=>sample(seen,'source-book-'+(i+1)))
  assert.ok(observed[0].includes('(End of file - total 0 lines)')&&/cannot read .*missing-source\.js.*not found/.test(observed[1])&&observed[2].includes('line truncated to')&&observed[2].includes('2: AFTER_CLIPPED_VALID_MARKER'),'fixture requires actual host observations')
  const accepted=books.map(b=>/已记账 #L\d+\b/.test(b))
  const detail={oldAnchorAccepted:{afterEmpty:accepted[0],afterRemoval:accepted[1],afterChangedClippedLine:accepted[2]},acceptedVisibleLineBelowClipped:accepted[3],books:books.map(x=>x.slice(0,190)),missingRead:observed[1].slice(0,180)}
  assert.deepEqual(accepted,[false,false,false,true],JSON.stringify(detail))
  assert.equal(seen.rows.filter(x=>x.kind==='request'&&x.purpose!=='conversation').length,0)
  return detail
})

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

await test('initialAdmission',()=>{
  const first=run('firstLarge','Analyze this large but fitting first user request. '+('The next application record is valid. '.repeat(1800))+'FIRST_UNANSWERED_END',{
    model:'medium',commands:['/ctx-mod threshold 50%','/ctx-mod fallback off']})
  assert.equal(final(first),'FIRST_INPUT_RETAINED')
  assert.ok(first.rows.some(x=>x.kind==='initial-marker'&&x.intact),'first unanswered user input must not be swallowed')
  assert.ok(!first.rows.some(x=>x.type==='compaction/summary'),'there is no answered history to replace')
  const report=run('report','Inspect recorded initial admission decision.',{model:'medium',commands:['/ctx-mod json']})
  const log=status(report).logs.find(x=>['no-change','skipped'].includes(x.phase)&&x.trigger==='pressure'&&x.projectedBefore>=x.thresholdTokens&&x.before<x.thresholdTokens&&!x.surfaceChanged)
  assert.ok(log,'threshold crossed by first unanswered input must be auditable as a safe no-op')
  return {projectedBefore:log.projectedBefore,threshold:log.thresholdTokens,firstInputIntact:true}
})

await test('dynamicEnvelope',()=>{
  run('bookSeed','UTC timestamps are mandatory; read and book diagnostic work.',{model:'medium',commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']})
  const next=run('dynamicEnvelope','Continue with the changed real host system and tools.',{model:'medium',commands:['/ctx-mod json'],allowTurnFailure:true})
  const before=status(next)
  assert.ok(before.usedTokens<before.thresholdTokens)
  assert.equal(next.exit,0,'a recoverable newly admitted system/tool envelope must fit')
  assert.equal(traceKind(next,'provider-overflow').length,0,'project pending envelope before provider dispatch')
  const seen=next.rows.find(x=>x.kind==='dynamic-observed')
  assert.ok(seen?.systemMarker&&seen.toolMarker&&seen.hasCheckpoint&&seen.req,'real provider saw both new declarations and preserved old requirement')
  const confirm=run('report','Verify audit after changing the actual request envelope.',{model:'medium',commands:['/ctx-mod json']})
  const log=status(confirm).logs.find(x=>x.phase==='success'&&x.trigger==='pressure')
  assert.deepEqual(seen.frameSizes,[384,20],'pinned native unquoted frame used by the prospective savings guard');
  assert.ok(seen.registryTokens>0);assert.equal(log?.registryDeltaTokens,seen.registryTokens,'include actual DSH developer message for changed tool names');
  assert.ok(log?.systemDeltaTokens>10000&&log.projectedBefore>=log.thresholdTokens&&log.projectedAfter<40000,'actual system contribution accounted in trigger')
  return {existing:before.usedTokens,estimatedNewSystem:log.systemDeltaTokens,projectedBefore:log.projectedBefore,projectedAfter:log.projectedAfter,sent:traceKind(next,'request')[0].pressure}
})

await test('dynamicReserve',()=>{
  run('bookSeed','UTC timestamps are mandatory; read and book diagnostic work.',{model:'medium',commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']})
  const next=run('dynamicReserve','Same provider route now advertises a larger default completion cap.',{model:'medium',commands:['/ctx-mod json'],allowTurnFailure:true})
  const before=status(next)
  assert.equal(before.reservedOutputTokens,25000,'same-route adapter-owned default must be refreshed')
  assert.equal(before.thresholdTokens,15000)
  assert.ok(before.usedTokens>=before.thresholdTokens)
  assert.equal(next.exit,0)
  assert.equal(traceKind(next,'provider-overflow').length,0)
  const seen=next.rows.find(x=>x.kind==='dynamic-observed')
  const header=durable().findLast(e=>e.type==='request/header')?.data.header
  assert.equal(header?.config.maxTokens,25000,'durable host envelope reflects adapter-owned current default')
  assert.ok(seen?.maxTokens>=24000&&seen.hasCheckpoint&&seen.req,'actual fitted adapter cap is close to refreshed default, and the checkpoint exists')
  return {configuredReserve:header.config.maxTokens,actualReserve:seen.maxTokens,threshold:before.thresholdTokens,before:before.usedTokens,sent:traceKind(next,'request')[0].pressure}
})

await test('obsoleteSystemSwitch',()=>{
  const seeded=run('obsoleteSystemSeed','UTC timestamps are mandatory. Read and book this real diagnostic.',{commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']});
  assert.match(sample(seeded,'book-result'),/#L1/);
  const flow=run('obsoleteSystemSwitch','Resume on the small model with the newly installed system prompt.',{model:'medium',allowTurnFailure:true});
  const m=flow.rows.find(r=>r.kind==='system-rebuilt');
  assert.equal(final(flow),'SYSTEM_REBUILT',JSON.stringify(flow.reason));
  assert.ok(m&&!m.hasOld&&m.checkpoint,'DSH rebuild removes obsolete system contribution; structured requirement remains');
  assert.equal(flow.rows.filter(r=>r.kind==='request').length,1);
  return {actualInput:traceKind(flow,'request')[0].pressure,removedObsoleteSystem:true,checkpointConfirmed:true};
})

await test('withdrawAdmission',()=>{
  run('noBookSeed','Read a large unbooked log to set up pressure.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback on']});
  const flow=run('withdrawAdmission','This admission is intentionally withdrawn by test middleware.',{commands:['/ctx-mod threshold 7.5%']});
  assert.equal(traceKind(flow,'request').length,0,'with no admitted input DSH spends neither a conversation nor summary call');
  assert.ok(!flow.rows.some(r=>r.type==='compaction/start'),'no native transaction should open');
  return {conversationCalls:0,summaryCalls:0,checkpoints:0};
})

await test('regionBounds',()=>{
  run('bookSeed','UTC timestamps are mandatory. Preserve older distinct facts.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']});
  run('regionNewBook','Track the separate task. '+('The next application record is valid. '.repeat(1000)));
  const rows=durable(),start=rows.find(e=>e.type==='user/message'&&e.data.content.some(b=>b.text?.startsWith('Track the separate task.')))?.seq,end=rows.findLast(e=>e.type==='assistant/message').seq;
  assert.ok(Number.isSafeInteger(start)&&end>start);
  const flow=run('regionBounds','Check the explicit middle range using the official service.',{extra:{start,end}});
  const observed=flow.rows.find(r=>r.kind==='middle-range');
  assert.ok(observed&&!observed.accepted&&/已回答历史前缀/.test(observed.reason),'non-prefix handoff cannot claim unrelated older work');
  assert.ok(!flow.rows.some(r=>r.type==='compaction/start'));
  return {middleRange:[start,end],surfacePreserved:true,attempted:false};
})

await test('orderedImagePressure',()=>{
  const seed=run('orderedImageSeed','UTC timestamps are mandatory. Record the fixture image and next step.',{model:'medium',commands:['/ctx-mod threshold 72%','/ctx-mod fallback off']});
  assert.match(sample(seed,'image-price-book'),/#L1/);
  const flow=run('orderedImageNext','This second image changes the ordered visual price.',{model:'medium'});
  const actual=flow.rows.find(r=>r.kind==='image-price-request');
  assert.ok(actual&&actual.images===2,'two real normalized image occurrences must reach host adapter unchanged');
  assert.ok(actual.pressure<28800,'the entire forthcoming surface fits under the configured trigger');
  assert.ok(!flow.rows.some(r=>r.type==='compaction/start'),'first image no longer has the last occurrence price; no spurious roll');
  assert.equal(traceKind(flow,'request').length,1);
  return {actualImages:actual.images,estimated:actual.pressure,threshold:28800,unnecessaryCompactions:0};
})

await test('liveChildCheckpoint',()=>{
  const flow=run('liveChildCheckpoint','UTC timestamps are mandatory. Record work while the direct child runs.',{commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']});
  assert.ok(flow.rows.some(r=>r.kind==='child-started'&&r.parent===sid),'DSH created an actual local child');
  const observed=flow.rows.find(r=>r.kind==='live-child-checkpoint');
  assert.ok(observed?.child&&observed.parentReq,'checkpoint includes direct child with observed running status and parent requirement');
  assert.ok(!observed.leakedTask,'no child transcript placed in parent checkpoint');
  assert.equal(flow.rows.filter(r=>r.kind==='request'&&r.purpose!=='conversation').length,0);
  return {realDirectChild:true,liveStatus:true,auxiliaryCalls:0};
})

await test('lateSwitchControls',()=>{
  run('lateSwitchSeed','Retain all of this original, answered text. '+('The next application record is valid. '.repeat(1800)),
    {commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']})
  const oldHeader=durable().findLast(e=>e.type==='request/header').data.header
  const marker='LATE_SWITCH_UNADMITTED'
  const flow=run('lateSwitchControls',marker,{model:'medium',allowTurnFailure:true})
  const events=durable(),newHeader=events.findLast(e=>e.type==='request/header').data.header
  assert.equal(flow.reason?.error?.code,'MODEL_SWITCH_COMPACTION_FAILED',JSON.stringify(flow.reason))
  assert.equal(traceKind(flow,'request').length,0,'unsafe late cap must not issue provider calls')
  assert.deepEqual(newHeader,oldHeader,'previous request header stays authoritative')
  assert.ok(!events.some(e=>e.type==='user/message'&&JSON.stringify(e.data.content).includes(marker)),
    'claimed input must not enter the new model surface')
  const splices=events.filter(e=>e.type==='agent/inbox/spliced'&&e.data.inserted.some(m=>m.content.some(b=>b.text===marker)));
  assert.equal(splices.length,2,'original prompt durably submitted then restored exactly once');
  assert.deepEqual(splices[0].data.inserted,splices[1].data.inserted);
  assert.ok(splices[1].seq>events.findLast(e=>e.type==='step/start').seq,'restore after late reserve, without waking again');
  return {oldModel:newHeader.config.model,target:'medium',lateCap:30000,providerCalls:0,unadmittedInputPreserved:true}
})

await test('manualSwitch',()=>{
  run('noBookSeed','Read the diagnostic log without booking it.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback on']})
  const blocked=run('report','Inspect attempted model-free manual switch.',{commands:['/ctx-mod switch','/ctx-mod json'],allowCommandFailure:['/ctx-mod switch']})
  assert.equal(command(blocked,'/ctx-mod switch')?.kind,'error')
  assert.ok(status(blocked).logs.some(r=>r.trigger==='manual-switch'&&r.phase==='failure'))
  assert.equal(blocked.rows.filter(r=>r.kind==='request'&&r.purpose!=='conversation').length,0)
  sid=undefined
  const a=run('bookSeed','UTC timestamps are mandatory. Read and book this progress.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback on']})
  assert.match(sample(a,'book-result'),/#L1/)
  const ok=run('report','Continue after the manual context switch.',{commands:['/ctx-mod switch','/ctx-mod json']})
  assert.equal(command(ok,'/ctx-mod switch')?.kind,'success')
  const stats=status(ok);
  assert.ok(stats.summaryFallback,'per-session setting remains untouched');
  assert.deepEqual([stats.window,stats.settledRequestsSinceSwitch,stats.switchesLastHour,stats.activeTasks],[2,0,1,1],
    'current window, post-checkpoint requests, hourly switch count and active task count reflect the committed state');
  assert.ok(status(ok).logs.some(r=>r.trigger==='manual-switch'&&r.phase==='success'&&r.strategy==='template'))
  assert.ok(ok.rows.some(r=>r.kind==='request'&&r.checkpoint?.includes('UTC timestamps are mandatory')))
  assert.equal(ok.rows.filter(r=>r.kind==='request'&&r.purpose!=='conversation').length,0)
  return {confirmedStrictSwitch:true,unbookedSwitchDenied:true,auxiliaryCalls:0}
})

await test('lateCap',()=>{
  run('bookSeed','UTC timestamps are mandatory; read and book diagnostic work.',{model:'medium',commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']})
  const next=run('lateCap','Use the late middleware-requested large completion cap.',{model:'medium',commands:['/ctx-mod json'],allowTurnFailure:true})
  const before=status(next),seen=next.rows.find(x=>x.kind==='dynamic-observed')
  assert.ok(before.usedTokens<before.thresholdTokens,'old estimate initially assumes small default output')
  assert.equal(next.exit,0)
  const header=durable().findLast(e=>e.type==='request/header')?.data.header
  assert.equal(header?.config.maxTokens,25000,'real DSH request middleware must have changed the configured cap')
  assert.ok(seen?.hasCheckpoint&&seen.req&&seen.maxTokens>=24000,'plugin must preflight the actual late cap rather than silently accepting an unnecessarily fitted adapter cap, got '+JSON.stringify(seen))
  return {oldThreshold:before.thresholdTokens,configuredCap:25000,adapterCap:seen.maxTokens,sent:traceKind(next,'request')[0].pressure}
})

await test('gateBoundary',()=>{
  const flow=run('gateBoundary','UTC timestamps are mandatory; book work and test the model rollover boundary.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  assert.match(sample(flow,'gate-too-soon'),/3 次已结算模型请求/)
  assert.match(sample(flow,'gate-accepted'),/已申请换窗/)
  assert.ok(flow.rows.some(r=>r.kind==='gate-resume'&&r.req&&r.next))
  assert.equal(flow.rows.filter(r=>r.type==='compaction/end'&&!r.error).length,1)
  const requests=traceKind(flow,'request');assert.equal(requests.length,31);assert.ok(requests.every(r=>r.purpose==='conversation'))
  return {rejectedAt:3,acceptedAt:30,ordinaryRequests:requests.length,extraSummaries:0,sameSessionContinued:true}
})

await test('resumeCap',()=>{
  run('priorExplicitCap','Read the compiler log without booking work.',{model:'large',commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  const prior=durable().findLast(e=>e.type==='request/header').data.header
  assert.equal(prior.config.maxTokens,28000);assert.notEqual(prior.adapterDefaults?.maxTokens,true)
  const resumed=run('report','Resume on the smaller model with current output settings. RESUME_CAP_MARKER.',{model:'medium',commands:['/ctx-mod json'],allowTurnFailure:true})
  const observed=traceKind(resumed,'request'),panel=status(resumed)
  assert.equal(resumed.reason?.kind,'completed','restart must not reject a fitting switch using obsolete explicit output controls: '+JSON.stringify(resumed.reason))
  const first=observed.find(r=>r.purpose==='conversation')
  assert.equal(first?.model,'medium');assert.equal(first?.maxTokens,1000)
  assert.ok(first.pressure+28000>40000&&first.pressure+first.maxTokens<40000)
  assert.equal(panel.reservedOutputTokens,1000,'panel must estimate new instance settings, not the prior request cap')
  assert.ok(!resumed.rows.some(e=>e.type==='compaction/start'||e.purpose==='compaction'),'known-fit switch needs no compaction')
  return {priorCap:28000,currentCap:first.maxTokens,window:40000,actualPressure:first.pressure,extraSummaries:0}
})

await test('serialForty',()=>{
  // Three early automatic checkpoints in the same real session, with a
  // process restart between each. No manual/emergency shortcut or LLM summary.
  let firstSeq,firstRaw,checkpoints=0;
  for(let round=1;round<=3;round++){
    const raw='UTC timestamps are mandatory. Round '+round+': keep  double  spaces. Verify the fixture diagnostics.';
    const flow=run('serialForty',raw,{model:'medium',commands:round===1?['/ctx-mod threshold 40%','/ctx-mod fallback off']:[],
      extra:{raw,round,...round===3?{firstSeq}:{}}});
    assert.equal(final(flow),'FORTY_CONTINUED');
    assert.ok(flow.rows.find(r=>r.kind==='serial-input')?.exact);
    const c=flow.rows.find(r=>r.kind==='serial-continuity');
    assert.ok(c?.active&&c.requirement&&c.next&&c.booked,JSON.stringify(c));
    assert.ok(flow.rows.filter(r=>r.kind==='request').every(r=>r.purpose==='conversation'));
    const events=durable(),settled=events.filter(successful).length;
    assert.equal(settled,checkpoints+1,'one durable automatic shrink for this answered range');
    checkpoints=settled;
    if(round===1){firstRaw=raw;firstSeq=events.find(e=>e.type==='user/message'&&e.data.content.some(b=>b.text===raw)).seq;}
    if(round===3)assert.ok(sample(flow,'serial-original').includes(firstRaw));
  }
  return {threshold:16000,window:40000,automaticCheckpoints:checkpoints,originalSeq:firstSeq,rounds:3,summaryCalls:0};
})

await test('impossibleSwitchReserve',()=>{
  run('report','Previous route active.',{commands:['/ctx-mod fallback off','/ctx-mod threshold 40%']});
  const old=durable().findLast(e=>e.type==='request/header').data.header;
  const raw='Do not dispatch this when the requested reserve is the whole target window.';
  const flow=run('impossibleSwitchReserve',raw,{model:'medium',allowTurnFailure:true}),rows=durable();
  assert.equal(flow.reason?.error?.code,'MODEL_SWITCH_COMPACTION_FAILED',JSON.stringify(flow.reason));
  assert.equal(traceKind(flow,'request').length,0);
  assert.deepEqual(rows.findLast(e=>e.type==='request/header').data.header,old);
  const splices=rows.filter(e=>e.type==='agent/inbox/spliced'&&e.data.inserted.some(m=>m.content.some(b=>b.text===raw)));
  assert.equal(splices.length,2,'late cap failure restores the human admission exactly once');
  assert.ok(!rows.some(e=>e.type==='user/message'&&e.data.content.some(b=>b.text===raw)));
  return {window:40000,reserve:40000,calls:0,unsubmittedPromptRestored:true};
})

await test('runtimeRebuildSwitch',()=>{
  run('runtimeRebuildSeed','UTC timestamps are mandatory. Read and book the diagnostic.',{
    commands:['/ctx-mod fallback off','/ctx-mod threshold 40%']});
  const previous=durable().findLast(e=>e.type==='request/header').data.header;
  const raw='Keep this queued while the small route cannot fit its runtime snapshot.';
  const flow=run('runtimeRebuildSwitch',raw,{model:'tiny',allowTurnFailure:true});
  assert.ok(flow.rows.some(r=>r.type==='compaction/end'&&!r.error),'older booked work was successfully condensed');
  assert.equal(flow.reason?.error?.code,'MODEL_SWITCH_COMPACTION_FAILED',JSON.stringify(flow.reason));
  assert.equal(traceKind(flow,'request').length,0,'the forthcoming DSH runtime replay alone already makes this route too small');
  assert.deepEqual(durable().findLast(e=>e.type==='request/header').data.header,previous);
  assert.ok(!durable().some(e=>e.type==='user/message'&&e.data.content.some(b=>b.text===raw)));
  return {previousRoutePreserved:true,targetWindow:12000,extraSummaryCalls:0,conversationCallsOnTarget:0};
})

await test('softSwitchIndexBudget',()=>{
  run('report','Keep it brief. '+('abc'.repeat(500)),{commands:['/ctx-mod fallback on','/ctx-mod threshold 40%']});
  const raw='SWITCH_INTACT '+('Entire incoming record remains fitting. '.repeat(890));
  const flow=run('report',raw,{model:'medium',allowTurnFailure:true});
  assert.equal(flow.reason?.kind,'completed','soft pressure alone must not deny an otherwise fitting model selection: '+JSON.stringify(flow.reason));
  const request=traceKind(flow,'request')[0];
  assert.ok(request&&request.model==='medium'&&request.pressure>=16000&&request.pressure+request.maxTokens<40000);
  assert.ok(flow.rows.some(r=>r.type==='compaction/end'&&r.error?.includes('恢复索引已占满预算')), 'no safe fallback room below the soft trigger');
  assert.equal(traceKind(flow,'request').length,1);
  assert.ok(!flow.rows.some(r=>r.type==='compaction/summary'));
  return {pressure:request.pressure,threshold:16000,outputReserve:request.maxTokens,keptOriginalSurface:true,extraSummaryCalls:0};
})

await test('clippedRetained',()=>{
  const flow=run('clippedRetained','UTC timestamps are mandatory. '+('Original evidence: preserve each row. '.repeat(1200)),
    {model:'medium',commands:['/ctx-mod fallback off','/ctx-mod threshold 95%'],allowTurnFailure:true});
  const events=durable(),message=events.findLast(e=>e.type==='assistant/message');
  assert.equal(flow.reason?.kind,'max-tokens','wait for a partial without sacrificing it to an ineligible template: '+JSON.stringify(flow.reason));
  assert.equal(message.data.message.content[0].text,'KEEP_THE_ONLY_PARTIAL');
  assert.equal(traceKind(flow,'request').length,2);
  assert.ok(!events.some(e=>e.type==='compaction/start'));
  return {nativeParallelTools:2,partialPreserved:true,additionalCalls:0};
})

await test('partialTail',()=>{
  const verified=[];
  for(const phase of ['partialCut','partialInterrupt']){
    sid=undefined;
    // Two actual CLI turns and a fresh host instance. The partial turn has
    // already booked live work; neither the user text nor its partial reply
    // may be reclassified as completed merely because both are model-visible.
    run('clipSeed','UTC timestamps are mandatory. '+('Older settled application record. '.repeat(1600)),{
      model:'medium',commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']});
    const raw='Current incomplete question? '+('raw  body; '.repeat(1800))+'UNFINISHED_END';
    run(phase,raw,{model:'medium',allowTurnFailure:true});
    const row=durable().findLast(e=>e.type==='assistant/message');
    assert.equal(row?.data.message.content[0].text,'PARTIAL_RESPONSE_MUST_STAY_RAW');
    if(phase==='partialInterrupt')assert.equal(row.data.interrupted,true);
    const manual='/ctx-mod emergency confirm';
    const flow=run('partialResume','Continue the unfinished task.',{model:'medium',
      commands:[manual,'/ctx-mod threshold 40%'],allowCommandFailure:[manual],extra:{raw}});
    assert.equal(command(flow,manual)?.kind,'error','native idle range would swallow a partial reply; decline that range');
    const observed=flow.rows.find(r=>r.kind==='partial-raw');
    assert.ok(observed?.human&&observed.assistant&&observed.priorTask&&observed.notBorrowed,JSON.stringify(observed));
    assert.equal(traceKind(flow,'request').filter(r=>r.purpose!=='conversation').length,0);
    verified.push({phase,rawRetained:true});
  }
  return {verified};
})

await test('clippedOrder',()=>{
  run('clipSeed','UTC timestamps are mandatory. '+('The next application record is valid. '.repeat(1200)),{
    model:'medium',commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']})
  const flow=run('clipProbe','Continue work after an output-fitted-cap event.',{model:'medium',allowTurnFailure:true})
  const events=durable(),cut=events.find(e=>e.type==='assistant/attempt'&&JSON.stringify(e.data).includes('PARTIAL_FITTED_OUTPUT')),
        start=events.find(e=>e.type==='compaction/start')
  const requests=traceKind(flow,'request').length
  if(requests>1){
    assert.ok(cut&&start&&cut.seq<start.seq,'non-failed discarded partial attempt must be durable BEFORE compaction/start')
    assert.ok(events.some(e=>e.type==='compaction/end'&&!e.data.error),'resend must follow a real durable shrinking checkpoint')
    assert.equal(final(flow),'CLIP_RECOVERED')
  }else{
    assert.ok(events.some(e=>e.type==='assistant/message'&&JSON.stringify(e.data).includes('PARTIAL_FITTED_OUTPUT')),'no safe retry must preserve partial model output')
  }
  sid=undefined
  const empty=run('clipNoRange','No answered prior history.',{model:'medium',allowTurnFailure:true,commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  assert.equal(traceKind(empty,'request').length,1,'zero safe range: no duplicate retry')
  assert.ok(durable().some(e=>e.type==='assistant/message'&&JSON.stringify(e.data).includes('PARTIAL_FITTED_NO_RANGE')))
  return {requests,discardedSeq:cut?.seq,compactionStartSeq:start?.seq,noRangePreserved:true}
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

await test('peerRouteRevoke',()=>{
  run('noBookSeed','Read the build log with no ledger on the first model.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']});
  const blocked=run('peerRouteRevoke','Change routes.',{model:'small',commands:['/ctx-mod fallback on','/ctx-mod threshold 12%'],allowTurnFailure:true});
  const summary=traceKind(blocked,'request').filter(x=>x.purpose==='compaction');
  assert.ok(blocked.rows.some(r=>r.kind==='peer-revoked'),'independent process changed the policy successfully');
  assert.deepEqual(summary.map(x=>x.model),['large'],'never send history to another summary route after external revocation');
  assert.ok(!blocked.rows.some(r=>r.type==='compaction/summary'));
  return {auxiliaryRoutes:summary.map(r=>r.model),afterRevocation:0,checkpointCommitted:false};
})

await test('routeRevoke',()=>{
  run('noBookSeed','Read the build log without a ledger; use original route.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  const blocked=run('routeRevoke','Continue on a smaller selected route.',{model:'small',commands:['/ctx-mod fallback on','/ctx-mod threshold 12%'],allowTurnFailure:true})
  const summary=blocked.rows.filter(x=>x.kind==='request'&&x.purpose==='compaction')
  assert.ok(summary.length&&summary[0].model==='large','must actually dispatch old answering route summary')
  assert.equal(command(blocked,'/ctx-mod fallback off')?.kind,'success','a human actually withdraws fallback during request')
  assert.equal(summary.length,1,'withdrawal must fence stock summarizer internal alternate-route retry, observed '+summary.map(x=>x.model).join(','))
  assert.ok(!blocked.rows.some(x=>x.type==='compaction/summary'||x.type==='compaction/end'&&!x.error),'no revoked summary checkpoint')
  const report=run('report','Return to the previous model and preserve history.',{model:'large',commands:['/ctx-mod threshold 95%','/ctx-mod json']})
  assert.equal(status(report).summaryFallback,false)
  return {summaryRoutes:summary.map(x=>x.model),checkpointCommitted:false,withdrawn:true}
})

await test('overflowChain',()=>{
  const flow=run('overflowChain','UTC timestamps are mandatory. '+('The next application record is valid. '.repeat(1200))+'LAST_USER_INPUT',{
    model:'wide-but-rejects',commands:['/ctx-mod threshold 95%','/ctx-mod fallback off'],allowTurnFailure:true})
  const rejects=traceKind(flow,'provider-overflow')
  assert.ok(sample(flow,'chain-book').includes('#L'),'must genuinely book the historical user requirement before the oversized read')
  assert.ok(rejects.length>=2,'must actually overflow again after pruning, observed '+JSON.stringify(rejects))
  assert.equal(flow.exit,0,'bounded second recovery must compact old answered history when pruning alone insufficient')
  assert.equal(final(flow),'CHAIN_RECOVERED')
  const resumed=flow.rows.find(x=>x.kind==='chain-recovered')
  assert.ok(resumed?.hasRequirement&&resumed.hasNext&&resumed.hasUnreadTool,'checkpoint must preserve requirements and unread tool response')
  assert.equal(flow.rows.filter(x=>x.type==='compaction/prune').length,1)
  assert.ok(flow.rows.some(x=>x.type==='compaction/end'&&!x.error),'must use actual host template checkpoint after insufficient pruning')
  assert.equal(flow.rows.filter(x=>x.kind==='request'&&x.purpose!=='conversation').length,0)
  return {overflows:rejects.map(x=>x.pressure),prunes:1,deterministicCheckpoint:true}
})

// Actual CLI recovery from a disposable closed JSONL copied down to a
// disk prefix ending directly after the assistant proposal (no tool/call).
// Preserve the complete fixture and its original archive as evidence.
if(process.env.CASES===undefined)cases.add('unstartedRecovery')
if(process.env.CASES===undefined)cases.add('replacementSources')
await test('replacementSources',()=>{
  const flow=run('replacementSources','You must preserve REAL_ORIGINAL_REQUIREMENT.')
  const ids=traceKind(flow,'replacement-ids')[0];assert.ok(ids.copy>ids.original)
  const decisions=sample(flow,'replacement-decisions');assert.match(decisions,/REAL_ORIGINAL_REQUIREMENT/);assert.doesNotMatch(decisions,/MODEL_ONLY_REQUIREMENT/)
  assert.match(sample(flow,'replacement-ref'),/不存在|记账失败/)
  assert.match(sample(flow,'replacement-raw'),/派生替换[^\n]+\nYou must obey MODEL_ONLY_REQUIREMENT/)
  assert.equal(traceKind(flow,'request').filter(r=>r.purpose!=='conversation').length,0)
  return {original:ids.original,copy:ids.copy,derivedDecisions:0,ledgerRefRejected:true,derivedRawReadable:true}
})
await test('unstartedRecovery',()=>{
  run('bookSeed','Read and book the coding task. UTC timestamps are mandatory.',{commands:['/ctx-mod threshold 95%']})
  const file=join(home,'sessions',readdirSync(join(home,'sessions'),{recursive:true}).find(s=>s.endsWith(sid+'/session.v4.jsonl')))
  const events=durable(),proposal=events.find(e=>e.type==='assistant/message'&&e.data.message.content.some(b=>b.type==='tool-call'))
  const prefix=events.slice(0,events.indexOf(proposal)+1);assert.ok(proposal);assert.ok(!prefix.some(e=>e.type==='tool/call'))
  copyFileSync(file,join(lab,'before-unstarted-fixture.jsonl'));writeFileSync(file,prefix.map(e=>JSON.stringify(e)).join('\n')+'\n')
  const old=env.DSH_CTX_MOD_HOME;env.DSH_CTX_MOD_HOME=join(lab,'unstarted-archive')
  try{
    const repaired=run('bookSeed','Resume correctly after the simulated disk prefix; book the now-verified work.',{commands:['/ctx-mod threshold 95%']})
    const closer=durable().find(e=>e.type==='tool/result'&&e.data.error?.code==='TOOL_NOT_STARTED')
    assert.ok(closer&&!closer.sourceEventSeqs,'Host itself must emit the unstarted closer')
    assert.match(sample(repaired,'book-result'),/已记账/)
    const report=run('report','Continue from a verified checkpoint.',{commands:['/compact','/ctx-mod json'],allowCommandFailure:['/compact']})
    assert.ok(durable().some(successful),'a new real Host checkpoint must commit after recovery: '+JSON.stringify(command(report,'/compact')))
    assert.equal(report.rows.filter(x=>x.kind==='request'&&x.purpose!=='conversation').length,0)
    return {proposed:proposal.seq,failedCloser:closer.seq,booked:true,checkpoint:true,auxiliaryCalls:0}
  }finally{env.DSH_CTX_MOD_HOME=old}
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

await test('restartBackoff',()=>{
  run('noBookSeed','Read and retain a log with no active ledger yet.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  const first=run('report','Attempt the explicitly enabled fallback; provider permanently refuses.',{commands:['/ctx-mod fallback on','/ctx-mod threshold 7.5%']})
  const request=first.rows.find(x=>x.kind==='request'&&x.purpose==='compaction')
  assert.ok(request,'first real summary attempt is required')
  const again=run('report','Continue this same session immediately in a new DSH process.',{commands:['/ctx-mod json']})
  const before=status(again),ordinary=again.rows.find(x=>x.kind==='request'&&x.purpose==='conversation')
  assert.ok(before.summaryFallback&&before.usedTokens>=before.thresholdTokens&&ordinary)
  const elapsed=ordinary.at-request.at
  assert.ok(elapsed<10000,'the second process must be inside the actual 10s initial retry cooldown; got '+elapsed+'ms')
  const repeated=again.rows.filter(x=>x.kind==='request'&&x.purpose==='compaction')
  assert.equal(repeated.length,0,'same stale ledger/routing/settings across immediate restart must not reset paid-summary backoff')
  return {firstAuxiliary:1,restartedAuxiliary:0,elapsedMs:elapsed}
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

await test('ptcCrash',()=>{
  const killed=run('ptcCrash','UTC timestamps are mandatory; preserve diagnostic work and then implement the fixture.',{
    ptc:true,commands:['/ctx-mod threshold 95%','/ctx-mod fallback off'],expectedKill:true})
  const fault=killed.rows.find(x=>x.kind==='kill-after-ptc-write-before-settle')
  assert.ok(fault?.flushConfirmed&&fault.physicalWrite,'actual write happened before logged nested settlement')
  const old=durable(),start=old.find(e=>e.type==='tool/ptc-dispatch-start'&&e.data.subCallId===fault.subCallId)
  assert.ok(start&&!old.some(e=>e.type==='tool/ptc-dispatch'&&e.data.subCallId===fault.subCallId),'durable start exists but no settle event survived')
  assert.equal(readFileSync(join(work,'ptc-crash.js'),'utf8'),"export const interruptedWrite = 'PTC_CRASH_ACTUAL_WRITE';\n")
  const recovery=run('ptcCrashRecover','Verify any interrupted physical write, bring the ledger up to date.',{
    ptc:true,commands:['/compact','/ctx-mod json'],allowCommandFailure:['/compact'],extra:{startSeq:start.seq}})
  const uncertain=sample(recovery,'ptc-uncertain-search')
  assert.ok(uncertain.includes('#'+start.seq)&&/未确认|未结算|错误/.test(uncertain),'uncertain write start must remain searchable and explicitly not success')
  assert.ok(sample(recovery,'ptc-uncertain-input').includes('PTC_CRASH_ACTUAL_WRITE'),'exact dispatched input must survive without claiming completion')
  // If a safe older prefix was compacted while retaining the interrupted tool
  // group, that is allowed. Never shadow the root assistant call before reread.
  const rootCall=old.find(e=>e.type==='assistant/message'&&e.data.message.content.some(b=>b.type==='tool-call'&&b.id===start.data.rootCallId))
  for(const e of recovery.rows.filter(x=>x.type==='compaction/summary'))assert.ok(!rootCall||!e.shadowed?.includes(rootCall.seq),'uncertain tool group must stay visible until verified')
  assert.ok(sample(recovery,'ptc-crash-rebook').includes('#L'),'actual reread and rebooking should recover from interrupted nested write')
  const resume=run('ptcCrashResume','Continue after reconciling interrupted write.',{ptc:true,commands:['/compact','/ctx-mod json'],extra:{startSeq:start.seq}})
  assert.ok(resume.rows.some(x=>x.kind==='recovered-ptc-checkpoint'&&x.req&&(x.record||x.indexed)),'fresh handoff preserves requirement and either anchor or exact ledger index')
  assert.ok(sample(resume,'ptc-anchor-recovered').includes("export const interruptedWrite = 'PTC_CRASH_ACTUAL_WRITE';"),'bounded handoff may omit inline snippet but exact verified anchor must be recoverable from ledger')
  assert.ok(sample(resume,'ptc-uncertain-recovered').includes('PTC_CRASH_ACTUAL_WRITE'))
  return {startSeq:start.seq,settledBeforeKill:false,physicalWrite:true,verifiedAfterReread:true}
})

await test('reusedId',()=>{
  const aMarker='REUSED_ID_SESSION_TOOL_A',bMarker='REUSED_ID_SESSION_TOOL_B'
  writeFileSync(join(work,'reuse-a.log'),aMarker+'\n')
  writeFileSync(join(work,'reuse-b.log'),bMarker+'\n')
  const a=run('reusedId','Read distinct file A and recover original result.',{commands:['/ctx-mod threshold 95%','/ctx-mod fallback off'],extra:{file:'reuse-a.log',marker:aMarker}})
  const b=run('reusedId','Read distinct file B with the same provider-issued call ID in another settled turn.',{extra:{file:'reuse-b.log',marker:bMarker}})
  const events=durable()
  const reads=events.filter(e=>e.type==='tool/result'&&e.data.message.content.some(v=>v.type==='text'&&(v.text.includes(aMarker)||v.text.includes(bMarker))))
  const callId='fixture-reusedId-deliberately-fixed-1'
  const actual=reads.filter(e=>e.data.message.source?.callId===callId)
  assert.equal(actual.length,2,'actual official DSH must accept and log two successful distinct tool executions sharing a provider call ID')
  assert.ok(sample(a,'reuse-raw').includes(aMarker),'first original must be indexed')
  assert.ok(sample(b,'reuse-raw').includes(bMarker),'second invocation must not poison the host transcript projection')
  return {callId,actualSourceSeqs:actual.map(x=>x.seq),separateOriginals:true}
})

await test('reusedPtcId',()=>{
  const aMarker='REUSED_PTC_SUBCALL_A',bMarker='REUSED_PTC_SUBCALL_B'
  writeFileSync(join(work,'reuse-p-a.log'),aMarker+'\n');writeFileSync(join(work,'reuse-p-b.log'),bMarker+'\n')
  const a=run('reusedPtcId','Read distinct file A through real PTC.',{ptc:true,commands:['/ctx-mod threshold 95%','/ctx-mod fallback off'],extra:{file:'reuse-p-a.log',marker:aMarker}})
  const b=run('reusedPtcId','Read distinct file B through the same provider-issued root call ID in a later turn.',{ptc:true,extra:{file:'reuse-p-b.log',marker:bMarker}})
  const events=durable(),rootId='fixture-reusedPtcId-deliberately-fixed-1'
  const actual=events.filter(e=>e.type==='tool/ptc-dispatch'&&e.data.rootCallId===rootId&&e.data.name==='read'&&!e.data.isError)
  assert.equal(actual.length,2,'official DSH accepts and separately settles two roots sharing a provider call ID')
  assert.equal(actual[0].data.subCallId,actual[1].data.subCallId,'actual PTC child identifier reused as derived root identity')
  assert.ok(sample(a,'reuse-raw').includes(aMarker),'first PTC original must be indexed')
  assert.ok(sample(b,'reuse-raw').includes(bMarker),'second nested invocation must not poison transcript projection')
  return {rootId,subCallId:actual[0].data.subCallId,actualSourceSeqs:actual.map(e=>e.seq),separateOriginals:true}
})

await test('retainedLedger',()=>{
  const a=run('bookSeed','UTC timestamps are mandatory. Read first diagnostic and record next step.',{commands:['/ctx-mod fallback off','/ctx-mod threshold 95%']})
  assert.ok(sample(a,'book-result').includes('#L1'))
  const prior=durable(),start=prior.find(e=>e.type==='user/message'&&e.data?.source?.kind==='user')?.seq??prior.find(e=>e.type==='user/message')?.seq,end=prior.findLast(e=>e.type==='assistant/message')?.seq
  assert.ok(Number.isInteger(start)&&end>start)
  const b=run('regionNewBook','Track the separate task that arrived after the old one.')
  assert.ok(sample(b,'region-new-book').includes('#L2'))
  const c=run('regionProbe','Continue after an explicit compactRegion targeting only the first turn.',{extra:{start,end}})
  assert.ok(c.rows.some(r=>r.kind==='public-explicit-region'),'official DSH compaction service must complete the requested region')
  const events=durable(),shadow=events.find(e=>e.type==='compaction/summary')?.data.shadowedSeqs
  assert.ok(shadow?.includes(start)&&shadow.includes(end)&&shadow.every(id=>id<=end),'real host must shadow only the chosen older region')
  const checkpoint=c.rows.find(r=>r.kind==='request'&&r.purpose==='conversation')?.checkpoint
  assert.ok(checkpoint?.includes('UTC timestamps are mandatory'),'checkpoint must contain actual first-turn ledger')
  const retained=c.rows.find(r=>r.kind==='range-retained-visible')
  assert.ok(retained?.person&&retained?.answer,'later original turn must remain visible to the provider outside the checkpoint')
  const included=['RETAINED_TASK_TITLE','RETAINED_LEDGER_TEXT_V4','RETAINED_NEXT_STEP_V4'].filter(x=>checkpoint.includes(x))
  assert.deepEqual(included,[],'prefix checkpoint must not claim still-visible later ledger facts: '+included.join(','))
  assert.equal(c.rows.filter(r=>r.kind==='request'&&r.purpose!=='conversation').length,0)
  return {region:[start,end],shadowed:shadow.length,laterFactsInjected:included.length,retainedUserAndAnswerVisible:true}
})

await test('unicodeNativeInput',()=>{
  const a=run('inputUnitsSeed','Keep the exact input of this local observation.')
  const events=durable(),call=events.find(e=>e.type==='tool/call'&&e.data.name==='ctx_history')
  const result=events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===call?.data.callId)
  const expected=call?.data.arguments
  assert.ok(!result?.data.message.isError&&expected?.includes('\ud800')&&expected.includes('\udc00')&&sample(a,'input-units-echo').length,'official host must actually accept the literal code units')
  const b=run('inputUnitsResume','Recover the exact original input arguments by event ID.',{extra:{readSeq:result.seq}})
  const raw=sample(b,'input-units-original'),actual=raw.slice(raw.indexOf('\n')+1)
  assert.equal(actual,expected,'native input must equal the authoritative host tool/call argument string even across restart')
  return {call:call.seq,result:result.seq,length:expected.length,loneHigh:true,loneLow:true,exact:true}
})

await test('unicodeInputUpgrade',()=>{
  const previous=process.env.DSH_TEST_PREVIOUS_TARBALL?resolve(process.env.DSH_TEST_PREVIOUS_TARBALL):null
  if(!previous)return {skipped:true,reason:'DSH_TEST_PREVIOUS_TARBALL is required for the frozen v0.3 upgrade witness'}
  // No older software touches state from newer cases.
  const formerState=env.DSH_CTX_MOD_HOME;env.DSH_CTX_MOD_HOME=join(lab,'input-unit-migration-state')
  try{
    const former=install(previous,'unicode-former')
    assert.equal(former.version,'0.3.0','use the frozen v0.3.0 installer as the repair source')
    const a=run('inputUnitsSeed','Persist the exact old native tool arguments before upgrading.')
    const events=durable(),call=events.find(e=>e.type==='tool/call'&&e.data.name==='ctx_history'),result=events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===call?.data.callId)
    assert.ok(call?.data.arguments.includes('\ud800')&&call.data.arguments.includes('\udc00')&&result&&!result.data.message.isError&&sample(a,'input-units-echo').length)
    const recover=()=>run('inputUnitsResume','Recover the exact archived native input.',{extra:{readSeq:result.seq}})
    const body=r=>{const s=sample(r,'input-units-original');return s.slice(s.indexOf('\n')+1)}
    assert.ok(body(recover()).includes('high=\ufffd|low=\ufffd'),'old archive must first exhibit the actual lost code units')
    install(tgz,'unicode-upgraded')
    assert.equal(body(recover()),call.data.arguments,'upgrading must repair previously indexed native input from the original DSH event')
    const authoritative=durable().find(e=>e.seq===call.seq)
    assert.deepEqual(authoritative,call,'migration must never rewrite authoritative DSH events')
    return {from:former,to:installed,sourceSeq:call.seq,resultSeq:result.seq,oldLossConfirmed:true,exactRestored:true,originalEventUnchanged:true}
  }finally{env.DSH_CTX_MOD_HOME=formerState}
})

await test('unicodeAlias',()=>{
  const seed=run('unicodeSeed','UTC timestamps are mandatory; record a synthetic exact-text observation and diagnostic.',{ptc:true,commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  assert.ok(sample(seed,'unicode-book').includes('#L'))
  const source=durable().find(e=>e.type==='tool/ptc-dispatch'&&e.data.name==='fixture_echo'&&!e.data.isError)
  assert.ok(source)
  const expected=source.data.content.filter(b=>b.type==='text').map(b=>b.text).join('\n'),raw=JSON.stringify(source.data.content)
  assert.ok(expected.includes('ALIAS_MARKER')&&expected.includes('  spaces  '))
  // Switch to native tools after PTC seeding. This avoids conflating original
  // DSH source bytes with the PTC program's display formatting of a string.
  const resumed=run('unicodeResume','Recover both the raw blocks and exact text of the earlier PTC tool.',{
    commands:['/compact','/ctx-mod json'],extra:{readSeq:source.seq}})
  assert.ok(sample(resumed,'unicode-search').includes('#'+source.seq))
  const body=s=>s.slice(s.indexOf('\n')+1)
  assert.equal(body(sample(resumed,'unicode-raw')),raw,'raw blocks must match the authoritative host event exactly')
  assert.equal(body(sample(resumed,'unicode-text')),expected,'text field must preserve authoritative DSH UTF-16 including isolated surrogates/NUL if present')
  return {originalSeq:source.seq,utf16Length:expected.length,hostPreservedIsolatedHigh:expected.includes('\ud800'),hostPreservedIsolatedLow:expected.includes('\udc00'),nulPreserved:expected.includes('\u0000')}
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

await test('parallelLarge',async()=>{
  const prev=process.env.DSH_TEST_PREVIOUS_TARBALL?resolve(process.env.DSH_TEST_PREVIOUS_TARBALL):null
  env.DSH_CTX_MOD_HOME=join(lab,'parallel-state')
  let former=null
  if(prev)former=install(prev,'parallel-old')
  const seed=run('workerSeed','UTC timestamps are mandatory; gather many observations and book work.',{ptc:true,commands:['/ctx-mod threshold 95%','/ctx-mod fallback off']})
  const before=durable().filter(e=>Number.isSafeInteger(e.seq)),nested=before.filter(e=>e.type==='tool/ptc-dispatch'&&e.data.name==='fixture_echo'&&!e.data.isError)
  assert.ok(before.length>8192&&nested.length===4200&&sample(seed,'worker-book').includes('#L'))
  const aOriginal=nested.find(e=>e.data.arguments.value==='WORKER_ORIGINAL_α: preserve  both  spaces')
  assert.ok(aOriginal)
  let oldAudit=null
  if(prev){
    const old=run('workerResume','Create a real old-format large-session checkpoint.',{ptc:true,commands:['/compact','/ctx-mod json'],extra:{readSeq:aOriginal.seq}})
    oldAudit=status(old).logs.find(x=>x.phase==='success'&&x.hostCompactionId)
    assert.ok(oldAudit&&sample(old,'worker-original').includes('WORKER_ORIGINAL_α'))
    install(tgz,'parallel-upgraded')
    const upgraded=run('migrationLargeReport','Continue the actual large historical Session after package update.',{
      ptc:true,commands:['/ctx-mod json','/ctx-mod threshold 95%','/ctx-mod fallback off'],extra:{readSeq:aOriginal.seq}})
    assert.ok(status(upgraded).logs.some(x=>['success','recovered'].includes(x.phase)&&x.hostCompactionId===oldAudit.hostCompactionId))
    assert.ok(sample(upgraded,'large-migrated-original').includes('WORKER_ORIGINAL_α: preserve  both  spaces'))
    assert.ok(sample(upgraded,'large-migrated-ledger').includes('Timestamp parser')&&sample(upgraded,'large-migrated-book').includes('#L'))
  }
  const sidA=sid;sid=undefined
  const bMarker='CONCURRENT_B_ONLY_β: exact  separate  record'
  writeFileSync(join(work,'parallel-b.log'),bMarker+'\n'+('Independent session B compiler diagnostic fixture.\n'.repeat(900)))
  const bSeed=run('parallelSeed','Collect the separate session B diagnostic.',{ptc:true,commands:['/ctx-mod threshold 95%','/ctx-mod fallback on']})
  const bOriginal=bSeed.rows.find(x=>x.type==='tool/ptc-dispatch'&&x.name==='read'&&x.args?.file_path==='parallel-b.log')
  assert.ok(bOriginal&&sample(bSeed,'parallel-book').includes('#L'))
  const sidB=sid
  const barrierDir=join(work,'peer-barrier');mkdirSync(barrierDir,{recursive:true})
  patch('large',true)
  const [a,b]=await Promise.all([
    parallelRun('workerResume','Compact session A independently and retrieve its archived record.',sidA,{readSeq:aOriginal.seq,otherMarker:'CONCURRENT_B_ONLY_β',barrierDir,peer:'parallelResume'}),
    parallelRun('parallelResume','Compact session B independently and retrieve its archived record.',sidB,{readSeq:bOriginal.seq,otherMarker:'WORKER_ORIGINAL_α',barrierDir,peer:'workerResume'})
  ])
  const worker=a.rows.find(x=>x.kind==='worker-checkpoint')
  assert.ok(worker?.workerThreads>=1&&worker.req&&worker.next)
  assert.ok(sample(a,'worker-original').includes('WORKER_ORIGINAL_α: preserve  both  spaces'))
  assert.ok(sample(b,'parallel-own-original').includes(bMarker))
  assert.ok(sample(a,'parallel-isolation').includes('无匹配')&&sample(b,'parallel-isolation').includes('无匹配'),'zero cross-session history leakage')
  assert.equal(status(a).summaryFallback,false);assert.equal(status(b).summaryFallback,true)
  assert.ok([a,b].every(r=>r.rows.some(e=>e.type==='compaction/end'&&!e.error)))
  assert.equal([...a.rows,...b.rows].filter(e=>e.kind==='request'&&e.purpose!=='conversation').length,0)
  const starts=[a,b].map(r=>r.rows.find(x=>x.type==='compaction/start')?.at),ends=[a,b].map(r=>r.rows.find(x=>x.type==='compaction/end'&&!x.error)?.at)
  const barriers=[a,b].map(r=>r.rows.find(x=>x.kind==='parallel-barrier')?.at),last=[a,b].map(r=>r.rows.at(-1)?.at)
  assert.ok(Math.abs(barriers[0]-barriers[1])<500&&Math.max(...starts)<Math.min(...last),
    'two independently running host processes must execute their native compactions while their peer is also active')
  // Relative scheduler and SQLite admission can serialize short transaction
  // brackets. Report measured overlap honestly instead of inventing/forcing it;
  // the startup barrier and full activity windows prove concurrent host use.
  return {hostEvents:before.length,workerThreads:worker.workerThreads,sessionAOriginal:aOriginal.seq,sessionBOriginal:bOriginal.seq,
    actualCompactionOverlapMs:Math.max(0,Math.min(...ends)-Math.max(...starts)),compactionStartGapMs:Math.abs(starts[0]-starts[1]),
    peerActiveDuringCompaction:true,migrationFrom:former?.version??null,oldAuditPreserved:prev?!!oldAudit:null,isolated:true}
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
if([...cases].some(name=>!results.some(r=>r.case===name)))throw Error('Unknown or unexecuted CASES: '+[...cases].filter(name=>!results.some(r=>r.case===name)).join(','))
if(results.some(r=>!r.pass))process.exitCode=1
