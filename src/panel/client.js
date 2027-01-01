/* Browser half. Built-in loader contract: docs/cookbook/adding-a-settings-card.md.
 * Kept in its published lazy-CJS form: no separate build, React copy or backend.
 * The global Plugins page retains the current Session; every read/write is scoped
 * to an explicit Session via the same authenticated command RPC as the composer.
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
      reserve: 'Reserved output', fallback: 'Model-summary fallback', fallbackOn: 'On (may use model quota if the ledger is incomplete)', fallbackOff: 'Off (retain context on failure)', usage: 'Estimated context', unknown: 'Not reported', tokens: 'tokens', sample: 'Read at',
      compact: 'Compact now', confirm: 'Compact this Session now?', yes: 'Confirm', cancel: 'Cancel',
      log: 'Recent compactions', none: 'No compaction recorded for this Session.',
      time: 'Time', trigger: 'Trigger', phase: 'Result', before: 'Before (est.)', after: 'After (est.)', detail: 'Details',
      forbidden: 'You do not have permission to run commands on this Session.',
      updated: 'Settings saved.', submitted: 'Command completed. See the latest host log below.',
      failed: 'Host error', stale: 'The latest read failed. Values below are from the last successful read.',
      more: 'Raw audit metadata', ready: 'Data refreshes on opening or on request, not by background polling.',
      'phase.start':'start','phase.success':'success','phase.failure':'failure','phase.fallback':'fallback','phase.no-change':'no-change','phase.interrupted':'interrupted','phase.recovered':'recovered',
      'trigger.manual':'manual','trigger.pressure':'pressure','trigger.model-switch':'model-switch','trigger.context-overflow':'context-overflow','trigger.model-request':'model-request',
      missing: 'Missing or unsupported host status. Use /ctx-mod in the conversation.',
    }
    const zh = {
      intro: '免摘要的上下文压缩', heading: '上下文压缩', session: '查看会话', pick: '请选择会话',
      note: '比例由同一 DSH_HOME 下的会话共用；模型容量、实际阈值、上下文用量和日志属于选中的会话。',
      loading: '正在读取宿主…', refresh: '刷新宿主数据', retry: '重试', save: '保存比例',
      threshold: '自动压缩比例（%）', minmax: '输入 5 到 95。实际触发值以宿主对当前模型返回的 token 数为准。',
      current: '已生效比例', model: '模型', capacity: '上下文容量', effective: '实际触发阈值',
      reserve: '输出预留', fallback: '宿主模型摘要回退', fallbackOn: '开启（记录不全时可能产生模型调用和费用）', fallbackOff: '关闭（失败时保留原上下文）', usage: '上下文估算', unknown: '宿主未报告', tokens: 'token', sample: '读取时间',
      compact: '立即压缩', confirm: '确认立即压缩此会话？', yes: '确认压缩', cancel: '取消',
      log: '最近的压缩记录', none: '此会话尚无压缩记录。',
      time: '时间', trigger: '触发原因', phase: '执行状态', before: '压缩前（估算）', after: '压缩后（估算）', detail: '说明',
      forbidden: '当前账户没有在此会话执行命令的权限。',
      updated: '设置已保存。', submitted: '命令已完成，请查看下方最新宿主记录。',
      failed: '宿主错误', stale: '本次读取失败，以下是上次成功读取的数据。',
      more: '查看审计元数据', ready: '打开、切换会话或手动刷新时读取宿主数据，不在后台轮询。',
      'phase.start':'已开始','phase.success':'成功','phase.failure':'失败','phase.fallback':'回退','phase.no-change':'未变更','phase.interrupted':'已中断','phase.recovered':'已恢复',
      'trigger.manual':'手动触发','trigger.pressure':'达到自动阈值','trigger.model-switch':'切换模型','trigger.context-overflow':'上下文溢出','trigger.model-request':'模型申请',
      missing: '宿主状态缺失或格式不兼容；可在会话中使用 /ctx-mod。',
    }

    function percent(text) {
      // Strict manual entry: never interpolate arbitrary text into a command.
      if (typeof text !== 'string' || !/^\d+(?:\.\d{1,4})?$/.test(text.trim())) return null
      const n = Number(text)
      return Number.isFinite(n) && n >= 5 && n <= 95 ? n : null
    }
    function status(text, invalid) {
      let v
      try { v = JSON.parse(text) } catch { throw new Error(invalid) }
      if (v == null || typeof v !== 'object' || typeof v.thresholdRatio !== 'number' ||
          v.thresholdRatio < 0.05 || v.thresholdRatio > 0.95 || !Array.isArray(v.logs)) throw new Error(invalid)
      return v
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
    function SessionCard({ id, useSessionAccess, run, modelSource, t }) {
      const source = modelSource(id) || idleModel
      const selection = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
      const selectedModel = selection?.next || selection?.lastUsed
      const modelKey = JSON.stringify([selectedModel?.provider, selectedModel?.model])
      const allowed = useSessionAccess(id, 'commands/execute')
      const [data, setData] = useState(null), [at, setAt] = useState(null), [value, setValue] = useState('')
      const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
      const [confirm, setConfirm] = useState(false)
      const generation = useRef(0), pending = useRef(false)
      async function action(line, label) {
        if (!allowed || pending.current) return
        const token = ++generation.current
        pending.current = true
        setBusy(true); setError(''); setNotice(''); setConfirm(false)
        try {
          if (line) {
            const result = await run(id, line)
            if (token !== generation.current) return
            setNotice(label + (result && line === '/ctx-mod compact' ? ' ' + result : ''))
          }
          const next = status(await run(id, '/ctx-mod json'), t('missing'))
          if (token !== generation.current) return
          setData(next); setAt(new Date().toISOString()); setValue(String(Number((100*next.thresholdRatio).toFixed(4))))
        } catch (e) {
          if (token === generation.current) setError(String(e?.message || e))
        } finally {
          if (token === generation.current) { pending.current = false; setBusy(false) }
        }
      }
      useEffect(() => {
        // Defer the read by a microtask: StrictMode's throwaway mount creates no command.
        let active = true
        if (allowed) Promise.resolve().then(() => { if (active) void action(null, '') })
        return () => { active = false; ++generation.current; pending.current = false }
      }, [id, allowed, modelKey])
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
      return h('div', {'aria-busy':busy, style:section},
        h('div',{style:row}, h(Button,{type:'button',disabled:busy,onClick:()=>action(null,'')},t('refresh')),
          h('small',null,busy ? t('loading') : (at ? t('sample')+' '+time(at) : ''))),
        error && h('p',{role:'alert'}, t('failed')+': '+error+(data ? ' '+t('stale') : '')),
        notice && h('p',{role:'status'},notice),
        data && h(React.Fragment,null,
          h('dl',{style:field},
            pair('model',[data.provider,data.model].filter(Boolean).join(' / ') || t('unknown')),
            pair('capacity',shown(data.windowTokens)), pair('current',num(data.thresholdRatio*100)+'%'),
            pair('effective',shown(data.thresholdTokens)), pair('reserve',shown(data.reservedOutputTokens)), pair('usage',shown(data.usedTokens)),
            pair('fallback',data.summaryFallback===true?t('fallbackOn'):data.summaryFallback===false?t('fallbackOff'):t('unknown'))),
          data.reason && h('p',null,String(data.reason)),
          h('form',{style:section,onSubmit:e=>{e.preventDefault();if(n!==null && !busy) void action('/ctx-mod threshold '+n+'%',t('updated'))}},
            h('label',{htmlFor:'ctx-mod-threshold'}, t('threshold')),
            h('div',{style:row},h(Input,{id:'ctx-mod-threshold',type:'number',min:5,max:95,step:'any',required:true,
              value,disabled:busy,'aria-describedby':'ctx-mod-help',onChange:e=>setValue(e.target.value),style:{maxWidth:'9rem'}}),
            h(Button,{type:'submit',disabled:busy || n===null || Math.abs(n-data.thresholdRatio*100)<1e-8},t('save'))),
            h('small',{id:'ctx-mod-help'},t('minmax'))),
          h('div',{style:row},confirm ? h(React.Fragment,null,h('strong',null,t('confirm')),
            h(Button,{type:'button',disabled:busy,onClick:()=>action('/ctx-mod compact',t('submitted'))},t('yes')),
            h(Button,{type:'button',onClick:()=>setConfirm(false)},t('cancel')))
            : h(Button,{type:'button',disabled:busy,onClick:()=>setConfirm(true)},t('compact'))),
          h('h3',null,t('log')),
          logs.length ? h('div',{style:{overflowX:'auto'}},h('table',{style:{width:'100%',borderCollapse:'collapse'}},
            h('thead',null,h('tr',null,...['time','trigger','phase','before','after','detail'].map(k=>h('th',{key:k,scope:'col',style:td},t(k))))),
            h('tbody',null,...logRows))) : h('p',null,t('none'))))
    }
    function Settings({ useSessions, useSessionAccess, run, modelSource, t }) {
      const list = useSessions(s=>s)
      const [picked, setPicked] = useState('')
      const main = list.ids.find(id=>(list.byId[id]?.retainedBy?.mainView ?? 0)>0)
      const id = list.ids.includes(picked) ? picked : (main || (list.ids.length === 1 ? list.ids[0] : ''))
      return h('section',{'aria-label':t('heading'),style:section},
        h('h2',null,t('heading')), h('p',null,t('note')),
        h('label',{htmlFor:'ctx-mod-session'},t('session')),
        h('select',{id:'ctx-mod-session',value:id,onChange:e=>setPicked(e.target.value),style:{maxWidth:'100%'}},
          h('option',{value:'',disabled:true},t('pick')), ...list.ids.map(s=>h('option',{key:s,value:s},(list.byId[s]?.displayTitle || s)+' · '+s.slice(-8)))),
        id ? h(SessionCard,{key:id,id,useSessionAccess,run,modelSource,t}) : h('p',null,t('pick')),
        h('small',null,t('ready')))
    }
    function Panel(props) {
      return props.view === 'summary' ? props.t('intro') : h(Settings,props)
    }
    function apply(ctx) {
      ctx.effect(()=>ctx.locale.register(ns,{en,zh}), 'dsh-ctx-mod: panel language')
      ctx.slots.inject('plugins.bundle.config',()=>ctx.slots.register({
        name:'plugins.bundle.config',key:pkg,locale:ns,
        inject:()=>({run:(id,line)=>command(ctx.remote.commands,id,line),
          modelSource:id=>ctx.sessions.binding(id)?.session.projections.faceOf('modelSelection')})
      }, Panel))
    }
    return {inject:['slots','locale','sessions','remote','remote:commands'],apply}
  },
})
