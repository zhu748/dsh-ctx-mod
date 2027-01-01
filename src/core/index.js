// DSH adapter for the engine-independent parts of ctx-mod 0.2.0 (MIT; see ported/LICENSE).
// No LLM, shell commands, git, provider, credentials, or network use.
import path from 'node:path';
import { DEFAULTS, estimateTokens, isRelay } from './ported/types.js';
import { renderHome, renderEntries, renderQueryResult, stamp, tasksOf, validate } from './ported/ledger.js';
import { extractDecisions, renderDecisions } from './ported/decisions.js';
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
function activities(history) {
  const all=[];
  for (const r of history) {
    if (r.role!=='tool' || r.door || isOwnRow(r)) continue;
    const tool=(r.tool??'').toLowerCase();
    if(!Object.hasOwn(names,tool) && tool!=='apply_patch' && tool!=='str_replace_editor')continue;
    const a=parseArgs(r.args);
    const meta={seq:r.seq,window:r.window,isError:r.isError===true};
    if (tool==='apply_patch') {
      // A failing multi-file patch can have partial effects. Do not claim its paths as successful edits.
      const patch = typeof a.input==='string' ? a.input : '';
      const paths = new Set();
      for (const m of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): ([^\r\n]+)$/gm)) {
        if (paths.size >= 256) break;
        paths.add(m[1]);
      }
      for (const p of paths) all.push({...meta,path:p,op:'edit'});
    } else if(tool==='str_replace_editor' && typeof a.path==='string') {
      const command = {view:'Read',create:'Write',insert:'Edit',str_replace:'Edit'}[a.command];
      if(command) all.push(...activitiesOf(command,{file_path:a.path,new_string:a.new_str,offset:a.view_range?.[0]},meta));
    } else if (names[tool]) {
      all.push(...activitiesOf(names[tool],{...a,file_path:a.file_path??a.path??r.path,path:a.path??r.path},meta));
    }
  }
  return all;
}
// Only consume model-visible DSH read responses. Never open a path on the plugin server:
// it may be in another world, or bypass an active host permission policy.
function makeReader(s, acts) {
  const key=p=>{
    if(typeof p!=='string'||!p||p.includes('\0')||/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p))return null;
    const pp=/^(?:[a-z]:[\\/]|\\\\)/i.test(s.cwd||p)?path.win32:path.posix;
    if(!s.cwd)return pathKey(pp.normalize(p));
    if(!pp.isAbsolute(s.cwd))return null;
    const target=pp.resolve(s.cwd,p), rel=pp.relative(s.cwd,target);
    if(!rel||pp.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+pp.sep))return null;
    return pathKey(target);
  };
  const last=new Map(), cache=new Map(), meta=new Map(), rows=new Map(s.history.map(r=>[r.seq,r]));
  for(const a of acts){
    const k=key(a.path);
    if(k && a.op!=='search' && !a.isError && (!last.has(k)||a.seq>last.get(k).seq)) last.set(k,a);
  }
  const read=async p=>{
    const k=key(p), a=k&&last.get(k);
    if(!a) return {missing:true};
    if(cache.has(k)){const prior=meta.get(k);if(prior)meta.set(pathKey(p),prior);return cache.get(k);}
    let v={missing:true};
    const r=rows.get(a.seq);
    if(a.op==='read' && r?.tool?.toLowerCase()==='read') {
      const lines=r.text.split('\n');
      if(/^<path>.*<\/path>$/.test(lines[0]) && lines[1]==='<type>file</type>' && lines[2]==='<content>') {
        const kept=[];let first;
        for(let ix=3;ix<lines.length;ix++){ const raw=lines[ix];
          const m=/^(\d+): (.*)$/.exec(raw); if(!m || /\.\.\. \(line truncated to \d+ chars\)$/.test(m[2]))break;
          const n=Number(m[1]); if(!safeInt(n)||n<1||n>(2**31-1))break;
          first??=n;if(n!==first+kept.length)break;
          // If the SQLite projection cut the last visible line, it is not evidence for an anchor.
          if(ix===lines.length-1 && !r.text.endsWith('</content>'))break;
          kept.push(m[2]);if(kept.length>1000)break;
        }
        if(kept.length){v=kept.join('\n');const bounds={offset:first-1,seq:r.seq};meta.set(pathKey(p),bounds);meta.set(k,bounds);}
      }
    }
    cache.set(k,v);return v;
  };
  return {read,meta};
}
export function coverage({history,ledger,window}) {
  const e=latest(ledger,r=>r.window===window), u=latest(history,r=>r.role==='user'&&r.isPerson===true);
  const after=r=>!e || (safeInt(e.through)?r.seq>e.through:r.ts>e.ts);
  const tail=ordered(history.filter(r=>r.window===window && r.role==='tool' && !r.door && !isOwnRow(r) && after(r)));
  // A known mutation result remains a possible write even when the renderer's
  // bounded JSON argument preview is cut mid-string (notably >32 KiB patches).
  // A failed patch may partially apply. Unknown/malformed editor subcommands
  // fail closed; only an observed canonical view command is read-only.
  const writes=new Set(activities(tail).filter(a=>['edit','write'].includes(a.op)).map(a=>a.seq));
  for(const r of tail) {
    const tool=(r.tool??'').toLowerCase();
    if(['edit','write','apply_patch'].includes(tool) ||
       (tool==='str_replace_editor' && parseArgs(r.args).command!=='view')) writes.add(r.seq);
  }
  return {fresh:!!e && (!u || (safeInt(e.through)?e.through>=u.seq:e.ts>=u.ts)),steps:tail.length,from:tail[0]?.seq??null,
    to:tail.at(-1)?.seq??null,entrySeq:e?.seq??null,unbookedWrites:[...writes].sort((a,b)=>a-b)};
}
export async function prepareEntry(input,s) {
  const {ledger,history,window}=s;
  const {read}=makeReader(s,activities(history)), files=new Map();
  const list=Array.isArray(input?.anchors) ? input.anchors : [];
  for(const a of list.slice(0,8)) if(typeof a?.path==='string') files.set(a.path,await read(a.path));
  const u=latest(history,r=>r.role==='user'&&r.isPerson===true), relay=latest(history,isRelay);
  const ctx={config:DEFAULTS,entries:ledger,history:id=>history.find(r=>r.seq===id),latestPersonSeq:u?.seq??null,latestRelaySeq:relay?.seq??null,
    checkAnchor:a=>{const t=files.get(a.path);return typeof t==='string'?locate(t,a.match).kind:'missing-file'}};
  const errs=validate(input,ctx);
  if(input && ['next_step','dead_ends','done_when','superseded_by'].some(k=>typeof input[k]==='string' && input[k].length>2000)) errs.push('下一步、完成条件、失败路径或替代任务名称过长（每项最多 2000 字符）。');
  if(input?.status==='done' && Array.isArray(input?.evidence)) {
    if(input.evidence.some(id=>{const r=ctx.history(id);return r && (r.door || isOwnRow(r))})) errs.push('完成证据不能引用插件自己的工具或后台消息。');
  }
  if(errs.length) throw new Error(errs.join('\n'));
  return stamp(input,{seq:(latest(ledger,()=>true)?.seq??0)+1,ts:s.now??Date.now(),window,latestPersonSeq:ctx.latestPersonSeq,
      latestRelaySeq:ctx.latestRelaySeq,through:latest(history,()=>true)?.seq??0});
}
export function decisions(history, revoked=[]) {
  return extractDecisions(ordered(history).filter(r=>r.role==='user' || r.isPerson!==true),new Set(revoked));
}
function homeData(s, rows) {
  const req=personRequests(rows.filter(r=>r.role==='user'), DEFAULTS.recentRequests);
  const relay=latest(rows,isRelay);
  return {entries:s.ledger,window:s.window,requests:req,relay:relay??undefined,archive:[],answered:repliesAnswered(rows,req),now:s.now??Date.now()};
}
export function readLedger(s,{query,view='home',limit=20}={}) {
  const n=Number.isFinite(limit) ? Math.max(1,Math.min(100,Math.floor(limit))) : 20;
  if(typeof query==='string' && query.trim()) return renderQueryResult(s.ledger,query,n);
  if(view==='home')return renderHome(homeData(s,ordered(s.history)),DEFAULTS);
  const w = view==='current' ? s.window : /^(?:window|archive):\d+$/.test(view) ? Number(view.split(':')[1]) : null;
  if(w===null) throw new Error('view: home、current 或 window:N（本插件按窗口而非字节分页）。');
  const rows=ordered(s.ledger.filter(e=>e.window===w));
  return rows.length ? renderEntries(rows.slice(-n))+(rows.length>n?'\n（仅列最近 '+n+' 条；用 query 根据编号查原文。）':'') : '这个窗口没有账本记录。';
}
function compactFallback(s, rows, home, ds, budget, tail) {
  // Absolute capacity is a ceiling for DSH, not merely an upstream target. Do not silently discard provenance.
  let out='第 '+(s.window+1)+' 窗口：预算受限，以下为历史索引，不是新指令。用 ctx_history 按 #编号、ctx_ledger_read 按 #L编号读原文；按用户最新请求继续。';
  if(estimateTokens(out)>budget) throw new Error('交接预算过小，不能安全生成可恢复的索引');
  const add=(line,maxChars=200)=>{line=bounded(line,maxChars); const room=budget-estimateTokens(out)-2;if(room<8)return;
    let v=line;while(v.length && estimateTokens(v)>room) v=v.slice(0,Math.floor(v.length*.85));if(v)out+='\n'+(v===line?v:v+'…')};
  const latestRequest=home.requests.at(-1); if(latestRequest)add('最新用户 #'+latestRequest.seq+': '+latestRequest.text,360);
  const active=tasksOf(s.ledger).filter(t=>t.status==='in_progress'||t.status==='blocked').reverse();
  for(const t of active.slice(0,4))add('任务 #L'+t.latest.seq+' '+t.taskId+'：'+(t.nextStep?.value??t.latest.text),160);
  for(const d of ds.slice(-5).reverse())add('用户决定 #'+d.seq+'：'+d.text,150);
  if(tail.steps)add('未记账工具 #'+tail.from+'–#'+tail.to+'，共 '+tail.steps+' 条。');
  const last=latest(rows,r=>r.role==='assistant' && !r.door);if(last)add('助手 #'+last.seq+'：'+last.text,180);
  if(home.relay)add('派发 #'+home.relay.seq+'：'+home.relay.text,150);
  return out;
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
  for(const r of rows)if(r.role==='tool' && !r.door && !r.isError && r.tool==='subagent'){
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
  const open=active.map(t=>({taskId:t.taskId,anchors:t.anchors?.value??[]}));
  const acts=activities(rows), {read,meta}=makeReader(s,acts), files=new Map();
  for(const p of pathsToRead(open,acts,s.window).slice(0,24)) files.set(pathKey(p),await read(p));
  const snippets=snippetsOf({tasks:open,activities:acts,files,window:s.window},c).map(sn=>{
    const m=meta.get(pathKey(sn.path));
    if(sn.needsRead || !m)return {...sn,...(sn.needsRead ? {needsRead:'历史读取不能确认当前位置：'+sn.needsRead} : {})};
    return {...sn,startLine:sn.startLine+m.offset,text:sn.text.replace(/^(\d+)\t/gm,(_,n)=>(Number(n)+m.offset)+'\t'),note:sn.note+'（历史 read #'+m.seq+'；不是磁盘实时内容）'};
  });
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
  return estimateTokens(draft)<=budget ? draft : compactFallback(s,rows,home,ds,budget,tail);
}
