import {DEFAULT_THRESHOLD_PERCENT} from '../settings.js';
const percent=new Intl.NumberFormat('en-US',{style:'percent',maximumFractionDigits:12});
const pct=n=>n==null?'未知':percent.format(n);
const stamp=x=>{const d=new Date(x);return Number.isFinite(d.valueOf())?d.toISOString():'';};
const count=n=>typeof n==='number'?n.toLocaleString('en-US'):'未知';
export function logList(records) {
  if(!records.length)return '当前会话尚无压缩记录。';
  return records.map(x=>[
    stamp(x.timestamp??x.time), x.phase, x.trigger??'',x.strategy??'',
    count(x.before)+' → '+count(x.after)+' tokens（宿主估算）',
    x.projectedBefore!=null?'下一请求估算 '+count(x.projectedBefore)+' → '+count(x.projectedAfter):'',
    '阈值 '+count(x.thresholdTokens),x.durability?'持久性:'+x.durability:'',x.reason??'',
    x.surfaceChanged===false?'上下文未改动':'',
    x.hostCompactionId?'DSH '+x.hostCompactionId:''
  ].filter(Boolean).join(' · ')).join('\n');
}
export function panelText(p,logs) {
  return ['上下文压缩管理 · dsh-ctx-mod',
    '模型：'+(p.provider??'待定')+' / '+(p.model??'待定'),
    '当前上下文：约 '+count(p.usedTokens)+' / '+count(p.windowTokens)+' tokens（DSH 宿主估算）',
    '配置比例：'+pct(p.thresholdRatio)+'；当前触发阈值：'+count(p.thresholdTokens)+' tokens',
    p.projectionSource&&p.projectionSource!=='current-surface'?'下一请求估算：'+count(p.projectedTokens)+' tokens；新增入账 '+count(p.admissionTokens)+'；系统增量 '+count(p.systemDeltaTokens)+(p.imageRepriceTokens?'；已有图片重估 '+count(p.imageRepriceTokens):'')+(p.registryDeltaTokens?'；工具目录增量 '+count(p.registryDeltaTokens):'')+(p.runtimeReplayTokens?'；运行时上下文重放 '+count(p.runtimeReplayTokens):'')+(p.switchNoticeTokens?'；模型变更提示 '+count(p.switchNoticeTokens):''):null,
    p.window!=null?'当前窗口 '+count(p.window)+'；上次换窗后已结算 '+count(p.settledRequestsSinceSwitch)+' 次模型请求；最近一小时已换窗 '+(p.switchesLastHourLowerBound?'至少 ':'')+count(p.switchesLastHour)+' 次（模型申请上限 '+count(p.hourlySwitchLimit)+' 次）；活跃任务 '+count(p.activeTasks)+' 项（模型申请通常需 '+count(p.requestCooldown)+' 次请求或已达阈值）':null,
    '本会话宿主模型回退：'+(p.summaryFallback?'已开启（可能产生额外模型费用）':'关闭（默认零额外模型调用）')+'；/ctx-mod fallback on|off',
    p.reason||null,'/ctx-mod threshold '+DEFAULT_THRESHOLD_PERCENT+' 修改全局比例；/ctx-mod compact 手动压缩；/ctx-mod switch 仅用本地模板换窗；/ctx-mod logs 查看本会话日志。账本不足且确需零摘要保底时：/ctx-mod emergency confirm。',
    '最近记录：'+(logs.length?'\n'+logList(logs.slice(0,3)):'无')].filter(Boolean).join('\n');
}

