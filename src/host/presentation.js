const pct=n=>n==null?'未知':(Math.round(n*1000)/10)+'%';
const stamp=x=>{const d=new Date(x);return Number.isFinite(d.valueOf())?d.toISOString():'';};
const count=n=>typeof n==='number'?n.toLocaleString('en-US'):'未知';
export function logList(records) {
  if(!records.length)return '当前会话尚无压缩记录。';
  return records.map(x=>[
    stamp(x.timestamp??x.time), x.phase, x.trigger??'',
    count(x.before)+' → '+count(x.after)+' tokens（宿主估算）',
    '阈值 '+count(x.thresholdTokens),x.reason??'',
    x.surfaceChanged===false?'上下文未改动':'',
    x.hostCompactionId?'DSH '+x.hostCompactionId:''
  ].filter(Boolean).join(' · ')).join('\n');
}
export function panelText(p,logs) {
  return ['上下文压缩管理 · dsh-ctx-mod',
    '模型：'+(p.provider??'待定')+' / '+(p.model??'待定'),
    '当前上下文：约 '+count(p.usedTokens)+' / '+count(p.windowTokens)+' tokens（DSH 宿主估算）',
    '配置比例：'+pct(p.thresholdRatio)+'；当前触发阈值：'+count(p.thresholdTokens)+' tokens',
    '宿主模型回退：'+(p.summaryFallback?'已开启（可能产生额外模型费用）':'关闭（默认零额外模型调用）')+'；/ctx-mod fallback on|off',
    p.reason||null,'/ctx-mod threshold 80% 修改全局比例；/ctx-mod compact 手动压缩；/ctx-mod logs 查看本会话日志。',
    '最近记录：'+(logs.length?'\n'+logList(logs.slice(0,3)):'无')].filter(Boolean).join('\n');
}

