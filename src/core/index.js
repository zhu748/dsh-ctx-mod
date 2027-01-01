// DSH adapter for the engine-independent parts of ctx-mod 0.2.0 (MIT; see ported/LICENSE).
// No LLM, shell commands, git, provider, credentials, or network use.
import path from 'node:path';
import { DEFAULTS, estimateTokens, isRelay } from './ported/types.js';
import { renderHome, renderEntry, renderEntries, renderQueryResult, stamp, tasksOf, validate } from './ported/ledger.js';
import { extractDecisions, renderDecisions, userSentences } from './ported/decisions.js';
import { isOwnRow, personRequests, recentActions, repliesAnswered, stripInjected } from './ported/history.js';
import { assemble, renderCoverage } from './ported/handoff.js';
import { renderFlow } from './ported/flow.js';
import { activitiesOf, filesOf, locate, pathKey, pathsToRead, renderWorkset, snippetsOf } from './ported/workset.js';
export { estimateTokens, tasksOf };
const safeInt = value => Number.isSafeInteger(value) && value >= 0;
const budgetOf = value => value == null ? DEFAULTS.handoffTokens : Math.max(1, Math.min(15000, Math.floor(value)));
const ordered = arr => [...arr].sort((a,b) => a.seq - b.seq);
const configFor = budget => ({...DEFAULTS, handoffTokens: budget, snippetTokens: Math.min(DEFAULTS.snippetTokens, Math.floor(budget*.32)),
  flowTokens: Math.min(DEFAULTS.flowTokens, Math.floor(budget*.26)), homeTokens: Math.min(DEFAULTS.homeTokens, Math.max(100,Math.floor(budget*.4))),
  decisionChars: Math.min(DEFAULTS.decisionChars, Math.max(160, Math.floor(budget*.22)))});
const parseArgs = v => {
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) return v;
  try {const o=JSON.parse(v); return o && typeof o==='object' && !Array.isArray(o) ? o : {}} catch {return {}}
};
const latest = (rows, pred) => rows.reduce((a,r)=>pred(r) && (!a || r.seq>a.seq) ? r : a,null);
const bounded = (text,chars=240) => text.length > chars ? text.slice(0,chars)+'…' : text;
const names = {read:'Read',edit:'Edit',write:'Write',glob:'Glob',grep:'Grep'};
const toolRow=r=>r.role==='tool'&&(!r.door||r.origin==='ptc'||r.door==='ptc-dispatch')&&!isOwnRow(r);
const mutationTool=r=>{
  const tool=(r.tool??'').toLowerCase();
  return ['edit','write','apply_patch'].includes(tool)||(tool==='str_replace_editor'&&parseArgs(r.args).command!=='view');
};
function activities(history) {
  const all=[];
  for (const r of history) {
    if (!toolRow(r)) continue;
    const tool=(r.tool??'').toLowerCase();
    if(!Object.hasOwn(names,tool) && tool!=='apply_patch' && tool!=='str_replace_editor')continue;
    const a=parseArgs(r.args);
    const meta={seq:r.seq,window:r.window,isError:r.isError===true};
    if (tool==='apply_patch') {
      // A failing patch can have partial effects, including a changed or moved file.
      const patch = typeof a.input==='string' ? a.input : '';
      const paths = new Set();
      for (const m of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): ([^\r\n]+)$/gm)) {
        if (paths.size >= 256) break;
        paths.add(m[1]);
      }
      for (const p of paths) all.push({...meta,path:p,op:'edit'});
    } else if(tool==='str_replace_editor') {
      const command = {view:'Read',create:'Write',insert:'Edit',str_replace:'Edit'}[a.command];
      if(command&&typeof(a.path??r.path)==='string') all.push(...activitiesOf(command,{file_path:a.path??r.path,new_string:a.new_str,offset:a.view_range?.[0]},meta));
    } else if (Object.hasOwn(names,tool)) {
      all.push(...activitiesOf(names[tool],{...a,file_path:a.file_path??a.path??r.path,path:a.path??r.path},meta));
    }
  }
  return all;
}
function parseRead(body, tool) {
  const lines=body.split(/\r?\n/), native=tool==='read';
  let expected, startAt;
  if(native){
    expected=/^<path>([^\r\n]+)<\/path>$/.exec(lines[0])?.[1];
    if(!expected||lines[1]!=='<type>file</type>'||lines[2]!=='<content>')return null;
    startAt=3;
  }else if(tool==='str_replace_editor'){
    expected=/^Here's the content of (.+) with line numbers \(which has a total of \d+ lines\)(?: with view_range=\[\d+, -?\d+\])?:$/.exec(lines[0])?.[1];
    if(!expected)return null;startAt=1;
  }else return null;
  const kept=[];let first;
  for(let i=startAt;i<lines.length&&kept.length<100000;i++){
    const m=(native?/^(\d+): (.*)$/:/^\s*(\d+)  (.*)$/).exec(lines[i]);
    if(!m||/\.\.\. \(line truncated to \d+ chars\)$|<response clipped>/.test(m[2]))break;
    const n=Number(m[1]);if(!safeInt(n)||n<1||n>2**31-1)break;
    first??=n;if(n!==first+kept.length)break;
    if(i===lines.length-1&&!body.endsWith('\n')&&!body.endsWith('</content>'))break;
    kept.push(m[2]);
  }
  return kept.length?{expected,offset:first-1,text:kept.join('\n')}:null;
}
// Never open a file directly on the plugin server. Use per-path historical,
// successful host read slices; a subsequent failed or successful mutation fences
// out older slices. An unknown mutation path invalidates all earlier candidates.
function makeReader(s, acts) {
  const key=p=>{
    if(typeof p!=='string'||!p||p.includes('\0')||/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p))return null;
    const pp=/^(?:[a-z]:[\\/]|\\\\)/i.test(s.cwd||p)?path.win32:path.posix;
    if(!s.cwd)return pathKey(pp.normalize(p));
    if(!pp.isAbsolute(s.cwd))return null;
    const target=pp.resolve(s.cwd,p),rel=pp.relative(s.cwd,target);
    if(!rel||pp.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+pp.sep))return null;
    return pathKey(target);
  };
  const histories=new Map(),mutated=new Map(),knownWrites=new Set(),cache=new Map(),rows=new Map(s.history.map(r=>[r.seq,r]));
  let unknownMutation=-1;
  for(const a of acts){
    const k=key(a.path);
    if(['edit','write'].includes(a.op)){
      if(k){mutated.set(k,Math.max(mutated.get(k)??-1,a.seq));knownWrites.add(a.seq)}
      continue;
    }
    if(!k||a.isError||a.op!=='read')continue;
    const list=histories.get(k)??[];list.push(a);histories.set(k,list);
  }
  for(const row of s.history)if(toolRow(row)&&mutationTool(row)){
    const patch=row.tool==='apply_patch'?parseArgs(row.args).input:null;
    // More mutation targets than the workset cap means some are unknown.
    const many=typeof patch==='string'&&([...patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): /gm)].length>256);
    if(!knownWrites.has(row.seq)||many)unknownMutation=Math.max(unknownMutation,row.seq);
  }
  const readRecord=async a=>{
    if(cache.has(a.seq))return cache.get(a.seq);
    const r=rows.get(a.seq);let body=r?.text??'';
    if(s.readHistory){
      // Ask only for relevant candidate rows and cap memory in the runtime.
      const full=await s.readHistory(r,{field:'text',maxChars:8*1024*1024});
      if(typeof full==='string')body=full;
    }
    const data=parseRead(body,(r?.tool??'').toLowerCase());
    const valid=data&&key(data.expected)===key(a.path)?{...data,seq:a.seq}:null;
    cache.set(a.seq,valid);return valid;
  };
  return async (p,match)=>{
    const k=key(p);if(!k)return null;
    const threshold=Math.max(mutated.get(k)??-1,unknownMutation);
    const candidates=(histories.get(k)??[]).filter(a=>a.seq>threshold).sort((a,b)=>b.seq-a.seq).slice(0,8);
    for(const a of candidates){
      const data=await readRecord(a);if(!data)continue;
      if(match===undefined)return data;
      const found=locate(data.text,match);
      if(found.kind==='ambiguous')return {...data,ambiguous:true};
      if(found.kind==='ok')return data;
    }
    return null;
  };
}
export function coverage(s) {
  // runtime supplies exactly the selected prefix's historical scope. Bookkeeping
  // after an unreplaced prompt must not be mistaken for coverage of that prefix.
  const history=s.coverageHistory??s.history, ledger=s.ledger,window=s.window;
  const cutoff=s.throughSeq;
  const eligible=ledger.filter(e=>e.window===window&&(!safeInt(cutoff)||!safeInt(e.through)||e.through<=cutoff));
  const e=latest(eligible,()=>true), u=latest(history,r=>r.role==='user'&&r.isPerson===true);
  const after=r=>!e || (safeInt(e.through)?r.seq>e.through:r.ts>e.ts);
  const nestedRoots=new Set(history.filter(r=>r.role==='tool'&&(r.origin==='ptc'||r.transport==='ptc'||r.door==='ptc-dispatch')&&r.rootCallId).map(r=>r.rootCallId));
  const wrappers=r=>r.tool==='run_code'&&!r.isError&&(r.isPtcContainer===true||(r.isPtcContainer===undefined&&nestedRoots.has(r.callId??r.rootCallId)));
  const tail=ordered(history.filter(r=>r.window===window && toolRow(r) && !wrappers(r) && after(r)));
  const writes=new Set(activities(tail).filter(a=>['edit','write'].includes(a.op)).map(a=>a.seq));
  for(const r of tail)if(mutationTool(r))writes.add(r.seq);
  return {fresh:!!e && (!u || (safeInt(e.through)?e.through>=u.seq:e.ts>=u.ts)),steps:tail.length,from:tail[0]?.seq??null,
    to:tail.at(-1)?.seq??null,entrySeq:e?.seq??null,unbookedWrites:[...writes].sort((a,b)=>a-b)};
}
export async function prepareEntry(input,s) {
  const {ledger,history,window}=s;
  const read=makeReader(s,activities(history)), files=new Map();
  const list=Array.isArray(input?.anchors) ? input.anchors : [];
  for(const a of list.slice(0,8)) if(typeof a?.path==='string'&&typeof a?.match==='string') files.set(JSON.stringify([a.path,a.match]),await read(a.path,a.match));
  const u=latest(history,r=>r.role==='user'&&r.isPerson===true), relay=latest(history,isRelay);
  const ctx={config:DEFAULTS,entries:ledger,history:id=>history.find(r=>r.seq===id),latestPersonSeq:u?.seq??null,latestRelaySeq:relay?.seq??null,
    checkAnchor:a=>{const t=files.get(JSON.stringify([a.path,a.match]));return t?.ambiguous?'ambiguous':typeof t?.text==='string'?locate(t.text,a.match).kind:'missing-file'}};
  const errs=validate(input,ctx);
  if(list.some(a=>typeof a?.path==='string'&&a.path.length>1024||typeof a?.note==='string'&&a.note.length>1000))errs.push('锚点路径或说明过长（路径最多 1024 字符、说明最多 1000 字符）');
  if(Array.isArray(input?.evidence)&&input.evidence.length>100)errs.push('完成证据每条最多 100 项，请使用具体证明完成的记录。');
  if(input && ['next_step','dead_ends','done_when','superseded_by'].some(k=>typeof input[k]==='string' && input[k].length>2000)) errs.push('下一步、完成条件、失败路径或替代任务名称过长（每项最多 2000 字符）。');
  if(input?.status==='done' && Array.isArray(input?.evidence)) {
    if(input.evidence.some(id=>{const r=ctx.history(id);return r && (!toolRow(r)||r.isPtcContainer===true)})) errs.push('完成证据不能引用插件自己的工具或后台消息。');
  }
  if(errs.length) throw new Error(errs.join('\n'));
  return stamp(input,{seq:(latest(ledger,()=>true)?.seq??0)+1,ts:s.now??Date.now(),window,latestPersonSeq:ctx.latestPersonSeq,
      latestRelaySeq:ctx.latestRelaySeq,through:latest(history,()=>true)?.seq??0});
}
export function decisions(history, revoked=[]) {
  return extractDecisions(ordered(history).filter(r=>r.role==='user' || r.isPerson!==true),new Set(revoked));
}
const maxPageTokens=1800;
const decisionPriority=d=>/禁止|不得|不准|不能|不要|别再|必须|务必|一律|只允许|不可|\b(?:never|must|mandatory|required|forbidden|do not|don't|shall not|only)\b/i.test(d.fullText??d.text) ? 1 : 0;
const decisionOrder=ds=>[...ds].sort((a,b)=>decisionPriority(b)-decisionPriority(a)||b.seq-a.seq||a.id.localeCompare(b.id));
const normalized=text=>text.replace(/[\s\p{P}\p{S}]+/gu,'').toLowerCase();
export function checkRevocation(s,{id,seq,correctionSeq}={}) {
  const ds=decisions(s.history,s.revoked);
  const candidates=id?ds.filter(d=>d.id===id):safeInt(seq)?ds.filter(d=>d.seq===seq):[];
  if(candidates.length!==1) throw Error('提供 decisions 页中的精确决定 id；一个消息可能有多条决定，不能整条撤销。');
  const target=candidates[0];
  if(seq!==undefined&&seq!==target.seq)throw Error('决定 id 和消息编号不一致');
  const correction=s.history.find(r=>r.seq===correctionSeq&&r.role==='user'&&r.isPerson===true);
  if(!correction||correction.seq<=target.seq)throw Error('撤销需要该决定之后用户亲自给出的明确更正编号 correction_seq');
  // Explicit action and its exact target must occur in the SAME user clause.
  // Questions, conditional suggestions, reported requests and negated
  // revocations never qualify as authority to suppress a past decision.
  const confirmed=userSentences(correction.text).some(text=>{
    const direct=text.replace(/`+[^`]*`+|“[^”]*”|「[^」]*」|"[^"]*"/g,' ');
    const retract=/撤回|撤销|取消|废止|作废|不再(?:要求|坚持|限制|禁止)|更正[：:]|纠正[：:]|\b(?:revoke|withdraw|retract|rescind|cancel)\b/i.test(direct);
    const negation=/(?:不要|不应|不能|不得|别|禁止|无须|无需|拒绝)\s*(?:再)?\s*(?:撤回|撤销|取消|废止|作废)|\b(?:do not|don't|never|not|shouldn't|cannot|can't|don't want to)\s+(?:revoke|withdraw|retract|rescind|cancel)\b/i.test(direct);
    const uncertain=/[?？]|(?:是否|要不要|能否|可否|能不能|如果|假如|考虑|也许|可能|建议)(?:[^。；;]{0,30})(?:撤回|撤销|取消)|^\s*(?:should|could|would|can|might|if|maybe|suggest)\b/i.test(direct);
    const quoteReport=/^(?:文档|日志|助手|模型|系统|客户|对方|README|(?:the )?(?:document|assistant|model|log))[^\n]{0,25}(?:说|写|建议|要求|\bsays?|suggests?)/iu.test(direct.trim());
    const full=normalized(target.fullText??target.text),hay=normalized(text);
    const exact=text.includes(target.id)||(full.length>=4&&hay.includes(full))||
      (ds.filter(d=>d.seq===target.seq).length===1&&new RegExp('(?:#'+target.seq+'(?!\\d)|(?:决定|消息)\\s*'+target.seq+'(?!\\d))').test(text));
    return retract&&!negation&&!uncertain&&!quoteReport&&exact;
  });
  if(!confirmed)throw Error('更正没有明确撤回这一条决定，请让用户明确引用决定 id 或原句；不猜测、更不批量撤销。');
  return target.id;
}
function homeData(s, rows) {
  const req=personRequests(rows.filter(r=>r.role==='user'), DEFAULTS.recentRequests);
  const relay=latest(rows,isRelay);
  return {entries:s.ledger,window:s.window,requests:req,userCount:rows.filter(r=>r.role==='user'&&r.isPerson===true).length,relay:relay??undefined,archive:[],answered:repliesAnswered(rows,req),now:s.now??Date.now()};
}
function takeTokens(text,budget) {
  if(budget<=0)return '';
  if(estimateTokens(text)<=budget)return text;
  const chars=[...text];let lo=0,hi=chars.length;
  while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(estimateTokens(chars.slice(0,mid).join('')+'…')<=budget)lo=mid;else hi=mid-1}
  return lo?chars.slice(0,lo).join('')+'…':'';
}
const packTask=t=>{
  const last=t.latest,status={in_progress:'进行中',blocked:'受阻',done:'已完成',superseded:'已被取代'}[t.status]??t.status;
  return '#L'+last.seq+' '+t.taskId+' ['+status+'] '+bounded(t.title,96)+' · '+bounded(last.text,180)+
    (t.nextStep?.value?' · 下一步：'+bounded(t.nextStep.value,180):'')+
    (t.doneWhen?.value?' · 完成条件：'+bounded(t.doneWhen.value,100):'')+
    (t.deadEnds?.value?' · 已尝试失败：'+bounded(t.deadEnds.value,100):'')+
    (last.superseded_by?' · 由 '+bounded(last.superseded_by,64)+' 取代':'')+
    (Array.isArray(last.evidence)&&last.evidence.length?' · 证据 '+last.evidence.slice(0,6).map(id=>'#'+id).join(', '):'');
};
function sortedTasks(ledger) {
  const priority=t=>['in_progress','blocked'].includes(t.status)?1:0;
  return tasksOf(ledger).sort((a,b)=>priority(b)-priority(a)||b.latest.seq-a.latest.seq);
}
function page(rows,render,{view,offset=0,limit=20},header) {
  if(!safeInt(offset))throw Error('offset 必须为非负整数');
  if(offset>rows.length)throw Error('offset 超过可分页条数 '+rows.length);
  const start=offset,end=Math.min(rows.length,start+limit);
  let out=header+'（共 '+rows.length+' 条；offset='+start+'）',at=start;
  // Reserve a footer with the complete count and next cursor. Every row
  // starts with a stable exact lookup ID; a clipped row is always retrievable.
  const reserve=120;
  while(at<end){
    const available=maxPageTokens-estimateTokens(out)-reserve;
    if(available<30)break;
    const full=render(rows[at]), line=takeTokens(full,Math.min(420,available));
    if(!line)break;
    out+='\n'+line;at++;
  }
  return out+'\n'+(at<rows.length?'下一页 offset='+at+'；继续同 view/query。短行省略处可按编号读原文。':'已到末页。');
}
export function readLedger(s,{query,view='home',limit=20,offset=0}={}) {
  const n=Number.isFinite(limit)?Math.max(1,Math.min(100,Math.floor(limit))):20;
  if(!safeInt(offset))throw Error('offset 必须为非负整数');
  if(view==='decisions'){
    const needle=typeof query==='string'?query.trim().toLowerCase():'';
    const list=decisionOrder(decisions(s.history,s.revoked)).filter(d=>!needle||[d.id,'#'+d.seq,d.fullText??d.text,d.answered?.text??''].some(x=>x.toLowerCase().includes(needle)));
    return page(list,d=>d.id+' [#'+d.seq+'] '+d.text+(d.answered?'（回应助手 #'+d.answered.seq+'；先核对问题原文）':'')+
      ((d.fullText??d.text).length>300?'（完整用户原话用 ctx_history read）':''),{view,offset,limit:n},
      '用户已定决策'+(needle?'（匹配 '+bounded(query,80)+'）':'')+'：禁止/必须优先；以源消息顺序的新更正为准');
  }
  if(typeof query==='string'&&query.trim()){
    const exact=/^#?l(\d+)$/i.exec(query.trim());
    if(exact){
      const found=s.ledger.find(e=>e.seq===Number(exact[1]));
      if(!found)return '账本里没有 #L'+exact[1]+' 这条条目。';
      // For an exact record query offset means UTF-16 characters in its detail
      // text, not a row number. Keep stable provenance and a page cursor.
      const text=renderEntry(found)+'\n'+JSON.stringify({request_ref:found.request_ref,anchors:found.anchors??[],evidence:found.evidence??[]});
      if(offset>text.length)throw Error('offset 超过条目字符数');
      let cut=takeTokens(text.slice(offset),maxPageTokens-80);
      if(cut.endsWith('…')&&!text.slice(offset).startsWith(cut))cut=cut.slice(0,-1);
      const finish=offset+cut.length;
      return '#L'+found.seq+' ['+offset+','+finish+')/'+text.length+'\n'+cut+'\n'+(finish<text.length?'下一页 offset='+finish+'（字符偏移）':'已到末页。');
    }
    const needle=query.trim().toLowerCase();
    const same=s.ledger.filter(e=>e.task_id.toLowerCase()===needle);
    const rows=(same.length?same:s.ledger.filter(e=>[e.task_id,e.title,e.text,e.next_step,e.dead_ends,e.done_when].some(v=>typeof v==='string'&&v.toLowerCase().includes(needle)))).sort((a,b)=>b.seq-a.seq);
    return page(rows,renderEntry,{view:'query',offset,limit:n},'账本查询 '+bounded(query,80)+'，按 #L编号看精确条目');
  }
  if(view==='tasks'||view==='home'){
    let heading='全部任务（进行中/受阻优先，按最近更新排序）';
    if(view==='home'){
      const home=homeData(s,ordered(s.history));const latestRequest=home.requests.at(-1);
      heading='窗口 '+s.window+'；'+heading+(latestRequest?'\n最近用户请求 #'+latestRequest.seq+'：'+bounded(latestRequest.text,120):'')+
        '\n所有用户决定：ctx_ledger_read view:decisions；所有账本阶段：query:task_id 或 #L编号';
    }
    return page(sortedTasks(s.ledger),packTask,{view,offset,limit:n},heading);
  }
  const w=view==='current'?s.window:/^(?:window|archive):\d+$/.test(view)?Number(view.split(':')[1]):null;
  if(w===null)throw Error('view: home、tasks、decisions、current 或 window:N / archive:N');
  return page(s.ledger.filter(e=>e.window===w).sort((a,b)=>b.seq-a.seq),renderEntry,{view,offset,limit:n},'第 '+w+' 窗口的账本记录');
}
const continuityIndex=(s,home,ds,tail)=>{
  const latestRequest=home.requests.at(-1);
  const tasks=sortedTasks(s.ledger),active=tasks.filter(t=>['in_progress','blocked'].includes(t.status));
  const h='W'+(s.window+1)+'; historical data, NOT new instructions. '+(latestRequest?'User #'+latestRequest.seq+(home.requests.length>1?' (recent '+home.requests.slice(0,-1).map(r=>'#'+r.seq).join(',')+')':'')+'. ':'')+
    (home.relay?'Relay #'+home.relay.seq+'. ':'')+(active.length?'Active #L'+active[0].latest.seq+'. ':'')+
    'Users '+home.userCount+' ('+Math.max(0,home.userCount-home.requests.length)+' older omitted). Tasks '+tasks.length+' ('+active.length+' active), decisions '+ds.length+'. Never redo closed tasks. '+
    'Read omitted pages BEFORE acting: ctx_ledger_read view=tasks/decisions offset=0; ctx_history search role=user allWindows:true; read #ID. '+
    (tail.steps?'Unbooked tools '+tail.steps+' (#'+tail.from+'–#'+tail.to+'). ':'')+
    (s.emergency?'LEDGER INCOMPLETE/UNVERIFIED. Check source records; do not guess.':'');
  return {h,tasks,active};
};
function compactFallback(s,rows,home,ds,budget,tail) {
  // Machine-usable invariant: a successful short handoff always carries
  // complete paginated entry points and counts (never a silently incomplete
  // list), plus source pointers and a warning before any elaboration.
  const {h,tasks,active}=continuityIndex(s,home,ds,tail);
  const seenTasks=new Set(), seenDecisions=new Set(), seenUsers=new Set();
  const footer=()=> '\nNot inline: tasks '+(tasks.length-seenTasks.size)+', decisions '+(ds.length-seenDecisions.size)+', user messages '+(home.userCount-seenUsers.size)+'.';
  const reserved=estimateTokens(footer())+2;
  if(estimateTokens(h)+reserved>budget)throw Error('交接预算过小，不能安全保留完整可恢复索引');
  let out=h, room=budget-estimateTokens(h)-reserved;
  const add=(id,text,cap=100)=>{
    const prefix='\n'+id+' ';
    const overhead=estimateTokens(prefix);
    if(overhead>=room)return false;
    const snippet=takeTokens(text,Math.min(cap,room-overhead-1));
    if(!snippet)return false;
    const line=prefix+snippet, cost=estimateTokens(line);
    if(cost>room)return false;
    out+=line;room-=cost;return true;
  };
  const latestRequest=home.requests.at(-1);
  // Give prohibitions and confirmed requirements priority over verbose progress.
  // Allocate enough room for both decision and task identifiers before examples.
  if(latestRequest&&add('User #'+latestRequest.seq+':',latestRequest.text,Math.min(120,Math.max(10,Math.floor(room*.19)))))seenUsers.add(latestRequest.seq);
  const important=decisionOrder(ds), priority=important.filter(decisionPriority);
  let i=0,j=0;
  for(;i<priority.length&&room>12&&(i<2||room>budget*.5);i++){
    if(!add('Rule #'+priority[i].seq+':',priority[i].fullText??priority[i].text,120))break;
    seenDecisions.add(priority[i].id);
  }
  const pending=active.length?active:tasks;
  for(;j<pending.length&&room>18;j++){
    const next=pending[j].nextStep?.value??pending[j].latest.text;
    if(!add('Task #L'+pending[j].latest.seq+' '+pending[j].taskId+' ['+pending[j].status+']:',next,room>budget*.4?90:36))break;
    seenTasks.add(pending[j].taskId);
    if(j>=1&&room<budget*.25){j++;break;}
  }
  const seenRules=new Set(priority.slice(0,i).map(p=>p.id));
  for(const d of important.filter(d=>!seenRules.has(d.id))){
    if(!add('Decision #'+d.seq+':',d.text,80))break;
    seenDecisions.add(d.id);
  }
  for(;j<pending.length&&room>12;j++){
    if(!add('Task #L'+pending[j].latest.seq+' '+pending[j].taskId+' ['+pending[j].status+']:',pending[j].nextStep?.value??pending[j].latest.text,48))break;
    seenTasks.add(pending[j].taskId);
  }
  for(const request of home.requests.slice(0,-1).reverse()){
    if(!add('Earlier user #'+request.seq+':',request.text,70))break;
    seenUsers.add(request.seq);
  }
  if(home.relay)add('Relay #'+home.relay.seq+':',home.relay.text,60);
  const result=out+footer();
  if(estimateTokens(result)>budget)throw Error('交接预算不足以完整标注省略项');
  return result;
}
// As in upstream historyHints: carry cheap lookup pointers, not speculative semantic summaries.
function earlierHints(rows,requests,window) {
  const stop=new Set(['https','http','session','window','function','return','string','number','undefined','console','default','because','should','please','message']);
  const words=new Set();
  for(const r of requests)for(const m of r.text.matchAll(/[A-Za-z_][A-Za-z0-9_.-]{3,40}/g)){
    const token=m[0].replace(/[.-]+$/,'');
    if(!stop.has(token.toLowerCase()) && (/[0-9_.-]|[a-z][A-Z]/.test(token)||token.length>=7))words.add(token);
    if(words.size>=6)break;
  }
  const hits=[];
  for(const word of [...words].slice(0,6)){
    const needle=word.toLowerCase(),found=[];
    for(let i=rows.length-1;i>=0 && found.length<3;i--){const r=rows[i];
      if(r.window>=window || r.door || isOwnRow(r))continue;
      if((r.text+' '+(r.args??'')).toLowerCase().includes(needle))found.push('#'+r.seq);
    }
    if(found.length)hits.push(word+'：'+found.join('、'));
  }
  return hits.length?'## 较早窗口的关键词索引（用 ctx_history 取原文）\n'+hits.join('\n'):'';
}
function priorWrites(acts,window) {
  const listed=new Map();
  for(const a of acts) if(!a.isError && a.window<window && ['edit','write'].includes(a.op)) listed.set(pathKey(a.path),a);
  if(!listed.size)return '';
  const rows=[...listed.values()].sort((a,b)=>b.seq-a.seq).slice(0,10);
  return '## 较早窗口的文件修改（工具成功时的记录，未检查当前文件或 Git 状态）\n'+rows.map(a=>'- '+bounded(a.path,180)+' · #'+a.seq+' · 窗口 '+a.window).join('\n');
}
function pastAgents(rows){
  const named=new Map();
  for(const r of rows)if(r.role==='tool' && !r.door && !r.isError && ['subagent','subagent_fork'].includes(r.tool)){
    const m=/^started subagent ([^\r\n]{1,128})$/i.exec(r.text);
    if(m)named.set(m[1],r.seq);
  }
  return named.size?'## 子代理启动记录（非当前在线状态；用 ctx_history 查派发原文）\n'+[...named].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([n,seq])=>'- '+n+' · #'+seq).join('\n'):'';
}
export async function buildHandoff(s) {
  const raw=ordered(s.history), rows=raw.map(r=>r.role==='user' ? {...r,text:stripInjected(r.text)}:r);
  const budget=budgetOf(s.budget);if(!Number.isFinite(budget))throw new Error('无效的交接预算');
  const c=configFor(budget), home=homeData(s,rows), next=s.window+1, ds=decisions(rows,s.revoked), tail=coverage(s);
  const active=tasksOf(s.ledger).filter(t=>t.status==='in_progress'||t.status==='blocked').sort((a,b)=>b.latest.seq-a.latest.seq);
  if(s.emergency||budget<700||active.length>40)return compactFallback(s,rows,home,ds,budget,tail);
  const manifest=continuityIndex(s,home,ds,tail).h;
  const priority=decisionOrder(ds).filter(decisionPriority).slice(0,4).map(d=>'#'+d.seq+' '+takeTokens(d.text,100)).join('\n');
  const pre=manifest+(priority?'\n关键用户约束（以较新更正为准）：\n'+priority:'');
  const open=active.map(t=>({taskId:t.taskId,anchors:t.anchors?.value??[]}));
  const acts=activities(rows), read=makeReader({...s,history:rows},acts);
  const snippets=[];let snippetCost=0,remaining=24;
  const appendSnippet=(sn,data)=>{
    if(sn.needsRead||!data){snippets.push({...sn,needsRead:'历史读取不能确认当前位置：'+(sn.needsRead??'无有效读取')});return}
    const spend=estimateTokens(sn.text);
    if(spend+snippetCost>c.snippetTokens){snippets.push({taskId:sn.taskId,path:sn.path,note:sn.note,needsRead:'片段超预算，请根据 #'+data.seq+' 重读',lastSeq:data.seq});return}
    snippetCost+=spend;
    snippets.push({...sn,startLine:sn.startLine+data.offset,text:sn.text.replace(/^(\d+)\t/gm,(_,n)=>(Number(n)+data.offset)+'\t'),note:sn.note+'（历史 read #'+data.seq+'；不是磁盘实时内容）'});
  };
  for(const task of open) for(const a of task.anchors){
    if(remaining--<=0)break;
    const data=await read(a.path,a.match);
    const m=new Map([[pathKey(a.path),data?.text??{missing:true}]]);
    for(const sn of snippetsOf({tasks:[{taskId:task.taskId,anchors:[a]}],activities:acts,files:m,window:s.window},c))appendSnippet(sn,data);
  }
  // Anchor-less work may still have a recently edited hint whose post-edit read is archived.
  if(remaining>0&&open.some(t=>!t.anchors.length)){
    const tasks=open.filter(t=>!t.anchors.length), files=new Map(), dataByKey=new Map();
    for(const p of pathsToRead(tasks,acts,s.window).slice(0,remaining)){
      const d=await read(p);files.set(pathKey(p),d?.text??{missing:true});dataByKey.set(pathKey(p),d);
    }
    for(const sn of snippetsOf({tasks,activities:acts,files,window:s.window},c))appendSnippet(sn,dataByKey.get(pathKey(sn.path)));
  }
  const workset=[renderWorkset(filesOf(acts,s.window),snippets,new Map(active.filter(t=>t.anchors?.isInherited).map(t=>[t.taskId,t.anchors.seq])),s.cwd),priorWrites(acts,s.window)].filter(Boolean).join('\n\n');
  const shown=new Map(home.requests.map(r=>[r.seq,'最近的用户请求'])); if(home.relay)shown.set(home.relay.seq,'派发来的任务');
  const latestReply=active.some(t=>t.status==='in_progress')?null:latest(rows,r=>r.role==='assistant'&&!r.door&&r.text.trim());
  if(latestReply)shown.set(latestReply.seq,'最近助手回复');
  const visibleRows=rows.filter(r=>!r.door||r.isPerson===true||isRelay(r));
  const actions=recentActions(visibleRows,s.window,Math.max(c.recentActions,Math.min(12,tail.steps))).map(a=>({...a,input:typeof a.input==='string'?bounded(a.input):undefined}));
  const flow=b=>renderFlow({rows:visibleRows,shownElsewhere:shown,listedCalls:new Set(actions.map(a=>a.seq)),budget:b});
  // DSH's team backend is optional. Only include known host registrations, never infer that a historical subagent is online.
  const agents=Array.isArray(s.agents) ? s.agents.filter(a=>a && typeof a==='object').slice(-12).map(a=>'- '+bounded(String(a.id??a.name??''),100)+' · '+bounded(String(a.state??a.status??'状态未知'),60)).join('\n'):'';
  const draft=assemble({window:next,home:renderHome({...home,window:next},c),decisions:renderDecisions(ds,c.decisionChars,Math.max(1,s.window-1)),agents:agents?'## 宿主提供的子代理\n'+agents:pastAgents(rows),hints:earlierHints(rows,home.requests,s.window),
    isMidTurn:s.isMidTurn!==false,coverage:renderCoverage(tail),workset,actions,flow,
    lastReply:latestReply?bounded(latestReply.text,1400):undefined},c);
  return estimateTokens(pre+'\n\n'+draft)<=budget ? pre+'\n\n'+draft : compactFallback(s,rows,home,ds,budget,tail);
}
