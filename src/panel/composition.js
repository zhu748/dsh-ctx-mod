// DSH 0.4.1-alpha.2: the effective Loader group holds the composed entry
// list before any child loads. Never reconstruct tools from stock templates;
// respect profile, home and overlay edits to the actual ptc declaration.
const entryKey=Symbol.for('cordis.entry')
export function loaderEntry(ctx) { return ctx[entryKey]??ctx.fiber?.entry }
export function effectiveRows(ctx) { return loaderEntry(ctx)?.parent?.data??[] }
export function rowDisabled(row,ctx) {
  if(!row)return true
  if(row.disabled&&typeof row.disabled.__jsExpr==='string'){
    const entry=loaderEntry(ctx)
    if(!entry?.evaluate)throw Error('Cannot evaluate Loader condition')
    return Boolean(entry.evaluate(row.disabled.__jsExpr))
  }
  return Boolean(row.disabled)
}
export function usesPresetPlane(rows,bundles,isDisabled=row=>Boolean(row.disabled)) {
  return bundles.includes('@deepseek-ai/dsh-web-app') || bundles.includes('@deepseek-ai/dsh-sdk-preset') ||
    rows.some(x=>x?.name==='@deepseek-ai/dsh-agent-preset' && !isDisabled(x))
}
export function derivePreset(rows,isDisabled=row=>Boolean(row.disabled)) {
  const all=rows.filter(x=>x?.id==='preset-ptc' && x.name==='@deepseek-ai/dsh-agent-preset')
  if(all.length!==1)throw Error('找不到唯一生效的 Agent Mode (ptc) 定义；请显式配置兼容 CTX 预设，不猜测工具/权限。')
  const source=all[0], definition=source.config
  if(isDisabled(source)||!definition||definition.id!=='ptc'||definition.availability!==undefined||!Array.isArray(definition.plugins))
    throw Error('Agent Mode 的预设已关闭、隐藏或不兼容；不创建 CTX 预设以免恢复用户已禁用的能力。')
  const plugins=structuredClone(definition.plugins)
  const groups=plugins.filter(x=>x.id==='compaction' && x.group===true && x.isolate?.compaction===true)
  if(groups.length!==1||isDisabled(groups[0])||!Array.isArray(groups[0].config))
    throw Error('找不到启用的 DSH 隔离 compaction 组；保留现有预设。')
  const group=groups[0]
  const engines=group.config.filter(x=>x.id==='compaction-basic'&&x.name==='@deepseek-ai/dsh-compaction-basic')
  if(engines.length!==1 || isDisabled(engines[0]) || (engines[0].config!==undefined && JSON.stringify(engines[0].config)!=='{}'))
    throw Error('内置压缩引擎被禁用、自定义或未找到；不替换它、不添加任何其他工具。')
  engines[0].name='dsh-ctx-mod/engine'
  delete engines[0].config // stock schema is not the CTX engine policy
  return {id:'ctx-mod',name:'CTX 编码',description:'继承当前 Agent Mode 工具和禁用项，替换上下文压缩引擎',order:definition.order??1,plugins}
}

// New sessions use the latest source preset. Existing sessions keep their
// retained revision as in native DSH. The registry disposer retires rather
// than edits those sessions' historical composition identity.
export function mountDerivedPreset(ctx) {
  let dispose, previous, chain=Promise.resolve(), stopped=false
  async function reconcile() {
    if(stopped)return
    let definition, issue, fingerprint
    try {
      definition=derivePreset(effectiveRows(ctx),row=>rowDisabled(row,ctx))
      fingerprint=JSON.stringify(definition)
    } catch(error) {
      issue=String(error?.message??error);fingerprint='error:'+issue
    }
    if(fingerprint===previous)return
    if(dispose){await dispose();dispose=undefined;previous=undefined}
    if(stopped)return
    if(issue){previous=fingerprint;ctx.logger.warn('dsh-ctx-mod: '+issue);return}
    try {dispose=await ctx.agentPresets.register(definition);previous=fingerprint}
    catch(error) {ctx.logger.warn('dsh-ctx-mod: CTX 预设注册失败：'+String(error?.message??error))}
  }
  function changed() {
    chain=chain.catch(()=>{}).then(reconcile)
    return chain
  }
  // A declarative preset change disposes its previous Loader fiber. A disable
  // also emits internal/plugin; rederive using the complete updated parent list.
  ctx.on('loader/partial-dispose', entry=>{if(entry?.options?.id==='preset-ptc')void changed()})
  ctx.on('internal/plugin',fiber=>{if(fiber?.entry?.options?.id==='preset-ptc')void changed()})
  return ctx.effect(async function*(){
    yield async()=>{stopped=true;await chain;if(dispose)await dispose()}
    await changed()
  },'dsh-ctx-mod: derived Agent Mode')
}
