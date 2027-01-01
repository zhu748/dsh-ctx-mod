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
  const installed=JSON.parse(fs.readFileSync(path.join(profile,'package.json')))
  assert.ok(installed.dsh.profile.bundles.includes('dsh-ctx-mod'))
  fs.writeFileSync(path.join(profile,'cordis.patch.yml'),`- id: agent-default-model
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
      name: ${JSON.stringify(pathToFileURL(path.join(checkout,'test/real-dsh/fixture.mjs')).href)}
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
  const notice=button('Continue');await notice.waitFor({state:'visible',timeout:10000}).catch(()=>{})
  if(await notice.isVisible())await notice.click()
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
  await button('Select model').waitFor() // workspace and blank Session are both ready
  for(let retry=0;retry<4 && !await button('CTX 编码').isVisible();retry++){
    const item=page.getByRole('menuitem',{name:/CTX 编码/})
    if(!await item.isVisible())await button('Agent Mode').click()
    await item.click({timeout:3000}).catch(()=>{})
    await button('CTX 编码').waitFor({timeout:1200}).catch(()=>{})
  }
  await button('CTX 编码').waitFor()
  await button('Plugins').click();await button('dsh-ctx-mod').click()
  const panel=page.getByRole('region',{name:'Context compaction'})
  await panel.getByText('ctx-e2e / large',{exact:true}).waitFor()
  const expectText=str=>panel.getByText(str,{exact:true}).first().waitFor()
  await expectText('200,000 tokens');await expectText('160,000 tokens');await expectText('80%')
  const ratio=panel.getByRole('spinbutton',{name:'Automatic trigger (%)'}),save=button('Save ratio')
  await ratio.fill('3');assert.ok(await save.isDisabled(),'invalid ratio must disable Save')
  await ratio.fill('63');await save.click();await expectText('126,000 tokens');await expectText('63%')
  // Reload host status, rather than relying on the input's local value.
  await button('Refresh from host').click();await expectText('126,000 tokens')
  await button('Compact now').click();await button('Confirm').click()
  await panel.getByRole('row',{name:/manual no-change 0 0/}).waitFor()
  assert.match(await panel.getByRole('row',{name:/manual no-change 0 0/}).innerText(), /没有可安全替换.*保留当前上下文/)
  await panel.getByRole('row',{name:/manual start 0/}).waitFor()
  const db=new (require('node:sqlite').DatabaseSync)(path.join(env.DSH_CTX_MOD_HOME,'state.sqlite'),{readOnly:true})
  const saved=db.prepare('SELECT event FROM audit ORDER BY id DESC LIMIT 2').all().map(row=>JSON.parse(row.event))
  db.close()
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
  await panel.screenshot({path:path.join(lab,'web-panel.png')})
  // Create a real user/assistant exchange without a ledger. Manual compaction
  // must reject deterministically, and the panel must refresh the failure log
  // without a second click. This also creates a non-blank persisted CTX Session.
  await page.getByRole('treeitem',{name:'New Session',exact:true}).click()
  const synthetic='Panel integration fixture; please retain confirmed requirements. '+Array.from({length:350},(_,n)=>'line '+n+' Synthetic trace of a completed review.').join(' ')
  await page.locator('[contenteditable][role=textbox]').fill(synthetic)
  await button('Send message').click();await page.getByText('OK',{exact:true}).last().waitFor()
  await button('Plugins').click();await button('dsh-ctx-mod').click();await expectText('63%')
  await button('Compact now').click();await button('Confirm').click()
  await panel.getByRole('row',{name:/manual failure/}).first().waitFor()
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
  await peer.close()
  await button('Refresh from host').click();await expectText('64%')
  assert.ok(!events().some(e=>e.type==='command/run'&&e.data.name==='ctx-mod'&&e.data.args==='json'))
  const result={host:exec(process.execPath,[bin,'--version']).trim(),node:process.version,
    platform:process.platform,arch:process.arch,browser:browser.version(),
    mode:'real DSH Web + Chromium, in-process scripted model; no external provider',
    invalidRatioRejected:true,hostAuditMatched:true,noReadCommandPollution:true,fallbackConfirmControls:true,immediateFailureLog:true,concurrentClientCas:true,ratioBefore:0.8,ratioAfter:0.63,window:200000,thresholdBefore:160000,thresholdAfter:126000,
    manual:{phase:'no-change',before:0,after:0,reason:saved[0].reason}}
  fs.writeFileSync(path.join(lab,'web-evidence.json'),JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify(result,null,2),'\nDiscardable evidence:',lab)
})().catch(async e=>{if(page)console.error((await page.locator('body').ariaSnapshot().catch(()=>'' )).slice(-3000));console.error(String(e?.message || e).replace(/token=[^\s]+/g,'token=[redacted]'));process.exitCode=1})
  .finally(async()=>{try{if(browser)await browser.close()}finally{if(host)host.kill('SIGTERM')}})
