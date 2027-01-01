// One discovery/lifetime row. For flat profiles stock is disabled only when
// this replacement row is configured on; preset-backed profiles retain their
// original stock modes and a distinct dynamically derived CTX mode.
import CtxModEngine,{installSummaryFence} from './host/index.js'
import { runtime } from './runtime.js'
import { CtxModPanelRemote } from './panel/remote.js'
import { effectiveRows, usesPresetPlane, rowDisabled, mountDerivedPreset } from './panel/composition.js'
export const name='dsh-ctx-mod'
export function apply(ctx) {
  const bundles=ctx.get('profileContext')?.startedBundles??[]
  const rows=effectiveRows(ctx)
  // Host deletion events announce only confirmed gone ids; the host does not
  // await this notification. Keep the listener on this root, not a Session's
  // preset whose revision may already have retired.
  ctx.on('workspace/session-deleted', async({sessionIds})=>{await runtime.removeSessions(sessionIds)})
  if(usesPresetPlane(rows,bundles,row=>rowDisabled(row,ctx))){
    installSummaryFence(ctx) // LLM owns this waterfall at its root, not the preset revision.
    ctx.inject(['agentPresets'],child=>mountDerivedPreset(child))
    if(bundles.includes('@deepseek-ai/dsh-web-app'))ctx.use(CtxModPanelRemote)
    else ctx.logger.info('dsh-ctx-mod: scoped mode available; explicitly select agent-preset-registry default: ctx-mod for SDK-preset. Existing defaults are not modified.')
    return
  }
  const stock=rows.find(x=>x?.id==='compaction-basic')
  if(!stock || stock.name!=='@deepseek-ai/dsh-compaction-basic' || (stock.config!=null&&JSON.stringify(stock.config)!=='{}') || !rowDisabled(stock,ctx)){
    ctx.logger.warn('dsh-ctx-mod: no disabled compatible stock compaction row found; preserving this profile\'s engine. CTX is not activated.')
    return
  }
  ctx.use(CtxModEngine)
}
