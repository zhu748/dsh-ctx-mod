import {DEFAULT_THRESHOLD_RATIO,DEFAULT_THRESHOLD_PERCENT} from '../settings.js';
import {hostRead} from '../performance/host-read.js';

// DSH routes may change within a session. Never estimate an unknown model's window.
export function parseThreshold(value) {
  if (typeof value !== 'string' || !/^(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(value)) throw Error('阈值格式错误：例如 '+DEFAULT_THRESHOLD_PERCENT+' 或 '+DEFAULT_THRESHOLD_RATIO);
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
  if (!config || !selected?.provider || !selected?.model || selected===config) return previous;
  const sameRoute=config.provider===selected.provider&&config.model===selected.model;
  // Re-selecting the same model may still change/remove reasoning effort.
  // The loop's ModelSelection is an explicit proposal; a previous adapter
  // default is not an explicit human selection.
  const selectedEffort=selected.reasoningEffort, oldEffort=previous.adapterDefaults?.reasoningEffort?undefined:config.reasoningEffort;
  if(sameRoute&&selectedEffort===oldEffort)return previous;
  const next={...config,provider:selected.provider,model:selected.model},defaults={...(previous.adapterDefaults??{})};
  if(selectedEffort===undefined)delete next.reasoningEffort;else next.reasoningEffort=selectedEffort;
  delete defaults.reasoningEffort;
  if(!sameRoute&&defaults.maxTokens){delete next.maxTokens;delete defaults.maxTokens;}
  const header={...previous,config:next};
  if(Object.keys(defaults).length)header.adapterDefaults=defaults;else delete header.adapterDefaults;
  return header;
}
// An attached DSH agent seeds its FIRST request from the live selection and
// agent.options.maxTokens, even when the session has an older durable header.
// Only the same running instance inherits its own non-adapter controls.
export function proposalHeader(previous, route, initial, options={}) {
  if (!route?.provider || !route?.model) return previous;
  if (!initial && previous?.config) return routeHeader(previous, route);
  const {provider,model,reasoningEffort}=route;
  return {config:{provider,model,...(reasoningEffort!==undefined?{reasoningEffort}:{}),
    ...(options?.maxTokens!==undefined?{maxTokens:options.maxTokens}:{})},
    ...(previous?.tools?{tools:previous.tools}:{})};
}
// Select a surface-position prefix of answered exchanges. Never split a tool call,
// include a system message, or consume the newest unanswered prompt/tool results.
// A high checkpoint seq can precede a lower raw seq; numeric min/max is invalid.
// DSH exposes async range reads. Group near-adjacent positions to avoid reading
// the full immutable transcript or issuing one request per surface item.
export async function readSurfaceEvents(session, seqs, signal) {
  signal?.throwIfAborted();
  const requested=[...new Set(seqs)].sort((a,b)=>a-b), bySeq=new Map();
  const wanted=new Set(requested);
  for(let at=0;at<requested.length;){
    const first=requested[at];let end=at+1;
    while(end<requested.length && requested[end]-requested[end-1]<=32 && requested[end]-first<1024)end++;
    const stop=requested[end-1]+1, rows=await hostRead((a,b)=>session.readEvents(a,b),first,stop,signal);
    signal?.throwIfAborted();
    for(const event of rows) if(event&&wanted.has(event.seq))bySeq.set(event.seq,event);
    for(let i=at;i<end;i++)if(!bySeq.has(requested[i]))throw Error('会话历史存在缺口，未改动上下文');
    at=end;
  }
  return bySeq;
}
export async function answeredSpan(session, measurement, balancedAfter, keepUnread=true, signal, {nativeIdle=false,groupImages=false}={}) {
  const seqs = [...session.surface.nodes];
  if (!seqs.length) return null;
  const matches = () => seqs.length===session.surface.nodes.length && seqs.every((s,i)=>session.surface.nodes[i]===s);
  if (seqs.length !== measurement.nodes.length || !seqs.every((s,i)=>measurement.nodes[i]?.seq===s))
    throw Error('宿主计量与 surface 不一致，未改动上下文');
  const events=await readSurfaceEvents(session,seqs,signal);
  if (!matches()) throw Error('选区计算时会话已更改，未改动上下文');
  const first=events.get(seqs[0])?.type==='system/message'?1:0;
  const isReply=i=>events.get(seqs[i]).type==='assistant/message'&&session.deriveEventMessage(events.get(seqs[i]))!==null;
  const ai=seqs.findLastIndex((_seq,i)=>isReply(i)), ti=seqs.findLastIndex(seq=>events.get(seq).type==='tool/result');
  const unread=keepUnread&&ai>=0&&ti>=ai&&balancedAfter(session,seqs[ti])?ai:undefined;
  // DSH can put a visible but unfinished reply on the surface after
  // cancellation or an output cap. A visible block is not proof the user
  // got an answer. If no later completed answer supersedes it, keep the
  // whole unfinished exchange (including tool steps and the exact prompt).
  let partial=false,through=seqs.length-1;
  for(let i=seqs.length-1;i>=first;i--){
    const ev=events.get(seqs[i]);
    if(ev.type!=='assistant/message')continue;
    const data=ev.data,finish=data?.stream?.findLast(r=>r?.type==='chunk'&&r.chunk?.type==='finish')?.chunk.reason;
    if(data?.interrupted===true||finish?.kind==='max-tokens'){partial=true;through=first-1;continue;}
    const message=session.deriveEventMessage(ev);
    if(!message||message.content?.some(b=>b.type==='tool-call'))continue;
    if(partial)through=i;
    break;
  }
  for(let cutoff=unread??seqs.length;cutoff>first;cutoff--){
    const i=cutoff-1, ev=events.get(seqs[i]);
    const answered=isReply(i)||ev.type==='tool/result'||(cutoff===unread&&!(ev.type==='user/message'&&ev.data?.source?.kind==='compact-checkpoint'));
    if(!answered||!balancedAfter(session,seqs[i]))continue;
    if(i>through){
      // Unlike automatic compactRegion, DSH idle maintenance chose its
      // range before invoking us; never render a smaller prefix to replace
      // its larger region. Refuse rather than quietly consume a partial.
      if(nativeIdle)throw Error('原生手动选区包含未完成的回复；完整保留原始请求与部分回复，请先继续该任务');
      continue;
    }
    const selected=seqs.slice(first,i+1);
    let imageGroups;
    // Only an actually removed image can change prices of the retained
    // occurrences. Keep ordered references, never attachment contents.
    if(groupImages&&selected.some(seq=>{
      const data=events.get(seq).data;
      return (data?.message??data)?.content?.some(b=>b.type==='image');
    })){
      imageGroups=[[],[],[]];
      for(let n=0;n<seqs.length;n++){
        const msg=session.deriveEventMessage(events.get(seqs[n]));
        for(const block of msg?.content??[])if(block.type==='image')imageGroups[n<first?0:n<=i?1:2].push(block);
      }
    }
    return {
      start:seqs[first],end:seqs[i],seqs:selected,...(imageGroups?{imageGroups}:{}),
      tokens:measurement.nodes.slice(first,i+1).reduce((a,v)=>a+v.tokens,0)
    };
  }
  return null;
}
// Snapshot the real suffix, not all chronological events after the cut.
// A high checkpoint seq can physically precede a retained old node.
export function withRetained(session,span) {
  const nodes=session.surface.nodes,at=nodes.indexOf(span.start);
  if(at<0||!span.seqs.length||span.seqs.at(-1)!==span.end||
    span.seqs.some((seq,i)=>nodes[at+i]!==seq))throw Error('已选区域在准备交接时改变，保留上下文');
  return {...span,retainedSeqs:nodes.slice(at+span.seqs.length)};
}
export function explicitRange(session,measurement,start,end){
  const seqs=[...session.surface.nodes], a=seqs.indexOf(start), b=seqs.indexOf(end);
  if(a<0||b<a||measurement.nodes.length!==seqs.length||seqs.some((seq,i)=>measurement.nodes[i].seq!==seq))throw Error('明确压缩选区已变化');
  return {start,end,seqs:seqs.slice(a,b+1),tokens:measurement.nodes.slice(a,b+1).reduce((n,x)=>n+x.tokens,0)};
}
// Captured tool declarations are the exact step-owned registry, not a stale
// previous request catalog. Canonicalize both declarations so a mere sort
// difference doesn't lose the previous provider-usage anchor.
export function routeTools(header,tools) {
  if(!header||!Array.isArray(tools))return header;
  const same=JSON.stringify([...(header.tools??[])].sort((a,b)=>a.name.localeCompare(b.name)))===JSON.stringify([...tools].sort((a,b)=>a.name.localeCompare(b.name)));
  if(same)return header;
  const current={...header};if(tools.length)current.tools=tools;else delete current.tools;
  return current;
}
export function toolDeclarations(list) {
  return Array.isArray(list)?list.map(({name,description,parameters,deferLoading})=>({
    name,description,parameters,...(deferLoading===true?{deferLoading:true}:{})
  })):undefined;
}
export function projectPressure(surfaceTokens,{admissionTokens=0,systemDeltaTokens=0}={}) {
  return Math.max(0,surfaceTokens+admissionTokens+systemDeltaTokens);
}
export function fallbackKey(p,session,ledgerVersion) {
  return JSON.stringify([p.provider,p.model,p.thresholdRatio,p.thresholdTokens,p.summaryFallback,session.surface.replaceGeneration,ledgerVersion??0]);
}
export function failedAttempt(previous,key,now=Date.now()) {
  const count=previous?.key===key?Math.min(8,previous.count+1):1;
  return {key,count,until:now+Math.min(120000,10000*2**(count-1)),reported:false};
}
export function canRetryRecovery({before,after,generationBefore,generationAfter,durable,aborted}) {
  return !aborted&&durable===true&&generationAfter>generationBefore&&after<before;
}
export function causeText(error) {
  const parts=[];const seen=new Set();let e=error;
  while (e!=null && !seen.has(e) && parts.length<5) {
    seen.add(e);const m=String(e.message??e);if(parts.at(-1)!==m)parts.push(m);e=e.cause;
  }
  return parts.join(': ').slice(0,800);
}


// An official host-only SessionData fold. It stores no text and never looks
// into another session. Status and ordinary model-request gates need no
// transcript scan. Rare ambiguous clock/truncated histories retain the
// authoritative reverse-read gate rather than relaxing the hourly limit.
const HOUR=3600000, KEPT_TIMES=64;
export const windowCounterState={
  key:'dsh-ctx-mod/window-counters',
  init:()=>({window:1,requests:0,times:[],discardedMax:null,needsSystemRebuild:false,runtimeSeq:null,needsRuntimeRestore:false}),
  apply(state,event){
    if(event.type==='user/message'&&event.data?.source?.kind==='runtime-context')
      return {...state,runtimeSeq:event.seq,needsRuntimeRestore:false};
    if(Number.isSafeInteger(state.runtimeSeq)&&event.surfaceOp?.op==='replace'&&event.sourceEventSeqs?.includes(state.runtimeSeq))
      state={...state,runtimeSeq:null,needsRuntimeRestore:true};
    if(event.type==='compaction/summary'||event.type==='system/message'&&!Array.isArray(event.data?.message?.source?.sections))
      return state.needsSystemRebuild?state:{...state,needsSystemRebuild:true};
    if(event.type==='system/message'&&event.data.message.source.reset)
      return state.needsSystemRebuild?{...state,needsSystemRebuild:false}:state;
    if(event.type==='assistant/message'||event.type==='assistant/attempt')return {...state,requests:state.requests+1};
    if(event.type!=='user/message'||event.data?.source?.kind!=='compact-checkpoint')return state;
    const times=state.times.length===KEPT_TIMES?state.times.slice(1):state.times.slice();
    const discardedMax=state.times.length===KEPT_TIMES?Math.max(state.discardedMax??0,state.times[0]):state.discardedMax;
    times.push(event.time);
    return {...state,window:state.window+1,requests:0,times,discardedMax};
  }
};
export function windowCounters(state,now=Date.now()) {
  return {window:state.window,settledRequestsSinceSwitch:state.requests,
    switchesLastHour:state.times.filter(t=>t>now-HOUR&&t<=now).length,
    switchesLastHourLowerBound:state.discardedMax!==null&&state.discardedMax>now-HOUR,
    requestCooldown:30,hourlySwitchLimit:4};
}
// Only the current parent's own host catalog can introduce a child. Avoid
// enumerating other sessions or reading child records; a catalog entry
// alone does not mean that a child still has a live agent.
export function liveChildNotes(ctx,session) {
  try{
    const snapshot=ctx.sessionProjections.getProjections(session,['subagentCatalog']);
    if(snapshot.error||!Array.isArray(snapshot.values?.subagentCatalog))return [];
    const rows=[];
    for(let i=snapshot.values.subagentCatalog.length-1;i>=0&&rows.length<12;i--){
      const item=snapshot.values.subagentCatalog[i];
      if(item.mode!=='continuable'&&item.mode!=='one-shot')continue;
      const child=ctx.agents.get(item.id),header=child?.session?.header;
      if(header?.origin!=='subagent'||header.parentSession!==session.id||!['idle','running'].includes(child.status))continue;
      const name=typeof item.name==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(item.name)?item.name:null;
      rows.push({id:name??String(item.id).slice(0,100),status:child.status});
    }
    return rows.reverse();
  }catch{return [];} // Optional context, never authority for a rewrite.
}

// Count settled model requests, not tool calls or every request/header (which
// is deduplicated by DSH). A checkpoint is the durable replacement user node,
// not an opening/closing bracket or a failed summary.
export async function checkModelRequest(session,pressure,signal,now=Date.now(),counters) {
  signal?.throwIfAborted();
  if(counters?.switchesLastHour>=4)throw Error('模型换窗申请被拒：最近一小时已成功换窗至少 4 次（上限 4）');
  const known=counters&&!counters.switchesLastHourLowerBound;
  // Reverse-fold the two counters without retaining event objects, including
  // large tool bodies. A checkpoint ends the settled count, not the hour.
  let settled=known?counters.settledRequestsSinceSwitch:0,recent=0,pastCheckpoint=false,end=known?0:session.seq,tick=performance.now();
  while(end>0){
    signal?.throwIfAborted();
    const start=Math.max(0,end-512),rows=await hostRead((a,b)=>session.readEvents(a,b),start,end,signal);
    if(rows.length!==end-start||rows.some((e,i)=>e?.seq!==start+i))throw Error('宿主历史缺口，未批准换窗');
    for(let i=rows.length-1;i>=0;i--){
      const e=rows[i];
      if(e.type==='user/message'&&e.data?.source?.kind==='compact-checkpoint'){
        pastCheckpoint=true;
        if(e.time>now-3600000 && e.time<=now && ++recent>=4)
          throw Error('模型换窗申请被拒：最近一小时已成功换窗至少 4 次（上限 4）');
      }else if(!pastCheckpoint&&(e.type==='assistant/message'||e.type==='assistant/attempt'))settled++;
    }
    if(!counters?.switchesLastHourLowerBound&&rows[0].time<now-3600000&&(pastCheckpoint||settled>=30))break;
    end=start;
    if(end&&performance.now()-tick>=12){await new Promise(resolve=>setImmediate(resolve));tick=performance.now();}
  }
  signal?.throwIfAborted();
  if(settled>=30)return; // Live pressure is only the early-request exception.
  const p=typeof pressure==='function'?await pressure():pressure;
  signal?.throwIfAborted();
  const near=Number.isSafeInteger(p.thresholdTokens)&&p.usedTokens>=p.thresholdTokens;
  if(!near)throw Error('模型换窗申请被拒：当前窗口仅 '+settled+' 次已结算模型请求，须到 30 次，或已达到本模型实际阈值');
}
export function allowsHostFallback(enabled,error,signal) {
  return enabled===true && error?.code==='CTX_MOD_LEDGER_STALE' && !signal?.aborted;
}

// Mutating commands must arrive through DSH's human-facing registry. This is
// provenance validation, not a privilege claim about arbitrary owner-approved
// third-party host code, which DSH itself must authorize.
export async function requireHumanCommand(inv) {
  const s=inv.agent?.session,end=s?.seq;
  if(!Number.isSafeInteger(end)||typeof inv.commandId!=='string')throw Error('仅接受宿主人类命令');
  const rows=await hostRead((a,b)=>s.readEvents(a,b),Math.max(0,end-256),end,inv.signal);
  const match=rows.findLast(e=>e.type==='command/run'&&e.data?.commandId===inv.commandId);
  if(!match||match.data.name!=='ctx-mod'||match.data.source?.kind!=='user'||match.data.args!==inv.rawInput||
    rows.some(e=>e.type==='command/done'&&e.data?.commandId===inv.commandId))throw Error('未查到有效的宿主人类命令记录');
  inv.signal?.throwIfAborted();
}

export const HISTORY_FIELDS=Object.freeze(['text','input','raw','error','path']);

// A persisted effective maxTokens marked adapter-owned is not a fixed user
// cap. A live same-route default change must also affect the next threshold.
export function hydrateDefaultOutput(header, modelInfo, {maxOnly=false}={}) {
  if(!header||!modelInfo)return header;
  const config={...header.config},defaults={...header.adapterDefaults};
  for(const [key,value] of [['maxTokens',modelInfo.defaultMaxTokens],...(!maxOnly?[['reasoningEffort',modelInfo.reasoning?.defaultEffort]]:[])]){
    const owned=defaults[key]===true;
    if(config[key]!==undefined&&!owned)continue;
    if(value!==undefined){config[key]=value;defaults[key]=true;}
    else{delete config[key];delete defaults[key];}
  }
  const next={...header,config};
  if(Object.keys(defaults).length)next.adapterDefaults=defaults;else delete next.adapterDefaults;
  return JSON.stringify(next)===JSON.stringify(header)?header:next;
}

// A model summary can outlive the deterministic index's revision. Both
// permission and the witness are checked before dispatch and after response;
// a now-stale result is never committed or used for another fallback request.
export async function guardedModelFallback({signal,validate,enabled,invoke}) {
  const fence=async()=>{
    signal?.throwIfAborted();
    if(enabled()!==true)throw Error('本会话已关闭模型回退；不采用模型摘要');
    await validate();
    signal?.throwIfAborted();
    if(enabled()!==true)throw Error('本会话已关闭模型回退；不采用模型摘要');
  };
  await fence();
  const result=await invoke();
  await fence();
  return result;
}

// Two bounded recovery requests: ordinary overflow may need both the native
// text-prune and a later deterministic checkpoint. Never attempt a second
// retry after a template, or on an unchanged/failed provider request.
export function recoveryAllowed(previous,kind) {
  return !previous || (previous.count===1&&previous.strategy==='tool-result-prune'&&kind==='overflow');
}
