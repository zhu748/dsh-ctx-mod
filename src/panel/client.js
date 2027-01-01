/* Browser half. Built-in loader contract: docs/cookbook/adding-a-settings-card.md.
 * Kept in its published lazy-CJS form: no separate build, React copy or backend.
 * Read-only snapshot RPC avoids persistent command chatter. Mutations use the
 * authenticated slash-command service and separately reload the latest state.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ctx-mod',
  factory(require) {
    const React = require('react')
    const { createElement: h, useEffect, useRef, useState, useSyncExternalStore } = React
    const { Button, Input } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const pkg = 'dsh-ctx-mod'
    const ns = 'ctxModPanel'
    const en = {
      intro: 'Deterministic context compaction',
      heading: 'Context compaction', session: 'Inspect Session', pick: 'Select a Session',
      note: 'The ratio is shared by Sessions under this DSH home. Capacity, effective threshold, usage and logs belong to the selected Session.',
      loading: 'Reading host…', refresh: 'Refresh from host', retry: 'Retry', save: 'Save ratio',
      threshold: 'Automatic trigger (%)', minmax: 'Enter 5 to 95. The effective token limit below is reported by the Host for the selected model.',
      current: 'Applied ratio', model: 'Model', capacity: 'Context window', effective: 'Effective trigger',
      projected:'Comparison estimate', admitted:'Admitted input estimate', reserve: 'Reserved output', fallback: 'Model-summary fallback', fallbackOn: 'On for this Session only (may use model quota if the ledger is incomplete)', fallbackOff: 'Off for this Session (retain context on failure)', usage: 'Estimated context', unknown: 'Not reported', tokens: 'tokens', sample: 'Read at',
      compact: 'Compact now', confirm: 'Compact this Session now?', yes: 'Confirm', cancel: 'Cancel',
      log: 'Recent compactions', handoffGuide: 'To read a checkpoint, open this Session’s chat. Expand the completed turn and its activity if needed, then select the compaction row to read the handoff in the right sidebar. Tool-output pruning and unsuccessful attempts do not create a handoff.', comparisonAtExecution:'Projected request, before → after', none: 'No compaction recorded for this Session.',
      time: 'Time', trigger: 'Trigger', phase: 'Result', before: 'Before (est.)', after: 'After (est.)', detail: 'Details',
      forbidden: 'You do not have permission to view compaction data for this Session.',
      updated: 'Settings saved.', submitted: 'Command completed. See the latest host log below.',
      failed: 'Host error', stale: 'The latest read failed. Values below are from the last successful read.',
      more: 'Raw audit metadata', ready: 'While this panel is visible, status refreshes every 15 seconds when idle (not while editing or confirming). Save detects a concurrent setting change.',
      'phase.start':'start','phase.success':'success','phase.failure':'failure','phase.fallback':'fallback','phase.no-change':'no-change','phase.interrupted':'interrupted','phase.recovered':'recovered',
      'trigger.manual':'manual','trigger.pressure':'pressure','trigger.model-switch':'model-switch','trigger.context-overflow':'context-overflow','trigger.model-request':'model-request',
      missing: 'Missing or unsupported host status. Open the CTX Session and refresh.',
      inactive: 'Open the target CTX Session first, then return here and refresh.', notCtx:'This Session does not use CTX compaction. Select a new CTX 编码 Session.',
      enableFallback: 'Allow model fallback', disableFallback: 'Disable model fallback', fallbackConfirm: 'Enable model-summary fallback only for this Session? When a deterministic checkpoint is unsafe, the host may call a model and incur additional charges.',
      manualFallback: 'Model-summary fallback is enabled in this Session and manual compaction may incur model charges.',
      savedFallback:'Fallback preference saved for this Session.', mutationFailed:'Operation failed or its outcome could not be confirmed. Check host logs and settings below before retrying.',
      statusFailed:'Could not read current status. Refresh to enable controls.', writeRunning:'An operation is in progress; wait for its host response.',
      readOnly:'Status can be viewed but settings and compaction cannot be changed.',
      sessionDeleted:'The Session was deleted or is pending deletion. Its cached settings and logs were cleared.',
      sessionReplaced:'This Session no longer matches the archived Session. Its cached settings and logs were cleared.',
      oldSuccess:'This earlier result cannot be verified against the current archive.',
      archiveChanged:'The archive file identity changed. Cached state was cleared. Stop DSH, check which archive should be used, then restart the host.',
      draftConflict:'Another client changed the ratio while you were editing. Refresh from host to discard your draft and start from the applied value.',
      lostSelection:'The selected Session is no longer available. Select another Session to continue.',
      staleRoute:'The model or settings changed. Refreshing the effective value…',
      auditLatest:'Latest events', auditOlder:'Older events', auditPrevious:'Newer page', auditPage:'Audit page', auditLoading:'Reading audit page…', auditReadFailed:'Unable to read audit page.',
      fallbackYes:'Confirm', exportYes:'Download', auditExport:'Download displayed audit events', auditExportConfirm:'Download only the event metadata shown on this page? Errors can contain local paths or sensitive text. Review before sharing. No conversation history or account keys are intentionally included.', auditExported:'Audit page download requested.', auditExportFailed:'Could not download this page.', auditNoOlder:'No older events on this page.',
      auditAttempt:'Attempt', auditModel:'Model / policy at execution', auditStrategy:'Strategy', auditReduction:'Estimated reduction',
      window:'Current window',settledRequestsSinceSwitch:'Settled model requests since last switch',switchesLastHour:'Window switches in the last hour',hourlySwitchLimit:'Hourly model-requested switch limit',requestCooldown:'Normal model-request cooldown (requests)',activeTasks:'Active tasks',atLeast:'At least',
      measurement:'Host measurement', source:'Projection basis', systemDelta:'System prompt delta', imageDelta:'Image repricing delta', registryDelta:'Tool registry delta', runtimeReplay:'Runtime context replay', switchNotice:'Model change notice', hostEstimate:'Host estimate, not provider billing',
      'projection.current-surface':'Current retained context only (not future queued input)', 'projection.idle-surface':'Idle retained context', 'projection.next-step-captured':'Captured upcoming request', 'projection.last-envelope-plus-admission':'Last known request envelope plus admitted input',
      'phase.host-start':'Host transaction started','phase.skipped':'Skipped','phase.archive-conflict':'Archive conflict','phase.archive-unavailable':'Archive unavailable','phase.unverified-success':'Unverified success','phase.unverified-recovery':'Unverified recovery',
      'trigger.manual-switch':'Manual template switch','trigger.emergency':'User-confirmed emergency','trigger.request-controls':'Changed request limits','trigger.clipped-output':'Clipped model output','trigger.integrity':'Archive integrity','trigger.explicit-region':'Host manual region','trigger.model':'Model request','trigger.user':'User request',
      'strategy.template':'Deterministic checkpoint','strategy.tool-result-prune':'Tool output pruning','strategy.host-llm-plus-index':'Opt-in model fallback plus index','strategy.emergency-index':'User-confirmed emergency index','strategy.policy':'Pressure policy','strategy.backoff':'Retry backoff',

    }
    const zh = {
      intro: '免摘要的上下文压缩', heading: '上下文压缩', session: '查看会话', pick: '请选择会话',
      note: '比例由同一 DSH_HOME 下的会话共用；模型容量、实际阈值、上下文用量和日志属于选中的会话。',
      loading: '正在读取宿主…', refresh: '刷新宿主数据', retry: '重试', save: '保存比例',
      threshold: '自动压缩比例（%）', minmax: '输入 5 到 95。实际触发值以宿主对当前模型返回的 token 数为准。',
      current: '已生效比例', model: '模型', capacity: '上下文容量', effective: '实际触发阈值',
      projected:'压力比较估算', admitted:'新输入估算', reserve: '输出预留', fallback: '宿主模型摘要回退', fallbackOn: '本会话开启（记录不全时可能产生模型调用和费用）', fallbackOff: '本会话关闭（失败时保留原上下文）', usage: '上下文估算', unknown: '宿主未报告', tokens: 'token', sample: '读取时间',
      compact: '立即压缩', confirm: '确认立即压缩此会话？', yes: '确认压缩', cancel: '取消',
      log: '最近的压缩记录', handoffGuide:'要看交接正文，请回到这个会话的聊天。如果该轮已折叠，先展开已完成的轮次和其中的活动，再点压缩记录，在右侧栏阅读。只裁剪工具输出、跳过或失败都不会生成交接。', comparisonAtExecution:'预计请求占用（前 → 后）', none: '此会话尚无压缩记录。',
      time: '时间', trigger: '触发原因', phase: '执行状态', before: '压缩前（估算）', after: '压缩后（估算）', detail: '说明',
      forbidden: '当前账户没有查看此会话压缩数据的权限。',
      updated: '设置已保存。', submitted: '命令已完成，请查看下方最新宿主记录。',
      failed: '宿主错误', stale: '本次读取失败，以下是上次成功读取的数据。',
      more: '查看审计元数据', ready: '面板可见且空闲时每 15 秒刷新；编辑或确认中不自动覆盖。保存时会检查是否有其他窗口改过设置。',
      'phase.start':'已开始','phase.success':'成功','phase.failure':'失败','phase.fallback':'回退','phase.no-change':'未变更','phase.interrupted':'已中断','phase.recovered':'已恢复',
      'trigger.manual':'手动触发','trigger.pressure':'达到自动阈值','trigger.model-switch':'切换模型','trigger.context-overflow':'上下文溢出','trigger.model-request':'模型申请',
      missing: '宿主状态缺失或格式不兼容；请打开 CTX 会话并刷新。',
      inactive: '请先打开目标 CTX 会话，再返回这里刷新。', notCtx:'此会话未启用 CTX 压缩。请新建并选择「CTX 编码」会话。',
      enableFallback: '允许模型摘要回退', disableFallback: '关闭模型摘要回退', fallbackConfirm: '仅为本会话开启模型摘要回退？确定性压缩记录不足时，宿主可能发起额外模型调用并计费。',
      manualFallback: '当前会话已开启模型回退，手动压缩可能产生模型费用。',
      savedFallback:'本会话回退设置已保存。', mutationFailed:'操作失败或结果未能确认。请先查看下方宿主设置及日志，再决定是否重试。',
      statusFailed:'无法读取当前状态；请刷新后操作。', writeRunning:'有操作正在执行，请等待宿主响应。',
      readOnly:'可查看状态，但不能调整设置或压缩。',
      sessionDeleted:'此会话已删除或待删除；已清除缓存的设置和日志。',
      sessionReplaced:'此会话与归档会话的身份不符；已清除缓存的设置和日志。',
      oldSuccess:'此条历史结果无法由当前档案核实。',
      archiveChanged:'档案文件身份发生变化，已清除缓存。请停止 DSH，确认应使用的档案，再重启宿主。',
      draftConflict:'编辑期间，另一客户端改过比例。请刷新宿主数据，放弃草稿并以当前生效值重新设置。',
      lostSelection:'所选会话已不可用；请选择其他会话后再操作。',
      staleRoute:'模型或设置变更，正在重新确认生效值…',
      auditLatest:'最新记录', auditOlder:'更早的记录', auditPrevious:'上一页（较新）', auditPage:'审计页', auditLoading:'正在读取审计记录…', auditReadFailed:'无法读取审计页。',
      fallbackYes:'确认开启', exportYes:'确认下载', auditExport:'下载当前页审计记录', auditExportConfirm:'仅下载本页显示的事件元数据？报错可能含本机路径或敏感文本，分享前请检查。不会有意包含对话原文或账户密钥。', auditExported:'已请求下载当前审计页。', auditExportFailed:'无法下载当前页。', auditNoOlder:'没有更早的记录。',
      auditAttempt:'压缩编号', auditModel:'执行时模型和策略', auditStrategy:'压缩方法', auditReduction:'估算节省',
      window:'当前窗口',settledRequestsSinceSwitch:'上次换窗后已结算的模型请求',switchesLastHour:'近一小时换窗次数',hourlySwitchLimit:'模型申请换窗的每小时上限',requestCooldown:'模型主动换窗的通常请求间隔',activeTasks:'活跃任务',atLeast:'至少',
      measurement:'测量方式', source:'预计依据', systemDelta:'系统提示增量', imageDelta:'图片重估增量', registryDelta:'工具目录增量', runtimeReplay:'运行时上下文重放', switchNotice:'模型变更提示', hostEstimate:'宿主估算，不是供应商账单',
      'projection.current-surface':'当前保留上下文（不含未来排队输入）', 'projection.idle-surface':'空闲时保留上下文', 'projection.next-step-captured':'已捕获的下一次请求', 'projection.last-envelope-plus-admission':'上次已知请求结构加本次接纳输入',
      'phase.host-start':'宿主事务开始','phase.skipped':'跳过','phase.archive-conflict':'档案冲突','phase.archive-unavailable':'档案不可用','phase.unverified-success':'成功记录未获核实','phase.unverified-recovery':'恢复记录未获核实',
      'trigger.manual-switch':'手动模板换窗','trigger.emergency':'用户确认保底','trigger.request-controls':'实际请求预留改变','trigger.clipped-output':'模型输出截断','trigger.integrity':'档案完整性','trigger.explicit-region':'宿主手动范围','trigger.model':'模型申请','trigger.user':'用户请求',
      'strategy.template':'确定性交接','strategy.tool-result-prune':'工具输出裁剪','strategy.host-llm-plus-index':'已授权模型摘要及检索索引','strategy.emergency-index':'用户确认的保底索引','strategy.policy':'压力策略','strategy.backoff':'重试退避',

    }

    function percent(text) {
      // Strict manual entry: never interpolate arbitrary text into a command.
      if (typeof text !== 'string' || !/^\d+(?:\.\d{1,4})?$/.test(text.trim())) return null
      const n = Number(text)
      return Number.isFinite(n) && n >= 5 && n <= 95 ? n : null
    }
    const draftPercent=ratio=>Number((100*ratio).toFixed(4))
    const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
    const count=v=>Number.isSafeInteger(v)&&v>=0
    const maybeCount=v=>v==null||count(v)
    const maybeDelta=v=>v==null||Number.isSafeInteger(v)
    const maybeString=v=>v==null||typeof v==='string'
    const validEvent=e=>record(e)&&typeof e.phase==='string'&&
      maybeString(e.trigger)&&maybeString(e.attempt)&&maybeString(e.reason)&&maybeString(e.strategy)&&
      maybeString(e.provider)&&maybeString(e.model)&&maybeString(e.projectionSource)&&maybeString(e.measurement)&&
      maybeCount(e.before)&&maybeCount(e.after)&&maybeCount(e.windowTokens)&&maybeCount(e.thresholdTokens)&&
      maybeCount(e.projectedBefore)&&maybeCount(e.projectedAfter)&&maybeCount(e.admissionTokens)&&maybeDelta(e.systemDeltaTokens)&&maybeDelta(e.imageRepriceTokens)&&
      ['registryDeltaTokens','runtimeReplayTokens','switchNoticeTokens','registryDeltaTokensAfter','runtimeReplayTokensAfter','switchNoticeTokensAfter'].every(k=>maybeCount(e[k]))&&
      ((typeof e.timestamp==='string'||typeof e.timestamp==='number')&&Number.isFinite(new Date(e.timestamp).getTime()))
    const cursor=v=>Number.isSafeInteger(v)&&v>0
    function validatePage(p,beforeId) {
      if(!record(p)||!Array.isArray(p.rows)||p.rows.length>20||typeof p.hasMore!=='boolean'||
        p.rows.some((e,i)=>!validEvent(e)||!cursor(e.auditId)||(i>0&&p.rows[i-1].auditId<=e.auditId)||(beforeId!=null&&e.auditId>=beforeId))||
        (p.integrityNotice!=null&&!validEvent(p.integrityNotice))||
        (p.hasMore?(!cursor(p.nextBeforeId)||p.rows.at(-1)?.auditId!==p.nextBeforeId):p.nextBeforeId!==null))throw Error('Invalid audit page')
      return p
    }
    const restricted=e=>['ctxModPanel/owner-only','remote-access/denied','permission_denied','forbidden','ctxModPanel/inactive','ctxModPanel/closed','ctxModPanel/not-ctx','ctxModPanel/archive-changed','ctxModPanel/session-deleted','ctxModPanel/session-replaced'].includes(e?.code)
    function parseJSON(text) {
      if(typeof text!=='string'||text.length>512*1024)throw Error('Response unavailable or too large')
      return JSON.parse(text)
    }
    function status(text, invalid) {
      let v
      try {
        v=parseJSON(text)
        if(!record(v)||v.version!==1||!Number.isFinite(v.thresholdRatio)||
          v.thresholdRatio<0.05||v.thresholdRatio>0.95||typeof v.summaryFallback!=='boolean'||
          !maybeString(v.provider)||!maybeString(v.model)||!maybeString(v.reason)||!maybeString(v.projectionSource)||!maybeString(v.measurement)||
          !maybeCount(v.windowTokens)||!maybeCount(v.thresholdTokens)||!maybeCount(v.reservedOutputTokens)||
          !['window','settledRequestsSinceSwitch','switchesLastHour','hourlySwitchLimit','requestCooldown','activeTasks'].every(k=>maybeCount(v[k]))||
          (v.switchesLastHourLowerBound!=null&&typeof v.switchesLastHourLowerBound!=='boolean')||
          !count(v.usedTokens)||!maybeCount(v.projectedTokens)||!maybeCount(v.admissionTokens)||!maybeDelta(v.systemDeltaTokens)||!maybeDelta(v.imageRepriceTokens)||
          !['registryDeltaTokens','runtimeReplayTokens','switchNoticeTokens'].every(k=>maybeCount(v[k])))throw Error()
        validatePage(v.auditPage)
      } catch { throw new Error(invalid) }
      return v
    }
    const codec=(name,parse)=>({mode:'strict',typeSymbol:name,create:()=>({parse})})
    const descriptor={
      id:pkg+'#ctxModPanel/read',service:'ctxModPanel',namespace:'ctxModPanel',method:'read',
      invocation:{kind:'direct'},
      parameters:[{name:'sessionId',wire:'sessionId',source:'json',codec:codec('SessionId',v=>{
        if(typeof v!=='string'||v.length<1||v.length>256||/[\u0000-\u001f]/u.test(v))throw Error('Invalid Session identity')
        return v
      })}],cancellation:{parameter:'signal'},
      result:codec('string',v=>{if(typeof v!=='string')throw Error('Invalid status');return v}),
    }
    const logsDescriptor={...descriptor,id:pkg+'#ctxModPanel/readLogs',method:'readLogs',
      parameters:[...descriptor.parameters,{name:'beforeId',wire:'beforeId',source:'json',codec:codec('AuditCursor',v=>{
        if(!cursor(v))throw Error('Invalid audit cursor');return v
      })}]}
    async function readLogs(remote,id,beforeId,signal) {
      const rpc=await remote.readLogs(id,beforeId,signal)
      if(!rpc?.ok)throw Object.assign(Error([rpc?.error?.code,rpc?.error?.message].filter(Boolean).join(': ')||'Audit page unavailable'),{code:rpc?.error?.code})
      return validatePage(parseJSON(rpc.value),beforeId)
    }
    async function readStatus(remote,id,signal) {
      const rpc=await remote.read(id,signal)
      if(!rpc?.ok)throw Object.assign(Error([rpc?.error?.code,rpc?.error?.message].filter(Boolean).join(': ')||'Status unavailable'),{code:rpc?.error?.code})
      return rpc.value
    }
    async function command(remote, sessionId, line) {
      if (!sessionId) throw new Error('No Session selected')
      const rpc = await remote.execute(sessionId, line, [])
      if (!rpc?.ok) throw new Error([rpc?.error?.code, rpc?.error?.message].filter(Boolean).join(': ') || 'RPC failed')
      const outcome = rpc.value?.result
      if (outcome?.kind !== 'success') throw new Error(outcome?.text || '/ctx-mod unavailable. Select a Session using the CTX preset (CTX 编码).')
      return outcome.text ?? ''
    }
    function num(n) { return typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString() : '—' }
    function time(ts) {
      if (typeof ts !== 'string' && typeof ts !== 'number') return '—'
      const date = new Date(ts); return isNaN(date.getTime()) ? String(ts) : date.toLocaleString()
    }
    const section = { display:'grid', gap:12, marginBlock:'1rem' }
    const row = { display:'flex', gap:8, alignItems:'center', flexWrap:'wrap' }
    const field = { margin:0, display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(130px,1fr))', gap:10 }
    // The native settings drawer is narrow: keep one event per wrapping cell,
    // not six rigid table columns that squeeze Chinese reasons to one glyph.
    const td = { textAlign:'start', padding:'10px 8px', verticalAlign:'top', overflowWrap:'anywhere', borderBlockEnd:'1px solid var(--border, currentColor)' }
    function exportPage(audit) {
      if(typeof document==='undefined'||typeof Blob==='undefined'||typeof URL==='undefined'||typeof URL.createObjectURL!=='function')throw Error('Local browser download unavailable')
      const body=JSON.stringify({format:'dsh-ctx-mod/audit-page-v1',exportedAt:new Date().toISOString(),...audit},null,2)+'\n'
      const url=URL.createObjectURL(new Blob([body],{type:'application/json'}))
      const a=document.createElement('a');a.href=url;a.download='dsh-ctx-audit-page.json'
      document.body.appendChild(a)
      try{a.click()}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
    }

    const idleModel = {getSnapshot:()=>undefined, subscribe:()=>()=>{}}
    function SessionCard({ id, useSessionAccess, read, readOlder, perform, writeBusy, epoch, modelSource, t }) {
      const source = modelSource(id) || idleModel
      const selection = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
      const selectedModel = selection?.next || selection?.lastUsed
      const modelKey = JSON.stringify([selectedModel?.provider, selectedModel?.model, selectedModel?.reasoningEffort])
      const allowed = useSessionAccess(id, 'ctxModPanel/read')
      const writable = useSessionAccess(id, 'commands/execute')
      const canReadOlder = useSessionAccess(id, 'ctxModPanel/readLogs')
      const [data, setData] = useState(null), [sample, setSample] = useState(null), [value, setValue] = useState('')
      // Keep the actual compared ratio with an unsaved edit. A peer's model
      // change triggers a status read but is not consent to discard or rebase
      // this browser's draft against a newly changed global setting.
      const draft=useRef(null)
      const [reading, setReading] = useState(false), [readError, setReadError] = useState('')
      const [opError, setOpError] = useState(''), [notice, setNotice] = useState('')
      const [confirm, setConfirm] = useState(null)
      const [older,setOlder]=useState(null),[paging,setPaging]=useState(false),[pageError,setPageError]=useState('')
      const pageQuery=useRef({generation:0,controller:null}),pageAllowed=useRef(allowed&&canReadOlder)
      pageAllowed.current=allowed&&canReadOlder
      function cancelPage(){++pageQuery.current.generation;pageQuery.current.controller?.abort();pageQuery.current.controller=null}
      function latestPage(){cancelPage();setOlder(null);setPageError('');setPaging(false);setConfirm(null)}
      async function loadPage(cursors) {
        if(!pageAllowed.current||paging||!cursors.length)return
        cancelPage();const ticket=pageQuery.current.generation, controller=new AbortController()
        pageQuery.current.controller=controller
        setPaging(true);setPageError('');setConfirm(null)
        try {
          const page=await readOlder(id,cursors.at(-1),controller.signal)
          if(ticket===pageQuery.current.generation&&pageAllowed.current&&alive.current)setOlder({page,cursors})
        }catch(e){if(ticket===pageQuery.current.generation&&pageAllowed.current&&alive.current){
          if(restricted(e))forgetRestricted(e)
          else setPageError(String(e?.message||e))
        }}
        finally {if(ticket===pageQuery.current.generation&&alive.current)setPaging(false)}
      }

      const query=useRef({generation:0,controller:null}), accessVersion=useRef(0), alive=useRef(false), permitted=useRef(allowed)
      permitted.current=allowed
      const current=useRef({modelKey,epoch});current.current={modelKey,epoch}
      const edited=!!draft.current
      const conflict=edited&&data&&data.thresholdRatio!==draft.current.base
      const polling=useRef(false);polling.current=!reading&&!writeBusy&&!edited&&!confirm&&!paging
      // Refresh only a visible, idle card; do not overwrite someone's draft.
      // A manual/status refresh is still available, and writes compare the host
      // value atomically to avoid losing another browser's accepted settings.
      useEffect(()=>{
        if(!allowed||typeof setInterval!=='function')return
        const timer=setInterval(()=>{
          if(polling.current && (typeof document==='undefined'||document.visibilityState==='visible'))void refresh(true)
        },15000)
        return()=>clearInterval(timer)
      },[id,allowed])
      function cancelRead(){++query.current.generation;query.current.controller?.abort();query.current.controller=null}
      function forgetRestricted(e){
        // The main snapshot and the older-page RPC are independent. Either
        // denial invalidates *both* generations, including late write notices.
        ++accessVersion.current;cancelRead();latestPage();draft.current=null
        setReading(false);setData(null);setSample(null);setValue('');setNotice('');setOpError('')
        setReadError(e?.code==='ctxModPanel/archive-changed'?t('archiveChanged'):e?.code==='ctxModPanel/not-ctx'?t('notCtx'):
          e?.code==='ctxModPanel/session-deleted'?t('sessionDeleted'):e?.code==='ctxModPanel/session-replaced'?t('sessionReplaced'):
          ['ctxModPanel/inactive','ctxModPanel/closed'].includes(e?.code)?t('inactive'):String(e?.message||e))
      }
      useEffect(()=>{alive.current=true;return()=>{alive.current=false;cancelRead();cancelPage()}},[])
      async function refresh(keepDraft=false) {
        if(!permitted.current||!alive.current)return
        cancelRead()
        const token=query.current.generation, controller=new AbortController()
        query.current.controller=controller
        const stamp={...current.current}
        setReading(true);setConfirm(null)
        try {
          const next=status(await read(id,controller.signal),t('missing'))
          if(query.current.generation!==token||!permitted.current||!alive.current)return
          const warning=next.auditPage.integrityNotice
          if(warning){cancelPage();setPaging(false)}
          // A later clean read of page 1 does not reverify an old page. Drop
          // that cached page on recovery; an explicit re-open reads it anew.
          setOlder(view=>!view?null:warning?{...view,page:{...view.page,integrityNotice:warning}}:view.page.integrityNotice?null:view)
          setReadError('');setData(next);setSample({...stamp,at:typeof next.measuredAt==='number'&&Number.isFinite(next.measuredAt)?next.measuredAt:new Date().toISOString()})
          if(!keepDraft||draft.current?.epoch!==stamp.epoch){
            draft.current=null;setValue(String(draftPercent(next.thresholdRatio)))
          }
        } catch(e) {
          if(query.current.generation===token&&alive.current&&permitted.current){
            // Owner gate can still reject even when a cached/general resource
            // grant says allowed. Never leave prior owner data visible.
            if(restricted(e))forgetRestricted(e)
            else setReadError(String(e?.message||e))
          }
        } finally {
          if(query.current.generation===token&&alive.current)setReading(false)
        }
      }
      useEffect(()=>{
        let active=true
        if(allowed)Promise.resolve().then(()=>{if(active)void refresh(!writeBusy)})
        else {draft.current=null;++accessVersion.current;setData(null);setSample(null);setValue('');setReadError('');setOpError('');setNotice('');setConfirm(null);setReading(false)}
        return()=>{active=false;cancelRead()}
      },[id,allowed,modelKey,epoch])
      useEffect(()=>{if(!allowed||!canReadOlder)latestPage();return cancelPage},[id,allowed,canReadOlder])
      // Reads may be invalidated by model selection or permissions; accepted
      // writes may not. The controller above this card holds a separate global
      // mutation lock and bumps epoch at settlement. This also refreshes the
      // next selected card, because the ratio is shared between Sessions.
      const fresh=!!data&&!readError&&sample?.modelKey===modelKey&&sample?.epoch===epoch
      const controls=allowed&&writable&&fresh&&!reading&&!writeBusy
      async function action(line, label) {
        if(!controls)return
        const version=accessVersion.current
        latestPage();setOpError('');setNotice('')
        try{
          const result=await perform(id,line)
          if(alive.current&&permitted.current&&version===accessVersion.current)setNotice(label+(result&&line.startsWith('/ctx-mod compact')?' '+result:''))
        }catch(e){
          if(alive.current&&permitted.current&&version===accessVersion.current)setOpError(String(e?.message||e))
        }
        // perform bumps epoch even on failure/uncertain delivery; newest
        // model/current Session is independently read by the effect.
      }
      if (!allowed) return h('p', {role:'status'}, t('forbidden'))
      const n = percent(value)
      const shown = number => Number.isFinite(number) ? num(number) + ' ' + t('tokens') : t('unknown')
      const tally=n=>count(n)?num(n):t('unknown')
      const counters=['window','settledRequestsSinceSwitch','switchesLastHour','hourlySwitchLimit','requestCooldown','activeTasks']
      const pair = (key, v) => h('div', {key}, h('dt', null, t(key)), h('dd', {style:{margin:0,fontWeight:600}}, v))
      const auditPage=(canReadOlder&&older?.page)||data?.auditPage
      const integrityNotice=data?.auditPage?.integrityNotice||auditPage?.integrityNotice
      // Derive the event once for the visible row, expanded JSON and download.
      // Preserve the historical estimates explicitly as unverified evidence.
      const logs=(auditPage?.rows||[]).map(e=>!integrityNotice||!['success','recovered'].includes(e.phase)?e:{
        ...e,previousPhase:e.phase,phase:e.phase==='success'?'unverified-success':'unverified-recovery',previousAfter:e.after,after:null,
        ...(e.projectedAfter!=null?{previousProjectedAfter:e.projectedAfter,projectedAfter:null}:{}),
        ...(e.durability!=null?{previousDurability:e.durability,durability:'unverified'}:{}),
        ...(e.reason?{previousReason:e.reason}:{}),reason:t('oldSuccess')})
      const logLabel = (type, value) => {
        const key = type+'.'+value
        return Object.hasOwn(en,key) ? t(key) : String(value ?? '—')
      }
      const item=(key,v)=>h('span',{key},t(key)+': '+v)
      // An already loaded older page may predate an integrity warning from
      // the newest status. Do not present its past success as freshly verified.
      const logRows = logs.map(e => {
        return h('tr', {key:e.auditId},h('td',{style:td},
        h('div',{style:row},h('time',{dateTime:new Date(e.timestamp).toISOString()},time(e.timestamp)),
          h('strong',null,logLabel('trigger',e.trigger)),h('strong',null,logLabel('phase',e.phase))),
        h('div',{style:row},item('before',num(e.before)),item('after',num(e.after)),
          count(e.before)&&count(e.after)&&e.before>e.after&&item('auditReduction',num(e.before-e.after)+' '+t('tokens'))),
        e.strategy&&h('div',null,t('auditStrategy')+': '+logLabel('strategy',e.strategy)),
        ((count(e.projectedBefore)&&e.projectedBefore!==e.before)||(count(e.projectedAfter)&&e.projectedAfter!==e.after))&&h('div',null,
          t('comparisonAtExecution')+': '+num(e.projectedBefore)+' → '+num(e.projectedAfter)+' '+t('tokens')),
        (e.provider||e.model||e.thresholdTokens!=null||e.windowTokens!=null)&&h('small',null,
          t('auditModel')+': '+[e.provider,e.model].filter(Boolean).join(' / ')+' · '+t('effective')+' '+num(e.thresholdTokens)+' / '+num(e.windowTokens)+' '+t('tokens')),
        e.reason&&h('p',{style:{marginBlock:'6px',overflowWrap:'anywhere'}},e.reason),
        h('details',null,h('summary',null,t('more')+(e.attempt?' · '+t('auditAttempt')+' '+e.attempt.slice(0,8):'')),
          h('pre',{style:{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'18rem',overflow:'auto'}},JSON.stringify(e,null,2)))))
      })
      function requestDownload() {
        if(!fresh||!auditPage||paging)return
        setConfirm(null);setOpError('');setNotice('')
        try{exportPage({...auditPage,rows:logs,integrityNotice:integrityNotice??null});setNotice(t('auditExported'))}
        catch(e){setOpError(t('auditExportFailed')+' '+String(e?.message||e))}
      }
      return h('div', {'aria-busy':reading||writeBusy||paging, style:section},
        h('div',{style:row}, h(Button,{type:'button',disabled:reading||writeBusy,onClick:()=>refresh()},t('refresh')),
          h('small',null,writeBusy?t('writeRunning'):reading?t('loading'):(sample?t('sample')+' '+time(sample.at):''))),
        !writable&&h('p',{role:'status'},t('readOnly')),
        readError&&h('p',{role:'alert'},t('statusFailed')+' '+readError+(data?' '+t('stale'):'')),
        opError&&h('p',{role:'alert'},t('mutationFailed')+' '+opError),
        !readError&&!fresh&&data&&h('p',{role:'status'},t('staleRoute')),
        notice&&h('p',{role:'status'},notice),
        data && h(React.Fragment,null,
          h('dl',{style:field},
            pair('model',[data.provider,data.model].filter(Boolean).join(' / ') || t('unknown')),
            pair('capacity',shown(data.windowTokens)), pair('current',(100*data.thresholdRatio).toLocaleString(undefined,{maximumFractionDigits:12})+'%'),
            pair('effective',shown(data.thresholdTokens)), pair('reserve',shown(data.reservedOutputTokens)), pair('usage',shown(data.usedTokens)),
            pair('projected',shown(data.projectedTokens)), pair('admitted',shown(data.admissionTokens)), pair('systemDelta',shown(data.systemDeltaTokens)),
            ...(data.imageRepriceTokens?[pair('imageDelta',shown(data.imageRepriceTokens))]:[]),
            ...(data.registryDeltaTokens?[pair('registryDelta',shown(data.registryDeltaTokens))]:[]),
            ...(data.runtimeReplayTokens?[pair('runtimeReplay',shown(data.runtimeReplayTokens))]:[]),
            ...(data.switchNoticeTokens?[pair('switchNotice',shown(data.switchNoticeTokens))]:[]),
            pair('measurement',data.measurement==='host-estimate'?t('hostEstimate'):(data.measurement??t('unknown'))),pair('source',logLabel('projection',data.projectionSource)), pair('fallback',data.summaryFallback===true?t('fallbackOn'):data.summaryFallback===false?t('fallbackOff'):t('unknown'))),
          counters.some(k=>Object.hasOwn(data,k))&&h('dl',{style:field},...counters.map(k=>pair(k,
            k==='switchesLastHour'&&data.switchesLastHourLowerBound&&count(data[k])?t('atLeast')+' '+tally(data[k]):tally(data[k])))),
          data.reason && h('p',null,String(data.reason)),
          conflict&&h('p',{role:'status'},t('draftConflict')),
          h('form',{style:section,onSubmit:e=>{e.preventDefault();if(n!==null && controls && edited&&!conflict) void action('/ctx-mod threshold '+n+'% if '+draft.current.base,t('updated'))}},
            h('label',{htmlFor:'ctx-mod-threshold'}, t('threshold')),
            h('div',{style:row},h(Input,{id:'ctx-mod-threshold',type:'number',min:5,max:95,step:'any',required:true,
              value,disabled:!controls,'aria-describedby':'ctx-mod-help',onChange:e=>{
                const text=e.target.value,base=draft.current?.base??data.thresholdRatio
                draft.current=percent(text)===draftPercent(data.thresholdRatio)?null:{base,epoch}
                setValue(text)
              },style:{maxWidth:'9rem'}}),
            h(Button,{type:'submit',disabled:!controls || n===null || !edited || conflict},t('save'))),
            h('small',{id:'ctx-mod-help'},t('minmax'))),
          h('div',{style:row},confirm==='fallback'
            ? h(React.Fragment,null,h('strong',null,t('fallbackConfirm')),
              h(Button,{type:'button',disabled:!controls,onClick:()=>action('/ctx-mod fallback on if off',t('savedFallback'))},t('fallbackYes')),
              h(Button,{type:'button',onClick:()=>setConfirm(null)},t('cancel')))
            : data.summaryFallback
              ? h(Button,{type:'button',disabled:!controls,onClick:()=>action('/ctx-mod fallback off if on',t('savedFallback'))},t('disableFallback'))
              : h(Button,{type:'button',disabled:!controls,onClick:()=>setConfirm('fallback')},t('enableFallback'))),
          h('div',{style:row},confirm==='compact' ? h(React.Fragment,null,h('strong',null,t('confirm')),
            data.summaryFallback&&h('p',null,t('manualFallback')),
            h(Button,{type:'button',disabled:!controls,onClick:()=>action('/ctx-mod compact if fallback '+(data.summaryFallback?'on':'off'),t('submitted'))},t('yes')),
            h(Button,{type:'button',onClick:()=>setConfirm(null)},t('cancel')))
            : h(Button,{type:'button',disabled:!controls,onClick:()=>setConfirm('compact')},t('compact'))),
          h('h3',null,t('log')),h('small',null,t('handoffGuide')),
          integrityNotice&&h('p',{role:'alert'},logLabel('phase',integrityNotice.phase)+' · '+integrityNotice.reason),
          pageError&&h('p',{role:'alert'},t('auditReadFailed')+' '+pageError),
          h('div',{style:row},h('small',null,paging?t('auditLoading'):(older?t('auditPage')+' '+(older.cursors.length+1):t('auditLatest'))),
            older&&h(Button,{type:'button',disabled:paging,onClick:latestPage},t('auditLatest')),
            older&&h(Button,{type:'button',disabled:paging||!fresh,onClick:()=>older.cursors.length===1?latestPage():loadPage(older.cursors.slice(0,-1))},t('auditPrevious')),
            canReadOlder&&auditPage?.hasMore&&h(Button,{type:'button',disabled:paging||!fresh,onClick:()=>loadPage([...(older?.cursors||[]),auditPage.nextBeforeId])},t('auditOlder'))),
          logs.length ? h('div',{style:{overflowX:'auto'}},h('table',{'aria-label':t('log'),style:{width:'100%',borderCollapse:'collapse',tableLayout:'fixed'}},h('tbody',null,...logRows))) : h('p',null,t('none')),
          auditPage&&!auditPage.hasMore&&logs.length>0&&h('small',null,t('auditNoOlder')),
          (logs.length>0||integrityNotice)&&h('div',{style:row},confirm==='export'
            ? h(React.Fragment,null,h('p',null,t('auditExportConfirm')),
              h(Button,{type:'button',disabled:!fresh||paging,onClick:requestDownload},t('exportYes')),
              h(Button,{type:'button',onClick:()=>setConfirm(null)},t('cancel')))
            : h(Button,{type:'button',disabled:!fresh||paging,onClick:()=>setConfirm('export')},t('auditExport')))))
    }
    // Module-owned rather than card-owned: a settled write is not lost when
    // the user switches Sessions or leaves and reopens the Plugins panel.
    let mutations={busy:false,epoch:0}
    const observers=new Set()
    const mutationStore={getSnapshot:()=>mutations,subscribe:f=>{observers.add(f);return()=>observers.delete(f)}}
    function publishMutation(next){mutations=next;for(const f of [...observers])f()}
    function Settings({ useSessions, useSessionAccess, run, read, readOlder, modelSource, t }) {
      const {busy:writeBusy,epoch}=useSyncExternalStore(mutationStore.subscribe,mutationStore.getSnapshot,mutationStore.getSnapshot)
      async function perform(id,line){
        if(mutations.busy)throw Error(t('writeRunning'))
        publishMutation({...mutations,busy:true})
        try{return await run(id,line)}
        finally{publishMutation({busy:false,epoch:mutations.epoch+1})}
      }
      const list = useSessions(s=>s)
      const [picked, setPicked] = useState(''), [lostId,setLostId]=useState(null)
      const main = list.ids.find(id=>(list.byId[id]?.retainedBy?.mainView ?? 0)>0)
      // A manual selection is pinned. If that Session disappears, don't
      // silently retarget its controls to the remaining/main Session.
      const absent=!!picked&&!list.ids.includes(picked)
      useEffect(()=>{if(absent)setLostId(picked)},[absent,picked])
      const lost=absent||(!!picked&&lostId===picked)
      const id = picked ? (lost?'':picked) : (main || (list.ids.length === 1 ? list.ids[0] : ''))
      return h('section',{'aria-label':t('heading'),style:section},
        h('h2',null,t('heading')), h('p',null,t('note')),
        h('label',{htmlFor:'ctx-mod-session'},t('session')),
        h('select',{id:'ctx-mod-session',value:id,onChange:e=>{setLostId(null);setPicked(e.target.value)},style:{maxWidth:'100%'}},
          h('option',{value:'',disabled:true},t('pick')), ...list.ids.map(s=>h('option',{key:s,value:s},(list.byId[s]?.displayTitle || s)+' · '+s.slice(-8)))),
        id ? h(SessionCard,{key:id,id,useSessionAccess,read,readOlder,perform,writeBusy,epoch,modelSource,t}) : h('p',{role:'status'},t(lost?'lostSelection':'pick')),
        h('small',null,t('ready')))
    }
    function Panel(props) {
      return props.view === 'summary' ? props.t('intro') : h(Settings,props)
    }
    async function apply(ctx) {
      await ctx.remote.$mount({package:pkg,descriptors:[descriptor,logsDescriptor]})
      ctx.inject(['remote:ctxModPanel'],scope=>{
        scope.effect(()=>scope.locale.register(ns,{en,zh}), 'dsh-ctx-mod: panel language')
        scope.slots.inject('plugins.bundle.config',()=>scope.slots.register({
          name:'plugins.bundle.config',key:pkg,locale:ns,
          inject:()=>({run:(id,line)=>command(scope.remote.commands,id,line),read:(id,signal)=>readStatus(scope.remote.ctxModPanel,id,signal),
            readOlder:(id,beforeId,signal)=>readLogs(scope.remote.ctxModPanel,id,beforeId,signal),
            modelSource:id=>scope.sessions.binding(id)?.session.projections.faceOf('modelSelection')})
        }, Panel))
      })
    }
    return {inject:['slots','locale','sessions','remote','remote:commands'],apply}
  },
})
