/* Optional Web uninstall/reinstall acceptance. Run web-e2e.cjs first and
 * pass ONLY its printed disposable lab. This script deliberately refuses
 * other directories so it cannot operate on a user's ordinary DSH_HOME.
 */
'use strict'
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),os=require('node:os'),assert=require('node:assert/strict')
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright')
if(!process.env.DSH_WEB_EVIDENCE_LAB||!process.env.DSH_CLI_BIN)throw Error('Set DSH_WEB_EVIDENCE_LAB to the temporary lab from web-e2e.cjs and DSH_CLI_BIN')
const lab=fs.realpathSync(process.env.DSH_WEB_EVIDENCE_LAB),tmp=fs.realpathSync(os.tmpdir())
assert.equal(path.dirname(lab),tmp)
assert.match(path.basename(lab),/^dsh-ctx-web-[A-Za-z0-9]+$/)
const safeDir=rel=>{
 const dir=path.join(lab,rel)
 assert.equal(fs.realpathSync(dir),dir);assert.ok(fs.statSync(dir).isDirectory())
 return dir
}
const home=safeDir('dsh-home'),profile=safeDir('dsh-home/profiles/web'), work=safeDir('work')
assert.ok(JSON.parse(fs.readFileSync(path.join(lab,'web-evidence.json'),'utf8')).concurrentClientCas,'Use the successful disposable integrated Web acceptance lab')
const bin=fs.realpathSync(process.env.DSH_CLI_BIN),state=safeDir('state')
const manifest=()=>JSON.parse(fs.readFileSync(path.join(profile,'package.json'),'utf8'))
const original=manifest();assert.ok(original.dsh.profile.bundles.includes('dsh-ctx-mod'))
const spec=original.dependencies['dsh-ctx-mod'];assert.ok(spec.startsWith('file:'))
const previousTgz=path.resolve(profile,spec.slice(5));assert.ok(fs.statSync(previousTgz).isFile());assert.match(previousTgz,/\.tgz$/)
const tgz=process.env.DSH_WEB_UPGRADE_TARBALL?fs.realpathSync(process.env.DSH_WEB_UPGRADE_TARBALL):previousTgz
assert.ok(fs.statSync(tgz).isFile());assert.match(tgz,/\.tgz$/)
const upgrading=tgz!==previousTgz
function readRatio(){const db=new (require('node:sqlite').DatabaseSync)(path.join(state,'state.sqlite'),{readOnly:true});try{db.exec('PRAGMA busy_timeout=5000');return db.prepare('SELECT ratio FROM prefs WHERE singleton=1').get().ratio}finally{db.close()}}

const env={...process.env,HOME:safeDir('home'),DSH_HOME:home,DSH_CTX_MOD_HOME:state,DSH_AGENTS_HOME:path.join(lab,'agents'),
 DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'',E2E_PLAN:'{"phase":"smoke"}',
 E2E_TRACE:path.join(lab,'recovery-fixture.jsonl'),E2E_DSH_BIN:bin}
for(const k of ['XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','XDG_RUNTIME_DIR','PNPM_HOME'])env[k]=safeDir(k)
for(const k of Object.keys(env))if(/^(DSH_DEFAULT|DSH_USER|DSH_PROFILE|DSH_MODEL|DSH_PROVIDER|DSH_SETTINGS)/.test(k))delete env[k]
const plugin=(...args)=>{
 const r=cp.spawnSync(process.execPath,[bin,'plugin','--profile','web',...args],{env,cwd:work,encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024})
 assert.equal(r.status,0,r.stderr)
}
const listenPort=async()=>{
 const server=require('node:net').createServer()
 await new Promise((ok,no)=>server.on('error',no).listen(0,'127.0.0.1',ok))
 const port=server.address().port;await new Promise(ok=>server.close(ok));return port
}
async function withWeb(fn){
 const port=await listenPort()
 const host=cp.spawn(process.execPath,[bin,'web','--port',String(port),'--no-open'],{env,cwd:work,stdio:['ignore','pipe','pipe']})
 let browser
 try {
   const url=await new Promise((ok,no)=>{
     let tail='';const timer=setTimeout(()=>no(Error('DSH Web startup timeout')),90000)
     const read=v=>{tail=(tail+v).slice(-8192);const m=tail.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/);if(m){clearTimeout(timer);ok(m[1])}}
     host.stdout.on('data',read);host.stderr.on('data',read);host.once('close',n=>{clearTimeout(timer);no(Error('Host exited '+n))})
   })
   browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{}),args:['--disable-dev-shm-usage']})
   const page=await browser.newPage({locale:'en-US',viewport:{width:1400,height:900}})
   await page.goto(url,{waitUntil:'domcontentloaded'})
   const btn=n=>page.getByRole('button',{name:n,exact:true}).first(),notice=btn('Continue')
   await notice.waitFor({state:'visible',timeout:4000}).catch(()=>{});if(await notice.isVisible())await notice.click()
   await page.getByRole('treeitem',{name:/Panel integration fixture/}).click()
   await page.getByText('OK',{exact:true}).first().waitFor()
   await fn(page,btn)
 } finally {
   try{if(browser)await browser.close()}finally{
      if(host.exitCode===null){
       host.kill('SIGTERM')
       await new Promise(ok=>{const timer=setTimeout(()=>{host.kill('SIGKILL');ok()},10000);host.once('close',()=>{clearTimeout(timer);ok()})})
      }
   }
 }
}
;(async()=>{
 const {verifyInstalledPayload}=await import('../real-dsh/installed-payload.mjs')
 const installed=path.join(profile,'node_modules','dsh-ctx-mod')
 const oldFiles=verifyInstalledPayload(previousTgz,installed)
 let upgradeVerified=false,backupRestoreVerified=false,backup,oldRatio,oldAudit
 const readAudit=()=>{
   const db=new (require('node:sqlite').DatabaseSync)(path.join(state,'state.sqlite'),{readOnly:true})
   try{db.exec('PRAGMA busy_timeout=5000');return db.prepare('SELECT id,sid,event FROM audit ORDER BY id').all()}finally{db.close()}
 }
 if(upgrading){
   oldRatio=readRatio();oldAudit=readAudit();assert.ok(oldAudit.length>0)
   backup=fs.mkdtempSync(path.join(lab,'cold-backup-'))
   for(const [source,name] of [[home,'home'],[state,'state']])fs.cpSync(source,path.join(backup,name),{recursive:true,verbatimSymlinks:true})
   // Same semver and basename are not a version witness. Remove using the
   // native manager, then add an immutable tarball at a new absolute path.
   plugin('remove','dsh-ctx-mod')
   // Update only this previously validated *disposable* Web lab. Confirm old
   // history and persisted settings after the new version loads, before its
   // ordinary uninstall/same-version reinstall test.
   plugin('add',tgz)
   assert.equal(fs.realpathSync(path.resolve(profile,manifest().dependencies['dsh-ctx-mod'].slice(5))),tgz)
   verifyInstalledPayload(tgz,installed)
   assert.deepEqual(readAudit(),oldAudit)
   await withWeb(async(page,btn)=>{
     await btn('Plugins').click();await btn('dsh-ctx-mod').click()
     const panel=page.getByRole('region',{name:'Context compaction'})
     await panel.getByText((100*oldRatio).toLocaleString('en-US',{maximumFractionDigits:12})+'%',{exact:true}).first().waitFor()
     await page.getByRole('treeitem',{name:/Panel integration fixture/}).click()
     const prior=await page.getByText('OK',{exact:true}).count()
     await page.locator('[contenteditable][role=textbox]').fill('Synthetic continuation after plugin upgrade')
     await btn('Send message').click();await page.getByText('OK',{exact:true}).nth(prior).waitFor()
   })
   assert.equal(readRatio(),oldRatio);upgradeVerified=true
 }
 plugin('remove','dsh-ctx-mod')
 assert.ok(!manifest().dsh.profile.bundles.includes('dsh-ctx-mod'));assert.ok(fs.existsSync(path.join(state,'state.sqlite')))
 try{
   await withWeb(async(page,btn)=>{
     await page.locator('[contenteditable][role=textbox]').fill('Synthetic continuation after uninstall')
     await btn('Send message').click()
     await page.getByRole('alert').filter({hasText:/Unknown agent preset: ctx-mod/}).waitFor()
   })
 }finally{
   // Even a rejected test must restore the disposable profile's dependency.
   plugin('add',tgz)
 }
 assert.ok(manifest().dsh.profile.bundles.includes('dsh-ctx-mod'))
 const newFiles=verifyInstalledPayload(tgz,installed)
 await withWeb(async(page,btn)=>{
   const prior=await page.getByText('OK',{exact:true}).count()
   await page.locator('[contenteditable][role=textbox]').fill('Synthetic continuation after reinstall')
   await btn('Send message').click()
   await page.getByText('OK',{exact:true}).nth(prior).waitFor()
 })
 if(upgrading){
   // Rehearse an actual rollback while every synthetic host is stopped.
   // Keep the new installation intact. Restore the cold backup to its
   // original paths (the host fixture's store paths are absolute), start only
   // that old build with its old data, then put the upgraded copy back.
   const saved=fs.mkdtempSync(path.join(lab,'upgraded-'))
   const roots=[[home,'home'],[state,'state']]
   for(const [live,name] of roots)fs.renameSync(live,path.join(saved,name))
   try{
     for(const [live,name] of roots)fs.cpSync(path.join(backup,name),live,{recursive:true,verbatimSymlinks:true})
     verifyInstalledPayload(previousTgz,installed)
     assert.equal(readRatio(),oldRatio);assert.deepEqual(readAudit(),oldAudit)
     await withWeb(async(page,btn)=>{
       const prior=await page.getByText('OK',{exact:true}).count()
       await page.locator('[contenteditable][role=textbox]').fill('Synthetic continuation from stopped pre-upgrade backup')
       await btn('Send message').click();await page.getByText('OK',{exact:true}).nth(prior).waitFor()
     })
     backupRestoreVerified=true
   }finally{
     for(const [live,name] of roots){
       if(fs.existsSync(live))fs.renameSync(live,path.join(backup,'restored-'+name))
       fs.renameSync(path.join(saved,name),live)
     }
   }
   verifyInstalledPayload(tgz,installed)
 }
 const value={verifiedInstalledPackageFiles:newFiles,previousPackageFiles:oldFiles,uninstallBlockedHistoricalResume:true,historyAndSidecarRetained:true,samePackageReinstallRestoresSameSession:true,...(upgrading?{previousPackageUpgradePreservesRatioAndSameSession:upgradeVerified,preUpgradeAuditRowsRetained:oldAudit.length,stoppedBackupRestoresOldPackageAndSameSession:backupRestoreVerified}:{}),provider:'local scripted model'}
 fs.writeFileSync(path.join(lab,'web-recovery-evidence.json'),JSON.stringify(value,null,2)+'\n')
 console.log(JSON.stringify(value,null,2))
})().catch(e=>{console.error(String(e?.message||e).replace(/token=[^\s]+/g,'token=[redacted]'));process.exitCode=1})
