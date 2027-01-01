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
      log: 'Recent compactions', none: 'No compaction recorded for this Session.',
      time: 'Time', trigger: 'Trigger', phase: 'Result', before: 'Before (est.)', after: 'After (est.)', detail: 'Details',
      forbidden: 'You do not have permission to run commands on this Session.',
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
      staleRoute:'The model or settings changed. Refreshing the effective value…',
    }
    const zh = {
      intro: '免摘要的上下文压缩', heading: '上下文压缩', session: '查看会话', pick: '请选择会话',
      note: '比例由同一 DSH_HOME 下的会话共用；模型容量、实际阈值、上下文用量和日志属于选中的会话。',
      loading: '正在读取宿主…', refresh: '刷新宿主数据', retry: '重试', save: '保存比例',
      threshold: '自动压缩比例（%）', minmax: '输入 5 到 95。实际触发值以宿主对当前模型返回的 token 数为准。',
      current: '已生效比例', model: '模型', capacity: '上下文容量', effective: '实际触发阈值',
      projected:'压力比较估算', admitted:'新输入估算', reserve: '输出预留', fallback: '宿主模型摘要回退', fallbackOn: '本会话开启（记录不全时可能产生模型调用和费用）', fallbackOff: '本会话关闭（失败时保留原上下文）', usage: '上下文估算', unknown: '宿主未报告', tokens: 'token', sample: '读取时间',
      compact: '立即压缩', confirm: '确认立即压缩此会话？', yes: '确认压缩', cancel: '取消',
      log: '最近的压缩记录', none: '此会话尚无压缩记录。',
      time: '时间', trigger: '触发原因', phase: '执行状态', before: '压缩前（估算）', after: '压缩后（估算）', detail: '说明',
      forbidden: '当前账户没有在此会话执行命令的权限。',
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
      staleRoute:'模型或设置变更，正在重新确认生效值…',
    }

    function percent(text) {
      // Strict manual entry: never interpolate arbitrary text into a command.
      if (typeof text !== 'string' || !/^\d+(?:\.\d{1,4})?$/.test(text.trim())) return null
      const n = Number(text)
      return Number.isFinite(n) && n >= 5 && n <= 95 ? n : null
    }
    const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
    const count=v=>Number.isSafeInteger(v)&&v>=0
    const maybeCount=v=>v==null||count(v)
    const maybeString=v=>v==null||typeof v==='string'
    function status(text, invalid) {
      let v
      try {
        if(typeof text!=='string'||text.length>128*1024)throw Error()
        v=JSON.parse(text)
        if(!record(v)||v.version!==1||!Number.isFinite(v.thresholdRatio)||
          v.thresholdRatio<0.05||v.thresholdRatio>0.95||typeof v.summaryFallback!=='boolean'||
          !maybeString(v.provider)||!maybeString(v.model)||!maybeString(v.reason)||
          !maybeCount(v.windowTokens)||!maybeCount(v.thresholdTokens)||!maybeCount(v.reservedOutputTokens)||
          !count(v.usedTokens)||!maybeCount(v.projectedTokens)||!maybeCount(v.admissionTokens)||!Array.isArray(v.logs)||v.logs.length>40)throw Error()
        if(v.logs.some(e=>!record(e)||typeof e.phase!=='string'||
          !maybeString(e.trigger)||!maybeString(e.attempt)||!maybeString(e.reason)||
          !maybeCount(e.before)||!maybeCount(e.after)||
          !((typeof e.timestamp==='string'||typeof e.timestamp==='number')&&Number.isFinite(new Date(e.timestamp).getTime()))))throw Error()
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
    const td = { textAlign:'start', padding:'6px 8px', verticalAlign:'top', whiteSpace:'nowrap' }

    const idleModel = {getSnapshot:()=>undefined, subscribe:()=>()=>{}}
    function SessionCard({ id, useSessionAccess, read, perform, writeBusy, epoch, modelSource, t }) {
      const source = modelSource(id) || idleModel
      const selection = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
      const selectedModel = selection?.next || selection?.lastUsed
      const modelKey = JSON.stringify([selectedModel?.provider, selectedModel?.model, selectedModel?.reasoningEffort])
      const allowed = useSessionAccess(id, 'ctxModPanel/read')
      const writable = useSessionAccess(id, 'commands/execute')
      const [data, setData] = useState(null), [sample, setSample] = useState(null), [value, setValue] = useState('')
      const [reading, setReading] = useState(false), [readError, setReadError] = useState('')
      const [opError, setOpError] = useState(''), [notice, setNotice] = useState('')
      const [confirm, setConfirm] = useState(null)
      const query=useRef({generation:0,controller:null}), alive=useRef(false), permitted=useRef(allowed)
      permitted.current=allowed
      const current=useRef({modelKey,epoch});current.current={modelKey,epoch}
      const edited=!!data&&(percent(value)===null||Math.abs(percent(value)-data.thresholdRatio*100)>1e-8)
      const polling=useRef(false);polling.current=!reading&&!writeBusy&&!edited&&!confirm
      // Refresh only a visible, idle card; do not overwrite someone's draft.
      // A manual/status refresh is still available, and writes compare the host
      // value atomically to avoid losing another browser's accepted settings.
      useEffect(()=>{
        if(!allowed||typeof setInterval!=='function')return
        const timer=setInterval(()=>{
          if(polling.current && (typeof document==='undefined'||document.visibilityState==='visible'))void refresh()
        },15000)
        return()=>clearInterval(timer)
      },[id,allowed])
      function cancelRead(){++query.current.generation;query.current.controller?.abort();query.current.controller=null}
      useEffect(()=>{alive.current=true;return()=>{alive.current=false;cancelRead()}},[])
      async function refresh() {
        if(!permitted.current||!alive.current)return
        cancelRead()
        const token=query.current.generation, controller=new AbortController()
        query.current.controller=controller
        const stamp={...current.current}
        setReading(true);setReadError('');setConfirm(null)
        try {
          const next=status(await read(id,controller.signal),t('missing'))
          if(query.current.generation!==token||!permitted.current||!alive.current)return
          setData(next);setSample({...stamp,at:typeof next.measuredAt==='number'&&Number.isFinite(next.measuredAt)?next.measuredAt:new Date().toISOString()});setValue(String(Number((100*next.thresholdRatio).toFixed(4))))
        } catch(e) {
          if(query.current.generation===token&&alive.current&&permitted.current)
            setReadError(e?.code==='ctxModPanel/not-ctx'?t('notCtx'): ['ctxModPanel/inactive','ctxModPanel/closed'].includes(e?.code)?t('inactive'):String(e?.message||e))
        } finally {
          if(query.current.generation===token&&alive.current)setReading(false)
        }
      }
      useEffect(()=>{
        let active=true
        if(allowed)Promise.resolve().then(()=>{if(active)void refresh()})
        else {setData(null);setSample(null);setValue('');setReadError('');setOpError('');setNotice('');setConfirm(null);setReading(false)}
        return()=>{active=false;cancelRead()}
      },[id,allowed,modelKey,epoch])
      // Reads may be invalidated by model selection or permissions; accepted
      // writes may not. The controller above this card holds a separate global
      // mutation lock and bumps epoch at settlement. This also refreshes the
      // next selected card, because the ratio is shared between Sessions.
      const fresh=!!data&&!readError&&sample?.modelKey===modelKey&&sample?.epoch===epoch
      const controls=allowed&&writable&&fresh&&!reading&&!writeBusy
      async function action(line, label) {
        if(!controls)return
        setConfirm(null);setOpError('');setNotice('')
        try{
          const result=await perform(id,line)
          if(alive.current&&permitted.current)setNotice(label+(result&&line==='/ctx-mod compact'?' '+result:''))
        }catch(e){
          if(alive.current&&permitted.current)setOpError(String(e?.message||e))
        }
        // perform bumps epoch even on failure/uncertain delivery; newest
        // model/current Session is independently read by the effect.
      }
      if (!allowed) return h('p', {role:'status'}, t('forbidden'))
      const n = percent(value)
      const shown = number => Number.isFinite(number) ? num(number) + ' ' + t('tokens') : t('unknown')
      const pair = (key, v) => h('div', {key}, h('dt', null, t(key)), h('dd', {style:{margin:0,fontWeight:600}}, v))
      const logs = (data?.logs || []).slice(-40).slice().sort((a,b) => new Date(b.timestamp)-new Date(a.timestamp))
      const logLabel = (type, value) => {
        const key = type+'.'+value
        return Object.hasOwn(en,key) ? t(key) : String(value ?? '—')
      }
      const logRows = logs.map((e, i) => h('tr', {key:String(e.attempt ?? '')+'-'+i},
        h('td',{style:td},time(e.timestamp)),h('td',{style:td},logLabel('trigger',e.trigger)),
        h('td',{style:td},logLabel('phase',e.phase)), h('td',{style:td},num(e.before)), h('td',{style:td},num(e.after)),
        h('td',{style:{...td,whiteSpace:'normal',overflowWrap:'anywhere'}},
          e.reason ? String(e.reason) : '—',
          h('details',null,h('summary',null,t('more')),h('pre',{style:{whiteSpace:'pre-wrap'}},JSON.stringify(e,null,2))))))
      return h('div', {'aria-busy':reading||writeBusy, style:section},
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
            pair('capacity',shown(data.windowTokens)), pair('current',num(data.thresholdRatio*100)+'%'),
            pair('effective',shown(data.thresholdTokens)), pair('reserve',shown(data.reservedOutputTokens)), pair('usage',shown(data.usedTokens)),
            pair('projected',shown(data.projectedTokens)), pair('admitted',shown(data.admissionTokens)), pair('fallback',data.summaryFallback===true?t('fallbackOn'):data.summaryFallback===false?t('fallbackOff'):t('unknown'))),
          data.reason && h('p',null,String(data.reason)),
          h('form',{style:section,onSubmit:e=>{e.preventDefault();if(n!==null && controls) void action('/ctx-mod threshold '+n+'% if '+data.thresholdRatio,t('updated'))}},
            h('label',{htmlFor:'ctx-mod-threshold'}, t('threshold')),
            h('div',{style:row},h(Input,{id:'ctx-mod-threshold',type:'number',min:5,max:95,step:'any',required:true,
              value,disabled:!controls,'aria-describedby':'ctx-mod-help',onChange:e=>setValue(e.target.value),style:{maxWidth:'9rem'}}),
            h(Button,{type:'submit',disabled:!controls || n===null || Math.abs(n-data.thresholdRatio*100)<1e-8},t('save'))),
            h('small',{id:'ctx-mod-help'},t('minmax'))),
          h('div',{style:row},confirm==='fallback'
            ? h(React.Fragment,null,h('strong',null,t('fallbackConfirm')),
              h(Button,{type:'button',disabled:!controls,onClick:()=>action('/ctx-mod fallback on if off',t('savedFallback'))},t('yes')),
              h(Button,{type:'button',onClick:()=>setConfirm(null)},t('cancel')))
            : data.summaryFallback
              ? h(Button,{type:'button',disabled:!controls,onClick:()=>action('/ctx-mod fallback off if on',t('savedFallback'))},t('disableFallback'))
              : h(Button,{type:'button',disabled:!controls,onClick:()=>setConfirm('fallback')},t('enableFallback'))),
          h('div',{style:row},confirm==='compact' ? h(React.Fragment,null,h('strong',null,t('confirm')),
            data.summaryFallback&&h('p',null,t('manualFallback')),
            h(Button,{type:'button',disabled:!controls,onClick:()=>action('/ctx-mod compact',t('submitted'))},t('yes')),
            h(Button,{type:'button',onClick:()=>setConfirm(null)},t('cancel')))
            : h(Button,{type:'button',disabled:!controls,onClick:()=>setConfirm('compact')},t('compact'))),
          h('h3',null,t('log')),
          logs.length ? h('div',{style:{overflowX:'auto'}},h('table',{style:{width:'100%',borderCollapse:'collapse'}},
            h('thead',null,h('tr',null,...['time','trigger','phase','before','after','detail'].map(k=>h('th',{key:k,scope:'col',style:td},t(k))))),
            h('tbody',null,...logRows))) : h('p',null,t('none'))))
    }
    // Module-owned rather than card-owned: a settled write is not lost when
    // the user switches Sessions or leaves and reopens the Plugins panel.
    let mutations={busy:false,epoch:0}
    const observers=new Set()
    const mutationStore={getSnapshot:()=>mutations,subscribe:f=>{observers.add(f);return()=>observers.delete(f)}}
    function publishMutation(next){mutations=next;for(const f of [...observers])f()}
    function Settings({ useSessions, useSessionAccess, run, read, modelSource, t }) {
      const {busy:writeBusy,epoch}=useSyncExternalStore(mutationStore.subscribe,mutationStore.getSnapshot,mutationStore.getSnapshot)
      async function perform(id,line){
        if(mutations.busy)throw Error(t('writeRunning'))
        publishMutation({...mutations,busy:true})
        try{return await run(id,line)}
        finally{publishMutation({busy:false,epoch:mutations.epoch+1})}
      }
      const list = useSessions(s=>s)
      const [picked, setPicked] = useState('')
      const main = list.ids.find(id=>(list.byId[id]?.retainedBy?.mainView ?? 0)>0)
      const id = list.ids.includes(picked) ? picked : (main || (list.ids.length === 1 ? list.ids[0] : ''))
      return h('section',{'aria-label':t('heading'),style:section},
        h('h2',null,t('heading')), h('p',null,t('note')),
        h('label',{htmlFor:'ctx-mod-session'},t('session')),
        h('select',{id:'ctx-mod-session',value:id,onChange:e=>setPicked(e.target.value),style:{maxWidth:'100%'}},
          h('option',{value:'',disabled:true},t('pick')), ...list.ids.map(s=>h('option',{key:s,value:s},(list.byId[s]?.displayTitle || s)+' · '+s.slice(-8)))),
        id ? h(SessionCard,{key:id,id,useSessionAccess,read,perform,writeBusy,epoch,modelSource,t}) : h('p',null,t('pick')),
        h('small',null,t('ready')))
    }
    function Panel(props) {
      return props.view === 'summary' ? props.t('intro') : h(Settings,props)
    }
    async function apply(ctx) {
      await ctx.remote.$mount({package:pkg,descriptors:[descriptor]})
      ctx.inject(['remote:ctxModPanel'],scope=>{
        scope.effect(()=>scope.locale.register(ns,{en,zh}), 'dsh-ctx-mod: panel language')
        scope.slots.inject('plugins.bundle.config',()=>scope.slots.register({
          name:'plugins.bundle.config',key:pkg,locale:ns,
          inject:()=>({run:(id,line)=>command(scope.remote.commands,id,line),read:(id,signal)=>readStatus(scope.remote.ctxModPanel,id,signal),
            modelSource:id=>scope.sessions.binding(id)?.session.projections.faceOf('modelSelection')})
        }, Panel))
      })
    }
    return {inject:['slots','locale','sessions','remote','remote:commands'],apply}
  },
})
