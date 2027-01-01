// DSH routes may change within a session. Never estimate an unknown model's window.
export function parseThreshold(value) {
  if (typeof value !== 'string' || !/^(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(value)) throw Error('阈值格式错误：例如 80% 或 0.8');
  const ratio = value.endsWith('%') ? Number(value.slice(0,-1))/100 : Number(value);
  if (!Number.isFinite(ratio) || ratio < 0.05 || ratio > 0.95) throw Error('阈值范围为 5%–95%（0.05–0.95）');
  return ratio;
}
export function pressureThreshold(capacity, ratio, reserve=0) {
  if (!Number.isSafeInteger(capacity) || capacity <= 0) return null;
  if (!Number.isSafeInteger(reserve)||reserve<0||reserve>=capacity) return null;
  // Live plugin policy (the stock summarizer instead keeps fixed headroom):
  // reserve the host-advertised output cap while also respecting the user's ratio.
  return Math.max(1,Math.min(Math.floor(capacity*ratio),capacity-reserve));
}
export function routeHeader(previous, selected) {
  const config = previous?.config;
  if (!config || !selected?.provider || !selected?.model) return previous;
  if (config.provider===selected.provider && config.model===selected.model) return previous;
  const next = {...config, ...selected};
  if (selected.reasoningEffort===undefined) delete next.reasoningEffort;
  if (previous.adapterDefaults?.maxTokens) delete next.maxTokens;
  const header = {...previous, config:next}; delete header.adapterDefaults; return header;
}
// Select a surface-position prefix of answered exchanges. Never split a tool call,
// include a system message, or consume the newest unanswered prompt/tool results.
// A high checkpoint seq can precede a lower raw seq; numeric min/max is invalid.
export async function answeredSpan(session, measurement, balancedAfter) {
  const seqs = [...session.surface.nodes];
  if (!seqs.length) return null;
  const matches = () => seqs.length===session.surface.nodes.length && seqs.every((s,i)=>session.surface.nodes[i]===s);
  if (seqs.length !== measurement.nodes.length || !seqs.every((s,i)=>measurement.nodes[i]?.seq===s))
    throw Error('宿主计量与 surface 不一致，未改动上下文');
  const events = await session.readEvents();
  if (!matches()) throw Error('选区计算时会话已更改，未改动上下文');
  const first = events[seqs[0]]?.type==='system/message' ? 1 : 0;
  if (seqs.some(s=>events[s]?.seq!==s)) throw Error('会话历史存在缺口，未改动上下文');
  // Stop at the latest model-visible assistant message. Tool groups immediately
  // after that message have not yet been observed by another assistant step.
  for (let i=seqs.length-1; i>=first; --i) {
    const ev=events[seqs[i]];
    if (ev.type!=='assistant/message' || !session.deriveEventMessage(ev)) continue;
    if (balancedAfter(session,seqs[i])) return {
      start:seqs[first],end:seqs[i],seqs:seqs.slice(first,i+1),
      tokens:measurement.nodes.slice(first,i+1).reduce((a,v)=>a+v.tokens,0)
    };
    // This assistant requested tools. Its preceding answered tool-result
    // group is now safe, without taking the unread call into the checkpoint.
    for (let j=i-1;j>=first;j--) {
      const prev=events[seqs[j]];
      if (prev.type==='tool/result' && balancedAfter(session,seqs[j])) return {
        start:seqs[first],end:seqs[j],seqs:seqs.slice(first,j+1),
        tokens:measurement.nodes.slice(first,j+1).reduce((a,v)=>a+v.tokens,0)
      };
      if (prev.type==='assistant/message') break;
    }
  }
  return null;
}
export function causeText(error) {
  const parts=[];const seen=new Set();let e=error;
  while (e!=null && !seen.has(e) && parts.length<5) {
    seen.add(e);const m=String(e.message??e);if(parts.at(-1)!==m)parts.push(m);e=e.cause;
  }
  return parts.join(': ').slice(0,800);
}


// Count settled model requests, not tool calls or every request/header (which
// is deduplicated by DSH). A checkpoint is the durable replacement user node,
// not an opening/closing bracket or a failed summary.
export function modelRequestGate(events, pressure, now=Date.now()) {
  let settled=0,recent=0;
  for(const e of events){
    if(e.type==='assistant/message'||e.type==='assistant/attempt')settled++;
    else if(e.type==='user/message'&&e.data?.source?.kind==='compact-checkpoint'){
      if(e.time>now-3600000 && e.time<=now)recent++;
      settled=0;
    }
  }
  if(recent>=4)throw Error('模型换窗申请被拒：最近一小时已成功换窗 '+recent+' 次（上限 4）');
  const near=Number.isSafeInteger(pressure.thresholdTokens)&&pressure.usedTokens>=pressure.thresholdTokens;
  if(settled<30&&!near)throw Error('模型换窗申请被拒：当前窗口仅 '+settled+' 次已结算模型请求，须到 30 次，或已达到本模型实际阈值');
}
export function allowsHostFallback(enabled,error,signal) {
  return enabled===true && error?.code==='CTX_MOD_LEDGER_STALE' && !signal?.aborted;
}
