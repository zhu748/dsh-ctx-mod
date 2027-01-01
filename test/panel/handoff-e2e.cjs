// Run: same official CLI/Chromium environment as web-e2e.cjs.
// Separate mode reuses the installation, real Web session and CTX preset setup.
'use strict'
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {createHash}=require('node:crypto')
if(require.main===module){process.env.DSH_WEB_HANDOFF_TEST='1';require('./web-e2e.cjs')}
exports.verify=async({page,browser,button,lab,home,work,env,verifiedPackageFiles,hostVersion})=>{
  const panel=page.getByRole('region',{name:'Context compaction'})
  const fields=key=>panel.locator('dt').filter({hasText:new RegExp('^'+key+'$')}).locator('..').locator('dd')
  const openPanel=async()=>{await button('Plugins').click();await button('dsh-ctx-mod').click();await fields('Applied ratio').waitFor()}
  const chat=()=>page.getByRole('treeitem',{name:/WEB_AUTO/}).first().click()
  const ratio=async(n)=>{
    const input=panel.getByRole('spinbutton',{name:'Automatic trigger (%)'});await input.fill(String(n))
    if(await button('Save ratio').isEnabled())await button('Save ratio').click()
    await panel.getByText(n+'%',{exact:true}).waitFor()
  }
  const send=async(stage)=>{
    const box=page.locator('[contenteditable][role=textbox]')
    await box.fill('WEB_'+stage+': Confirmed requirement: use UTC timestamps. Continue the synthetic review.'+(stage==='AUTO'?'\n'+Array.from({length:180},(_,i)=>'Observation '+i+': verified the date conversion on a synthetic record.').join('\n'):''))
    await button('Send message').click();await page.getByText('READY_'+stage,{exact:true}).last().waitFor()
  }
  const dir=path.join(home,'sessions')
  const events=()=>{const file=fs.readdirSync(dir,{recursive:true}).find(p=>p.endsWith('session.v4.jsonl'))
    return fs.readFileSync(path.join(dir,file),'utf8').trim().split('\n').map(JSON.parse)}
  const checkpoints=()=>events().filter(e=>e.type==='user/message'&&e.data.source?.kind==='compact-checkpoint')
  const hash=text=>createHash('sha256').update(text,'utf8').digest('hex')
  const trace=()=>fs.readFileSync(env.E2E_TRACE,'utf8').trim().split('\n').map(JSON.parse)
  fs.writeFileSync(path.join(work,'observations.log'),Array.from({length:710},(_,i)=>i+' Synthetic observation: parsed fixture and verified the expected timestamp format.').join('\n'))
  async function preview(stage,idx){
    const deadline=Date.now()+10000;while(checkpoints().length<=idx&&Date.now()<deadline)await new Promise(ok=>setTimeout(ok,100))
    const cp=checkpoints()[idx];assert.ok(cp,'missing real checkpoint for '+stage)
    const summary=events().find(e=>e.type==='compaction/summary'&&e.data.compactionId===cp.data.source.compactionId)
    const body=x=>x.filter(b=>b.type==='text').map(b=>b.text).join('')
    const raw=body(summary.data.summary)
    const wrapped=body(cp.data.content);assert.ok(cp.data.content.some(b=>b.type==='text'&&b.text===raw));assert.ok(raw.includes('NEXT_'+stage),'checkpoint lacks distinct '+stage+' marker')
    const done=()=>events().find(e=>e.type==='command/done'&&e.data.sourceEventSeq===summary.seq)
    if(stage==='AUTO')assert.equal(done(),undefined)
    else {
      // The replacement is appended before the command settles and before
      // that final event necessarily reaches the JSONL file.
      const end=Date.now()+15000;while(!done()&&Date.now()<end)await new Promise(ok=>setTimeout(ok,70))
      const from=done();assert.ok(from,'completed human command must still link to this summary event')
      const command=events().find(e=>e.type==='command/run'&&e.data.commandId===from.data.commandId)
      assert.equal(command.data.name,stage==='PANEL'?'ctx-mod':'compact')
      if(stage==='NATIVE')assert.equal(cp.data.source.sourceCommandId,command.data.commandId)
    }
    const marker=page.locator('[data-compaction-seq="'+cp.seq+'"]')
    // Automatic checkpoints can belong inside the native folded Turn > Activity.
    const turn=events().find(e=>e.type==='compaction/start'&&e.data.compactionId===cp.data.source.compactionId)?.data.turn
    if(turn!=null&&!await marker.isVisible()){
      const process=page.locator('[data-turn-process="'+turn+'"]')
      if(await process.getAttribute('aria-expanded')==='false')await process.click()
      const activity=page.locator('[data-chat-turn="'+turn+'"][data-chat-group-key] [data-process-activity][aria-expanded="false"]')
      if(!await marker.isVisible()&&await activity.first().isVisible())await activity.first().click()
    }
    await marker.waitFor({timeout:5500});assert.equal(await marker.count(),1)
    const label=await marker.innerText();await marker.click()
    const rendered=page.locator('[data-rightbar-col] [data-compaction-preview] [data-document-markdown]:visible')
    await rendered.getByText(new RegExp('NEXT_'+stage)).first().waitFor()
    // The sidebar is a native Markdown renderer, not a preformatted/raw dump.
    // Cross-check its actual Markdown *input* byte-for-byte, separately from
    // visible heading/next-action assertions. No synthetic nodes or RPC mocks.
    const markdown=await rendered.evaluate(el=>{
      const key=Object.keys(el).find(k=>k.startsWith('__reactProps$'))
      return el[key]?.children?.props?.text
    })
    assert.equal(markdown,raw,'native sidebar received different Markdown from the durable checkpoint')
    assert.ok((await rendered.innerText()).includes('NEXT_'+stage));await rendered.getByRole('heading',{name:'进行中 / 受阻的任务'}).waitFor()
    await page.screenshot({path:path.join(lab,stage.toLowerCase()+'-sidebar.png')})
    if(stage==='AUTO'){
      const next=rendered.getByText(/下一步：NEXT_AUTO/).first()
      await next.scrollIntoViewIfNeeded()
      await page.screenshot({path:path.join(lab,'auto-next-step.png')})
    }
    const db=new (require('node:sqlite').DatabaseSync)(path.join(env.DSH_CTX_MOD_HOME,'state.sqlite'),{readOnly:true})
    let audit
    try {db.exec('PRAGMA busy_timeout=5000');audit=JSON.parse(db.prepare("SELECT event FROM audit WHERE json_extract(event,'$.hostCompactionId')=? AND json_extract(event,'$.phase')='success'").get(cp.data.source.compactionId).event)}
    finally {db.close()}
    assert.equal(audit.trigger,stage==='AUTO'?'pressure':'manual');assert.equal(audit.strategy,'template')
    assert.equal(audit.summarySeq,summary.seq);assert.ok(audit.after<audit.before)
    if(stage==='AUTO'){assert.equal(audit.configuredRatio,.4);assert.equal(audit.thresholdTokens,16000);assert.ok(audit.projectedBefore>=audit.thresholdTokens)}
    return {seq:cp.seq,summarySeq:summary.seq,label,utf8Bytes:Buffer.byteLength(raw),sha256:hash(raw),
      trigger:audit.trigger,threshold:audit.thresholdTokens,before:audit.before,after:audit.after,wrapped}
  }
  await openPanel();const initialRatio=await fields('Applied ratio').innerText()
  await ratio(95);await page.getByRole('treeitem',{name:'New Session',exact:true}).click()
  await send('AUTO')
  await openPanel();await ratio(40);await chat();await send('CHECK')
  const auto=await preview('AUTO',0)
  assert.ok(trace().some(r=>r.stage==='CHECK'&&r.checkpoint===auto.wrapped),'automatic Markdown not equal to next actual model input')
  await openPanel();const autoRow=panel.getByRole('row').filter({hasText:/pressure.*success/s}).first()
  await autoRow.waitFor();await ratio(95);await chat();await send('PANEL')
  await openPanel();await button('Compact now').click();await button('Confirm').click()
  await panel.getByRole('row').filter({hasText:/manual.*success/s}).first().waitFor()
  await chat()
  const manual=await preview('PANEL',1)
  await send('NATIVE')
  assert.ok(trace().some(r=>r.stage==='NATIVE'&&r.checkpoint===manual.wrapped),'panel Markdown not equal to next actual model input')
  const box=page.locator('[contenteditable][role=textbox]')
  await box.fill('/compact');await box.press('Enter')
  const native=await preview('NATIVE',2)
  await send('FINAL')
  assert.ok(trace().some(r=>r.stage==='FINAL'&&r.checkpoint===native.wrapped),'native command Markdown not equal to next actual model input')
  assert.equal(checkpoints().length,3);assert.ok(trace().every(r=>r.purpose==='conversation'))
  const clean=x=>{const {wrapped,...rest}=x;return rest}
  const result={verifiedPackageFiles,host:hostVersion,node:process.version,browser:browser.version(),initialRatio,
    scriptedLocalAdapter:true,extraSummaryRequests:0,automatic:clean(auto),manualPanel:clean(manual),nativeCommand:clean(native)}
  fs.writeFileSync(path.join(lab,'handoff-evidence.json'),JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify(result,null,2),'\nDiscardable evidence:',lab)
}
