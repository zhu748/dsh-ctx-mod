/* Optional acceptance test. Drives a disposable official DSH Web host using
 * Playwright. The test-only model is in-process; never sign into a provider.
 * Requires DSH_CLI_BIN and installed playwright; CHROMIUM_BIN is optional.
 * Set DSH_TEST_TARBALL to test an already-built tarball.
 */
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const {spawn, spawnSync} = require('node:child_process'), {pathToFileURL} = require('node:url')
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const checkout = path.resolve(__dirname,'../..')
const bin = fs.realpathSync(process.env.DSH_CLI_BIN || path.join(checkout,'node_modules/@deepseek-ai/dsh/lib/bin.js'))
const lab = fs.mkdtempSync(path.join(os.tmpdir(),'dsh-ctx-web-'))
const home=path.join(lab,'dsh-home'),profile=path.join(home,'profiles','web'),work=path.join(lab,'work')
for(const d of [profile,work,path.join(lab,'home')])fs.mkdirSync(d,{recursive:true})
const env = {...process.env,HOME:path.join(lab,'home'),DSH_HOME:home,DSH_CTX_MOD_HOME:path.join(lab,'state'),
  DSH_AGENTS_HOME:path.join(lab,'agents'),DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'',
  E2E_DSH_BIN:bin,E2E_PLAN:JSON.stringify({phase:'smoke'}),E2E_TRACE:path.join(lab,'fixture.jsonl')}
for(const k of ['XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','XDG_RUNTIME_DIR','PNPM_HOME']){
  env[k]=path.join(lab,k);fs.mkdirSync(env[k],{mode:0o700})
}
for (const k of Object.keys(env)) if (/^(DSH_DEFAULT|DSH_USER|DSH_PROFILE|DSH_MODEL|DSH_PROVIDER|DSH_SETTINGS)/.test(k)) delete env[k]
function exec(cmd,args,cwd=work) {
  const r=spawnSync(cmd,args,{env,cwd,timeout:180000,maxBuffer:16*1024*1024,encoding:'utf8'})
  if(r.error || r.status!==0)throw Error(cmd+' failed: '+(r.error || r.status)+'\n'+(r.stderr||'').slice(-2500))
  return r.stdout
}
async function listenPort(){
  const server=require('node:net').createServer()
  await new Promise((ok,no)=>server.on('error',no).listen(0,'127.0.0.1',ok))
  const port=server.address().port;await new Promise(ok=>server.close(ok));return port
}
let host,browser,page
;(async()=>{
  const tgz=process.env.DSH_TEST_TARBALL || path.join(lab,JSON.parse(exec('npm',['pack','--json','--pack-destination',lab],checkout))[0].filename)
  exec(process.execPath,[bin,'plugin','--profile','web','add',path.resolve(tgz)])
  const {verifyInstalledPayload}=await import('../real-dsh/installed-payload.mjs')
  const verifiedPackageFiles=verifyInstalledPayload(tgz,path.join(profile,'node_modules','dsh-ctx-mod'))
  const installed=JSON.parse(fs.readFileSync(path.join(profile,'package.json')))
  assert.ok(installed.dsh.profile.bundles.includes('dsh-ctx-mod'))
  let fixturePatch=''
  if(process.env.DSH_WEB_HANDOFF_TEST==='1'){
    // DSH's nested file sandbox hides /tmp outside the selected workspace.
    // Stage the unchanged published PTC worker, as in regressions.mjs.
    const worker=path.join(work,'official-ptc-worker.mjs'),{createRequire}=require('node:module')
    fs.copyFileSync(createRequire(bin).resolve('@deepseek-ai/dsh-ptc-runtime-node/process'),worker)
    fixturePatch='- id: ptc-runtime\n  config:\n    launch:\n      kind: node-script\n      executable: '+JSON.stringify(process.execPath)+'\n      bootstrapPath: '+JSON.stringify(worker)+'\n'
  }
  fs.writeFileSync(path.join(profile,'cordis.patch.yml'),`${fixturePatch}- id: agent-default-model
  config:
    provider: ctx-e2e
    model: large
- id: llm-deepseek
  disabled: true
- id: session-title-llm
  disabled: true
- id: session-persistence-jsonl
  config:
    root: ${JSON.stringify(path.join(home,'sessions'))}
    compression: none
- insert:
    - id: panel-local-fixture
      name: ${JSON.stringify(pathToFileURL(path.join(checkout,process.env.DSH_WEB_HANDOFF_TEST==='1'?'test/panel/handoff-fixture.mjs':'test/real-dsh/fixture.mjs')).href)}
`)
  const port=await listenPort()
  host=spawn(process.execPath,[bin,'web','--port',String(port),'--no-open'],{env,cwd:work,stdio:['ignore','pipe','pipe']})
  const url=await new Promise((ok,no)=>{
    let tail=''
    // Use DSH's local token only in this browser. Do not print/save it.
    const deadline=setTimeout(()=>no(Error('DSH Web did not start')),90000)
    const read=chunk=>{tail=(tail+chunk).slice(-8192);const m=tail.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/);if(m){clearTimeout(deadline);ok(m[1])}}
    host.stdout.on('data',read);host.stderr.on('data',read);host.once('close',code=>{clearTimeout(deadline);no(Error('Web exited: '+code))})
  })
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{}),
    args:['--disable-dev-shm-usage']})
  page=await browser.newPage({locale:'en-US',viewport:{width:1440,height:900}})
  page.setDefaultTimeout(20000)
  const button=name=>page.getByRole('button',{name,exact:true}).first()
  await page.goto(url,{waitUntil:'domcontentloaded'})
  // This is a new browser context: the notice can mount *after* the workspace
  // button on a busy CI runner. Do not race its overlay with a background click.
  const notice=button('Continue');await notice.waitFor({state:'visible',timeout:60000});await notice.click()
  await button('Choose workspace').click()
  // If a default workspace exists this opens a menu before the directory picker.
  const choose = page.getByRole('dialog',{name:'Select folder'})
  if(!await choose.isVisible()){
    const add=page.getByText(/choose (another )?folder|open (a )?folder|add workspace/i).last()
    await add.click({timeout:5000}).catch(()=>{})
  }
  await button('Edit path').click()
  const input=page.getByRole('textbox',{name:'Edit path'});await input.fill(work);await input.press('Enter')
  await button('Open').click()
  await page.getByRole('button',{name:/^Select model/}).first().waitFor() // workspace and blank Session are both ready
  for(let retry=0;retry<4 && !await button('CTX 编码').isVisible();retry++){
    const item=page.getByRole('menuitem',{name:/CTX 编码/})
    if(!await item.isVisible())await button('Agent Mode').click()
    await item.click({timeout:3000}).catch(()=>{})
    await button('CTX 编码').waitFor({timeout:1200}).catch(()=>{})
  }
  await button('CTX 编码').waitFor()
  if(process.env.DSH_WEB_HANDOFF_TEST==='1'){
    await require('./handoff-e2e.cjs').verify({page,browser,button,lab,home,work,env,verifiedPackageFiles,hostVersion:exec(process.execPath,[bin,'--version']).trim()})
    return
  }
  await button('Plugins').click();await button('dsh-ctx-mod').click()
  const panel=page.getByRole('region',{name:'Context compaction'})
  await panel.getByText('ctx-e2e / large',{exact:true}).waitFor()
  const expectText=str=>panel.getByText(str,{exact:true}).first().waitFor()
  await expectText('200,000 tokens');await expectText('80,000 tokens');await expectText('40%')
  const counter=k=>panel.locator('dt').filter({hasText:new RegExp('^'+k+'$')}).locator('..').locator('dd').innerText()
  assert.equal(await counter('Current window'),'1')
  assert.equal(await counter('Settled model requests since last switch'),'0')
  assert.equal(await counter('Window switches in the last hour'),'0')
  assert.equal(await counter('Active tasks'),'0')
  const ratio=panel.getByRole('spinbutton',{name:'Automatic trigger (%)'}),save=button('Save ratio')
  assert.equal(await ratio.inputValue(),'40');await ratio.fill('3');assert.ok(await save.isDisabled(),'invalid ratio must disable Save')
  await ratio.fill('63');await save.click();await expectText('126,000 tokens');await expectText('63%')
  // Reload host status, rather than relying on the input's local value.
  await button('Refresh from host').click();await expectText('126,000 tokens')
  await button('Compact now').click();await button('Confirm').click()
  const noChange=panel.getByRole('row').filter({hasText:/manual.*no-change.*Before.*0.*After.*0/s}).first()
  await noChange.waitFor()
  assert.match(await noChange.innerText(), /没有可安全替换.*保留当前上下文/)
  await panel.getByRole('row').filter({hasText:/manual.*start.*Before.*0/s}).first().waitFor()
  const db=new (require('node:sqlite').DatabaseSync)(path.join(env.DSH_CTX_MOD_HOME,'state.sqlite'),{readOnly:true})
  let saved
  try{db.exec('PRAGMA busy_timeout=5000');saved=db.prepare('SELECT event FROM audit ORDER BY id DESC LIMIT 2').all().map(row=>JSON.parse(row.event))}
  finally{db.close()}
  assert.deepEqual(saved.map(e=>[e.trigger,e.phase,e.thresholdTokens,e.before]),[['manual','no-change',126000,0],['manual','start',126000,0]])
  assert.equal(saved[0].after,0);assert.equal(saved[0].surfaceChanged,false)
  // Native read-only panel should not write /ctx-mod json into the chat.
  const logPath=fs.readdirSync(path.join(home,'sessions'),{recursive:true}).find(x=>x.endsWith('session.v4.jsonl'))
  assert.ok(logPath,'host session log exists')
  const events=()=>fs.readFileSync(path.join(home,'sessions',logPath),'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x))
  assert.ok(!events().some(e=>e.type==='command/run'&&e.data.name==='ctx-mod'&&e.data.args==='json'))
  // Explicit enable is per Session, disabled immediately here without any
  // model summary request. Only authenticated control commands are used.
  await button('Allow model fallback').click()
  await page.getByText(/Enable model-summary fallback only for this Session/).waitFor()
  await button('Confirm').click()
  await panel.getByText(/On for this Session only/).waitFor()
  await button('Disable model fallback').click()
  await panel.getByText(/Off for this Session/).waitFor()
  // Generate enough *real* audit events on this blank Session to page beyond
  // the original last-20 display. Read-only page fetches cannot create writes.
  for(let i=0;i<10;i++){
    await button('Compact now').click();await button('Confirm').click()
    await button('Compact now').waitFor()
  }
  await button('Older events').waitFor()
  await button('Older events').click();await expectText('Audit page 2')
  const downloadButton=button('Download displayed audit events')
  await downloadButton.click();await panel.getByText(/Review before sharing/).waitFor()
  const downloading=page.waitForEvent('download');await button('Download').click()
  const download=await downloading, exported=path.join(lab,'audit-page.json');await download.saveAs(exported)
  const exportedPage=JSON.parse(fs.readFileSync(exported,'utf8'))
  assert.equal(exportedPage.format,'dsh-ctx-mod/audit-page-v1')
  assert.ok(exportedPage.rows.length>0&&exportedPage.rows.length<20)
  assert.ok(exportedPage.rows.every((e,i,a)=>Number.isSafeInteger(e.auditId)&&(!i||a[i-1].auditId>e.auditId)))
  const auditDb=new (require('node:sqlite').DatabaseSync)(path.join(env.DSH_CTX_MOD_HOME,'state.sqlite'),{readOnly:true})
  try{auditDb.exec('PRAGMA busy_timeout=5000');assert.deepEqual(exportedPage.rows.map(e=>e.auditId),auditDb.prepare('SELECT id FROM audit ORDER BY id DESC LIMIT 20 OFFSET 20').all().map(e=>e.id))}
  finally{auditDb.close()}
  await button('Latest events').click();await button('Older events').waitFor()
  // Capture the actual viewport, not the scrollable region's oversized box.
  await panel.getByRole('heading',{name:'Context compaction',exact:true}).scrollIntoViewIfNeeded()
  await page.screenshot({path:path.join(lab,'web-panel.png')})
  await panel.getByRole('heading',{name:'Recent compactions',exact:true}).scrollIntoViewIfNeeded()
  await page.screenshot({path:path.join(lab,'web-audit.png')})
  // Create a real user/assistant exchange without a ledger. Manual compaction
  // must reject deterministically, and the panel must refresh the failure log
  // without a second click. This also creates a non-blank persisted CTX Session.
  await page.getByRole('treeitem',{name:'New Session',exact:true}).click()
  const synthetic='Panel integration fixture; please retain confirmed requirements. '+Array.from({length:350},(_,n)=>'line '+n+' Synthetic trace of a completed review.').join(' ')
  await page.locator('[contenteditable][role=textbox]').fill(synthetic)
  await button('Send message').click();await page.getByText('OK',{exact:true}).last().waitFor()
  await button('Plugins').click();await button('dsh-ctx-mod').click();await expectText('63%')
  await button('Compact now').click();await button('Confirm').click()
  await panel.getByRole('row').filter({hasText:/manual.*failure/s}).first().waitFor()
  const refusal=panel.getByRole('alert').filter({hasText:/Operation failed/})
  await refusal.waitFor()

  // A second genuine browser connection reads the same old accepted ratio.
  // Its unsaved draft should not be overwritten by a timer. If A changes the
  // ratio first, B's CAS fails and immediately reads the actual 64%.
  const peer=await browser.newPage({locale:'en-US',viewport:{width:1440,height:900}})
  peer.setDefaultTimeout(20000)
  const pb=name=>peer.getByRole('button',{name,exact:true}).first()
  await peer.goto(url,{waitUntil:'domcontentloaded'})
  const pnotice=pb('Continue');await pnotice.waitFor({state:'visible',timeout:4000}).catch(()=>{})
  if(await pnotice.isVisible())await pnotice.click()
  await peer.getByRole('treeitem',{name:/Panel integration fixture/}).click()
  await pb('Plugins').click();await pb('dsh-ctx-mod').click()
  const peerPanel=peer.getByRole('region',{name:'Context compaction'})
  await peerPanel.getByText('63%',{exact:true}).waitFor()
  await peerPanel.getByRole('spinbutton',{name:'Automatic trigger (%)'}).fill('61')
  await ratio.fill('64');await save.click();await expectText('64%')
  await pb('Save ratio').click()
  await peerPanel.getByRole('alert').filter({hasText:/设置在另一客户端已改变/}).waitFor()
  await peerPanel.getByText('64%',{exact:true}).waitFor()
  assert.equal(await peerPanel.getByRole('spinbutton',{name:'Automatic trigger (%)'}).inputValue(),'64')
  // A confirms with fallback visibly OFF; peer enables it afterwards. The
  // stale human confirmation MUST never become consent for a model request.
  await button('Compact now').click();await panel.getByText('Compact this Session now?',{exact:true}).waitFor()
  assert.ok(!await panel.getByText(/manual compaction may incur model charges/).isVisible())
  await pb('Allow model fallback').click();await pb('Confirm').click()
  await peerPanel.getByText(/On for this Session only/).waitFor()
  await button('Confirm').click()
  await panel.getByRole('alert').filter({hasText:/Operation failed/}).waitFor()
  await panel.getByText(/On for this Session only/).waitFor()
  assert.ok(!fs.readFileSync(env.E2E_TRACE,'utf8').trim().split('\n').map(JSON.parse).some(e=>e.kind==='stream'&&e.purpose==='compaction'))
  await button('Disable model fallback').click();await panel.getByText(/Off for this Session/).waitFor()
  // Peer leaves settings and changes the same Session's model via DSH's own
  // picker; A's open panel must refresh from native model selection projection.
  await peer.getByRole('treeitem',{name:/Panel integration fixture/}).click()
  async function pickModel(name){
    await peer.getByRole('button',{name:/^Select model/}).first().click()
    let option=peer.getByRole('menuitemradio',{name,exact:true})
    if(!await option.isVisible()){
      const drill=peer.getByRole('menuitem',{name:/^Model/}).first()
      if(await drill.isVisible())await drill.click()
    }
    await option.click()
  }
  await ratio.fill('69')
  await pickModel('small')
  await expectText('ctx-e2e / small');await expectText('100,000 tokens');await expectText('64,000 tokens')
  assert.equal(await ratio.inputValue(),'69','native peer model change preserves an unsaved draft')
  await pb('Plugins').click();await pb('dsh-ctx-mod').click()
  await peerPanel.getByText('64%',{exact:true}).waitFor()
  await peerPanel.getByRole('spinbutton',{name:'Automatic trigger (%)'}).fill('65')
  await pb('Save ratio').click();await peerPanel.getByText('65%',{exact:true}).waitFor()
  await peer.getByRole('treeitem',{name:/Panel integration fixture/}).click()
  await pickModel('large')
  await expectText('ctx-e2e / large');await expectText('200,000 tokens');await expectText('130,000 tokens')
  await panel.getByText(/Another client changed the ratio while you were editing/).waitFor()
  assert.equal(await ratio.inputValue(),'69');assert.ok(await save.isDisabled())
  await button('Refresh from host').click();await panel.getByText(/Another client changed/).waitFor({state:'hidden'})
  assert.equal(await ratio.inputValue(),'65')
  await ratio.fill('64');await save.click();await expectText('128,000 tokens')
  await peer.close()
  await button('Refresh from host').click();await expectText('64%')
  const survivor=await panel.locator('select').inputValue()
  // An explicitly confirmed native host deletion cleans precisely the deleted
  // Session's live archive and audit. The real prior Session remains usable.
  await page.getByRole('treeitem',{name:/Panel integration fixture/}).click()
  const create=page.getByRole('button',{name:/^(New session in |New session$)/i}).first()
  if(await create.isVisible())await create.click();else await page.keyboard.press('Control+n')
  await page.getByRole('treeitem',{name:'New Session',exact:true}).waitFor()
  for(let retry=0;retry<4 && !await button('CTX 编码').isVisible();retry++){
    const item=page.getByRole('menuitem',{name:/CTX 编码/})
    if(!await item.isVisible())await button('Agent Mode').click()
    await item.click({timeout:3000}).catch(()=>{});await button('CTX 编码').waitFor({timeout:1200}).catch(()=>{})
  }
  await button('CTX 编码').waitFor()
  await page.locator('[contenteditable][role=textbox]').fill('Temporary cleanup fixture; synthetic only.')
  await button('Send message').click();await page.getByText('OK',{exact:true}).last().waitFor()
  await button('Plugins').click();await button('dsh-ctx-mod').click();await expectText('64%')
  const deleted=await panel.locator('select').inputValue();assert.notEqual(deleted,survivor)
  await button('Compact now').click();await button('Confirm').click()
  await panel.getByRole('row').filter({hasText:/manual.*(?:failure|no-change)/s}).first().waitFor()
  const counts=sid=>{
    const sql=new (require('node:sqlite').DatabaseSync)(path.join(env.DSH_CTX_MOD_HOME,'state.sqlite'),{readOnly:true})
    // The test opens an independent observer while the host deletes this
    // Session. Wait briefly for the native SQLite writer's transaction.
    try{sql.exec('PRAGMA busy_timeout=5000');return {history:sql.prepare('SELECT count(*) n FROM history WHERE sid=?').get(sid).n,
      audit:sql.prepare('SELECT count(*) n FROM audit WHERE sid=?').get(sid).n,
      tombstone:sql.prepare('SELECT count(*) n FROM tombstone WHERE sid=?').get(sid).n}}finally{sql.close()}
  }
  assert.ok(counts(deleted).history>0&&counts(deleted).audit>0)
  const savedSurvivor=counts(survivor);assert.ok(savedSurvivor.history>0&&savedSurvivor.audit>0)
  await page.getByRole('treeitem',{name:/Temporary cleanup fixture/}).click({button:'right'})
  await page.getByRole('menuitem',{name:'Delete',exact:true}).click()
  const deletion=page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({hasText:/Delete this session/})
  await deletion.waitFor();await deletion.getByRole('button',{name:'Delete',exact:true}).click()
  // Host notification is asynchronous; wait for its durable SQLite tombstone.
  const deadline=Date.now()+15000
  while(!counts(deleted).tombstone&&Date.now()<deadline)await new Promise(ok=>setTimeout(ok,100))
  assert.deepEqual(counts(deleted),{history:0,audit:0,tombstone:1})
  assert.deepEqual(counts(survivor),savedSurvivor)
  await page.getByRole('treeitem',{name:/Panel integration fixture/}).click();await page.getByText('OK',{exact:true}).first().waitFor()
  assert.ok(!events().some(e=>e.type==='command/run'&&e.data.name==='ctx-mod'&&e.data.args==='json'))
  // A fresh browser context selects zh-CN through the native locale service.
  // Inspect the same real Session via its labelled control, not a fixture DOM.
  const chinese=await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:820}})
  try {
    await chinese.goto(url,{waitUntil:'domcontentloaded'})
    const cb=label=>chinese.getByRole('button',{name:label,exact:true}).first()
    const start=cb('继续');await start.waitFor({state:'visible',timeout:4000}).catch(()=>{})
    if(await start.isVisible())await start.click()
    await chinese.getByRole('treeitem',{name:/Panel integration fixture/}).click()
    await cb('插件').click();await cb('dsh-ctx-mod').click()
    const zh=chinese.getByRole('region',{name:'上下文压缩'})
    await zh.getByText('64%',{exact:true}).waitFor()
    assert.equal(await zh.getByRole('spinbutton',{name:'自动压缩比例（%）'}).inputValue(),'64')
    await zh.getByRole('heading',{name:'最近的压缩记录'}).waitFor()
    await zh.getByRole('button',{name:'立即压缩'}).click()
    await zh.getByText('确认立即压缩此会话？',{exact:true}).waitFor()
    await zh.getByRole('button',{name:'取消'}).click()
  }finally{await chinese.close()}
  const result={verifiedPackageFiles,host:exec(process.execPath,[bin,'--version']).trim(),node:process.version,
    platform:process.platform,arch:process.arch,browser:browser.version(),
    mode:'real DSH Web + Chromium, in-process scripted model; no external provider',
    chineseNativeLabelsAndConfirm:true,nativeWindowCooldownAndActiveTaskCounters:true,invalidRatioRejected:true,hostAuditMatched:true,noReadCommandPollution:true,fallbackConfirmControls:true,immediateFailureLog:true,concurrentClientCas:true,manualFallbackConsentRaceRejected:true,realModelPickerUpdatesOpenPanel:true,modelSwitchPreservesDraftAndConcurrentConflict:true,stableAuditPagingAndLocalDownload:true,nativeDeletionOnlyTarget:true,ratioBefore:0.4,ratioAfter:0.63,window:200000,thresholdBefore:80000,thresholdAfter:126000,
    manual:{phase:'no-change',before:0,after:0,reason:saved[0].reason}}
  fs.writeFileSync(path.join(lab,'web-evidence.json'),JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify(result,null,2),'\nDiscardable evidence:',lab)
})().catch(async e=>{if(page){const aria=await page.locator('body').ariaSnapshot().catch(()=>'');console.error(aria.slice(0,4000)+'\n…\n'+aria.slice(-3000))};console.error(String(e?.message || e).replace(/token=[^\s]+/g,'token=[redacted]'));process.exitCode=1})
  .finally(async()=>{try{if(browser)await browser.close()}finally{if(host)host.kill('SIGTERM')}})
