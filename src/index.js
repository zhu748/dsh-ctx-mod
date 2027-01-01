// Root discovery row also supplies the Web client deal. Web presets own their
// isolated compaction service; mounting a second global engine breaks isolation.
import CtxModEngine from './host/index.js'
export const name='dsh-ctx-mod'
export function apply(ctx) {
  const bundles=ctx.get('profileContext')?.startedBundles??[]
  if(!bundles.some(x=>x==='@deepseek-ai/dsh-web-app'||x==='@deepseek-ai/dsh-sdk-preset')) ctx.use(CtxModEngine)
}
