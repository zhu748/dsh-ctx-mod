// DSH adapter for the engine-independent parts of ctx-mod 0.2.0 (MIT; see ported/LICENSE).
// No LLM, shell commands, git, provider, credentials, or network use.
import path from 'node:path';
import {unconfirmedCommand} from './shell-proof.js';
import { DEFAULTS, estimateTokens, isRelay } from './ported/types.js';
import { renderHome, renderEntry, renderEntries, renderQueryResult, stamp, tasksOf, validate } from './ported/ledger.js';
import { extractDecisions, renderDecisions, userSentences, quotedSpans, maskQuoted, decisionTextKey, NEGATIVE_REPLY } from './ported/decisions.js';
import { isOwnRow, personRequests, recentActions, repliesAnswered, stripInjected, latestSpoken } from './ported/history.js';
import { assemble, renderCoverage } from './ported/handoff.js';
import { renderFlow } from './ported/flow.js';
import { activitiesOf, filesOf, locate, pathKey, hintEdits, renderWorkset, snippetsOf } from './ported/workset.js';
export { estimateTokens, tasksOf };
export { hasReplyPrompt } from './ported/decisions.js';
const safeInt = value => Number.isSafeInteger(value) && value >= 0;
const budgetOf = value => value == null ? DEFAULTS.handoffTokens : Number.isFinite(value)&&value>0?Math.min(15000,Math.floor(value)):NaN;
const ordered = arr => [...arr].sort((a,b) => a.seq - b.seq);
const configFor = budget => ({...DEFAULTS, handoffTokens: budget, snippetTokens: Math.min(DEFAULTS.snippetTokens, Math.floor(budget*.32)),
  flowTokens: Math.min(DEFAULTS.flowTokens, Math.floor(budget*.26)), homeTokens: Math.min(DEFAULTS.homeTokens, Math.max(100,Math.floor(budget*.4))),
  decisionChars: Math.min(DEFAULTS.decisionChars, Math.max(160, Math.floor(budget*.22)))});
const parseArgs = v => {
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) return v;
  try {const o=JSON.parse(v); return o && typeof o==='object' && !Array.isArray(o) ? o : {}} catch {return {}}
};
const latest = (rows, pred) => rows.reduce((a,r)=>pred(r) && (!a || r.seq>a.seq) ? r : a,null);
const bounded = (text,chars=240) => {if(text.length<=chars)return text;const end=/[\uD800-\uDBFF]/.test(text[chars-1]??'')?chars-1:chars;return text.slice(0,end)+'…';};
const names = {read:'Read',edit:'Edit',write:'Write',glob:'Glob',grep:'Grep'};
const toolRow=r=>r.role==='tool'&&(!r.door||r.origin==='ptc'||r.door==='ptc-dispatch')&&!isOwnRow(r);
const mutationTool=r=>{
  const tool=(r.tool??'').toLowerCase();
  return ['edit','write','apply_patch'].includes(tool)||(tool==='str_replace_editor'&&parseArgs(r.args).command!=='view');
};
// Follow DSH fs-patch's header whitespace rules (Unicode White_Space,
// not JS trim, which removes BOM but misses NEL). A space-prefixed header
// inside an update hunk is file content, not another touched file.
function patchTargets(patch){
  const paths=new Set();let updating=false;
  for(const line of patch.split(/\r?\n/u)){
    const candidate=updating?line:line.replace(/^\p{White_Space}+/u,'');
    if(!candidate.startsWith('*** '))continue;
    const header=candidate.replace(/\p{White_Space}+$/u,'');
    const m=/^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/su.exec(header);
    if(!m||m[1]==='Move to'&&!updating)continue;
    paths.add(m[2]);updating=m[1]==='Update File'||m[1]==='Move to';
    if(paths.size>256)return {paths:[...paths].slice(0,256),overflow:true};
  }
  return {paths,overflow:false};
}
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
      const {paths,overflow}=patchTargets(patch);
      for (const p of paths) all.push({...meta,path:p,op:'edit',...(overflow?{partialTargets:true}:{})});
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
  let expected,startAt,total;
  if(native){
    expected=/^<path>([^\r\n]+)<\/path>$/.exec(lines[0])?.[1];
    if(!expected||lines[1]!=='<type>file</type>'||lines[2]!=='<content>')return null;
    startAt=3;
    if(lines.at(-1)==='</content>'){
      const footer=lines.at(-2)??'';
      const m=/^\(End of file - total (\d+) lines\)$/.exec(footer)??/^\(Showing lines \d+-\d+ of (\d+)\. Use offset=\d+ to continue\.\)$/.exec(footer);
      if(m&&safeInt(+m[1]))total=+m[1];
    }
  }else if(tool==='str_replace_editor'){
    const head=/^Here's the content of (.+) with line numbers \(which has a total of (\d+) lines\)(?: with view_range=\[\d+, -?\d+\])?:$/.exec(lines[0]);
    expected=head?.[1];total=Number(head?.[2]);if(!expected)return null;startAt=1;
  }else return null;
  // A clipped line is an observation, not usable source text. Split complete
  // runs on either side; never create a match by joining across the hole.
  const observed=[],parts=[];let first,run=[];
  const finish=()=>{if(run.length){parts.push({offset:first-1+observed.length-run.length,lines:run,text:run.join('\n')});run=[]}};
  for(let i=startAt;i<lines.length;i++){
    const line=lines[i];
    const m=(native?/^(\d+): ([\s\S]*)$/:/^\s*(\d+)  ([\s\S]*)$/).exec(line);
    if(!m){
      if(line===''||native&&(line==='</content>'&&i===lines.length-1||/^\((?:End of file|Showing lines|Output capped)/.test(line))||!native&&line.includes('<response clipped>'))break;
      return null;
    }
    const n=Number(m[1]);if(!safeInt(n)||n<1||n>2**31-1||observed.length>=100000)return null;
    first??=n;if(n!==first+observed.length)return null;
    if((i===lines.length-1&&!body.endsWith('\n'))||/\.\.\. \(line truncated to \d+ chars\)$|<response clipped>/.test(m[2])){
      finish();observed.push(null);
    }else{run.push(m[2]);observed.push(m[2]);}
  }
  finish();
  if(first!==undefined&&total!==undefined&&first+observed.length-1>total)return null;
  if(!observed.length&&total===undefined)return null;
  return {expected,parts,offset:(first??1)-1,observed,total,whole:total===0||first===1&&observed.length===total};
}
const contradicted=(n,line,newer)=>newer.some(r=>{
  const local=n-r.offset;
  return (r.total!==undefined&&n>=r.total)||(local>=0&&local<r.observed.length&&r.observed[local]!==line);
});
// Remove source lines contradicted by later observations, including empty,
// shortened or partially rendered files. Never stitch separate reads into a
// new piece of code: each returned snippet has exactly one actual source ID.
function* supportedRuns(part,newer){
  if(!newer.length){yield part;return;}
  let start=0;
  for(let i=0;i<=part.lines.length;i++){
    if(i<part.lines.length&&!contradicted(part.offset+i,part.lines[i],newer))continue;
    if(i>start){
      if(start===0&&i===part.lines.length)yield part;
      else {const lines=part.lines.slice(start,i);yield {offset:part.offset+start,lines,text:lines.join('\n')}}
    }
    start=i+1;
  }
}
// Never open a file directly on the plugin server. Use per-path historical,
// successful host read slices; a subsequent failed or successful mutation fences
// out older slices. An unknown mutation path invalidates all earlier candidates.
function workspaceKey(cwd){
  return p=>{
    if(typeof p!=='string'||!p||p.includes('\0')||/^~(?:[\\/]|$)/.test(p)||/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p))return null;
    const pp=/^(?:[a-z]:[\\/]|\\\\)/i.test(cwd||p)?path.win32:path.posix;
    if(!cwd)return pathKey(pp.normalize(p));
    if(!pp.isAbsolute(cwd))return null;
    const target=pp.resolve(cwd,p),rel=pp.relative(cwd,target);
    if(!rel||pp.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+pp.sep))return null;
    return pathKey(target);
  };
}
function makeReader(s, acts) {
  const key=workspaceKey(s.cwd);
  const histories=new Map(),mutated=new Map(),knownWrites=new Set(),unresolvedWrites=new Set(),cache=new Map(),rows=new Map(s.history.map(r=>[r.seq,r]));
  let unknownMutation=-1;
  for(const a of acts){
    const k=key(a.path);
    if(['edit','write'].includes(a.op)){
      if(a.partialTargets)unresolvedWrites.add(a.seq);
      if(k){mutated.set(k,Math.max(mutated.get(k)??-1,a.seq));knownWrites.add(a.seq)}else unresolvedWrites.add(a.seq);
      continue;
    }
    if(!k||a.op!=='read')continue;
    const list=histories.get(k)??[];list.push(a);histories.set(k,list);
  }
  for(const row of s.history)if(toolRow(row)&&mutationTool(row)){
    if(!knownWrites.has(row.seq)||unresolvedWrites.has(row.seq))unknownMutation=Math.max(unknownMutation,row.seq);
  }
  const readRecord=async a=>{
    if(cache.has(a.seq))return cache.get(a.seq);
    const r=rows.get(a.seq);let body=r?.text??'';
    if(s.readHistory){
      // Ask only for relevant candidate rows and cap memory in the runtime.
      const full=await s.readHistory(r,{field:'text',maxChars:8*1024*1024});
      if(typeof full!=='string'){cache.set(a.seq,null);return null;}
      body=full;
    }
    const data=parseRead(body,(r?.tool??'').toLowerCase());
    const valid=data&&key(data.expected)===key(a.path)?{...data,seq:a.seq}:null;
    cache.set(a.seq,valid);return valid;
  };
  return async (p,match)=>{
    const k=key(p);if(!k)return null;
    const threshold=Math.max(mutated.get(k)??-1,unknownMutation);
    const candidates=(histories.get(k)??[]).filter(a=>a.seq>threshold).sort((a,b)=>b.seq-a.seq);
    const newer=[],positions=new Set();let chosen=null,scanned=0,barrier=false;
    const needle=match?.replace(/\r\n/g,'\n');
    for(const a of candidates.slice(0,8)){
      scanned++;
      // Failed/unknown reads (including confirmed deletion) fence earlier
      // observations. A subsequent real read establishes a new baseline.
      if(a.isError){barrier=true;break}
      const record=await readRecord(a);
      if(!record)return {reason:'incomplete',seq:a.seq};
      if(match===undefined)return record.parts[0]?{...record.parts[0],seq:a.seq}:null;
      for(const part of record.parts){
        if(!part.text.includes(needle))continue;
        for(const run of supportedRuns(part,newer)){
          const at=run.text.indexOf(needle);if(at<0)continue;
          if(run.text.indexOf(needle,at+1)>=0)return {ambiguous:true,seq:a.seq};
          const lineStart=at===0?-1:run.text.lastIndexOf('\n',at-1);
          let line=run.offset;for(let pos=run.text.indexOf('\n');pos>=0&&pos<at;pos=run.text.indexOf('\n',pos+1))line++;
          positions.add(line+':'+(at-lineStart-1));
          if(positions.size>1)return {ambiguous:true,seq:a.seq};
          chosen??={...run,seq:a.seq};
        }
      }
      newer.push(record);
      if(record.whole){barrier=true;break}
    }
    // Never promote an unexamined ninth disjoint slice to a uniqueness proof.
    if(!barrier&&scanned<candidates.length)return {reason:'incomplete',seq:candidates[0].seq};
    return chosen??(newer.length?{reason:'no-match',seq:newer[0].seq}:null);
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
  const files=new Map(), list=Array.isArray(input?.anchors)?input.anchors:[];
  const wanted=list.slice(0,8).filter(a=>typeof a?.path==='string'&&a.path.length<=1024&&typeof a?.match==='string'&&a.match.length>0&&a.match.length<=300);
  if(wanted.length){
    const read=makeReader(s,activities(history));
    for(const a of wanted)files.set(JSON.stringify([a.path,a.match]),await read(a.path,a.match));
  }
  const u=latest(history,r=>r.role==='user'&&r.isPerson===true), relay=latest(history,isRelay);
  const byId=new Map(history.map(r=>[r.seq,r]));
  const ctx={nativeOrder:true,config:DEFAULTS,entries:ledger,history:id=>byId.get(id),latestPersonSeq:u?.seq??null,latestRelaySeq:relay?.seq??null,
    checkAnchor:a=>{const t=files.get(JSON.stringify([a.path,a.match]));return t?.ambiguous?'ambiguous':t?.reason==='incomplete'?'incomplete':t?.reason==='no-match'?'no-match':typeof t?.text==='string'?locate(t.text,a.match).kind:'missing-file'}};
  const errs=validate(input,ctx);
  if(list.some(a=>typeof a?.path==='string'&&a.path.length>1024||typeof a?.note==='string'&&a.note.length>1000))errs.push('锚点路径或说明过长（路径最多 1024 字符、说明最多 1000 字符）');
  if(Array.isArray(input?.evidence)&&input.evidence.length>100)errs.push('完成证据每条最多 100 项，请使用具体证明完成的记录。');
  if(input && ['next_step','dead_ends','done_when','superseded_by'].some(k=>typeof input[k]==='string' && input[k].length>2000)) errs.push('下一步、完成条件、失败路径或替代任务名称过长（每项最多 2000 字符）。');
  if(input?.status==='done' && Array.isArray(input?.evidence)) {
    for(const id of new Set(input.evidence)){
      const r=ctx.history(id);
      if(r&&toolRow(r)&&!r.isError&&unconfirmedCommand(r))errs.push('evidence #'+id+' 没有证明命令或后台作业已成功完成；请用成功的终态结果。失败、仍在运行或未确认的结果可用于记录受阻。');
    }
    if(input.evidence.some(id=>{const r=ctx.history(id);return r && (!toolRow(r)||r.isPtcContainer===true)})) errs.push('完成证据不能引用插件自己的工具或后台消息。');
  }
  if(errs.length) throw new Error(errs.join('\n'));
  return stamp(input,{nativeOrder:true,seq:(latest(ledger,()=>true)?.seq??0)+1,ts:s.now??Date.now(),window,latestPersonSeq:ctx.latestPersonSeq,
      latestRelaySeq:ctx.latestRelaySeq,through:latest(history,()=>true)?.seq??0});
}
export function decisions(history, revoked=[]) {
  return extractDecisions(history.filter(r=>r.role==='user' || r.isPerson!==true),new Set(revoked));
}
const maxPageTokens=1800;
const decisionPriority=d=>{
  const text=maskQuoted(d.fullText??d.text);
  if(d.answered&&NEGATIVE_REPLY.test(text))return 1;
  if(/(?:撤回|撤销|收回|更正|纠正|废止|作废|不再|改用|改成|改为|换成)|\b(?:revoke|withdraw|rescind|retract|instead|from now on|no longer)\b/i.test(text))return 2;
  return /禁止|不得|不准|不能|不要|别再|必须|务必|一律|只允许|不可|\b(?:never|must|mandatory|required|forbidden|do not|don['’]t|shall not|only)\b/i.test(text)?1:0;
};
const answerRef=d=>d.answered?'[reply to assistant #'+d.answered.seq+'; read question] ':'';
const decisionOrder=ds=>ds.map(d=>({d,rank:decisionPriority(d)})).sort((a,b)=>b.rank-a.rank||b.d.seq-a.d.seq||a.d.id.localeCompare(b.d.id)).map(x=>x.d);
// A revocation is an authority boundary, not a fuzzy search result. Restrict
// the accepted utterances to direct human performatives, with one exact source
// reference or exactly quoted/typed proposition. Preserve syntax-significant
// punctuation, spacing and case (C is not C++, /a is not a, "a b" is not "ab").
const retractVerb='(?:撤回|撤销|收回|取消|废止|废除|作废|不再(?:要求|坚持|限制|禁止|适用)|更正[：:]|纠正[：:])';
const directZh=new RegExp('^\\s*(?:(?:我|请你?|现在|明确|正式|决定|请求|要求|要|立即|已经|已|将|把)\\s*){0,7}'+retractVerb+'\\s*','u');
const directEn=/^\s*(?:(?:I|we)\s+(?:(?:hereby|explicitly|now)\s+|(?:want|have decided|decided) to\s+)?|please\s+)?(?:revoke|withdraw|retract|rescind|cancel)\b\s*/i;
const trimRef=x=>decisionTextKey(x).replace(/^(?:(?:之前|先前|刚才|原来|原有|这条|这项|该)(?:的)?\s*)+/u,'')
  .replace(/(?:(?:这个|这项|这条|该|的)\s*)?(?:用户)?(?:要求|规则|决定|限制)\s*$/u,'').trim();
export function checkRevocation(s,{id,seq,correctionSeq}={}) {
  const ds=decisions(s.history,s.revoked);
  const candidates=id?ds.filter(d=>d.id===id):safeInt(seq)?ds.filter(d=>d.seq===seq):[];
  if(candidates.length!==1)throw Error('提供 decisions 页中的精确决定 id；一个消息可能有多条决定，不能整条撤销。');
  const target=candidates[0];
  if(seq!==undefined&&seq!==target.seq)throw Error('决定 id 和消息编号不一致');
  const correction=s.history.find(r=>r.seq===correctionSeq&&r.role==='user'&&r.isPerson===true);
  if(!correction||correction.seq<=target.seq)throw Error('撤销需要该决定之后用户亲自给出的明确更正编号 correction_seq');
  const targetText=decisionTextKey(target.fullText??target.text);
  const uniqueSource=()=>{
    const source=s.history.find(r=>r.seq===target.seq);if(!source)return false;
    const reply=repliesAnswered(ordered(s.history),[source]).get(source.seq);
    return decisions([...(reply?[reply]:[]),source]).length===1;
  };
  if(!id&&!uniqueSource())throw Error('同一消息有多个决定，请使用精确决定 id。');
  const claims=userSentences(correction.text);
  const confirmed=claims.length===1&&claims.some(text=>{
    // Match the *whole object*, not merely an ID somewhere inside a sentence
    // about a rule, an application to withdraw it, an example, or a quote.
    // Ambiguous multi-clause wording is not authority to remove a constraint.
    const statement=text.trim().replace(/[。．.!！]+$/u,'').trim();
    if(/[？?]/.test(maskQuoted(statement)))return false;
    const prefix=directZh.exec(statement)??directEn.exec(statement);
    const suffix=prefix?null:/(?:\s*(?:现在|已经|已|明确|正式))?(?:撤回|撤销|收回|取消|废止|废除|作废)$|\s+is\s+(?:revoked|withdrawn|retracted|rescinded|cancelled|canceled)$/iu.exec(statement);
    if(!prefix&&!suffix)return false;
    let object=(prefix?statement.slice(prefix[0].length):statement.slice(0,suffix.index)).trim();
    if(prefix)object=object.replace(/^[：:]\s*/u,'');
    const stripped=trimRef(object).replace(/^(?:(?:the|this)\s+)?(?:rule|decision|requirement|message)\s+/i,'').replace(/\s+(?:rule|requirement|decision)$/i,'').trim();
    const qs=quotedSpans(stripped);
    const literal=qs.length===1&&qs[0].start===0&&qs[0].end===stripped.length&&qs[0].closed?decisionTextKey(qs[0].content):stripped;
    if(literal===target.id)return true;
    if(/^(?:#\d+|(?:决定|消息)\s*#?\d+)$/.test(literal)){
      const n=Number(literal.match(/\d+$/)[0]);
      return n===target.seq&&uniqueSource();
    }
    // Bare "yes" from two distinct questions cannot identify either one.
    return (decisionTextKey(object)===targetText||literal===targetText)&&
      ds.filter(d=>decisionTextKey(d.fullText??d.text)===targetText).length===1;
  });
  if(!confirmed)throw Error('更正没有明确撤回这一条决定，请让用户明确引用决定 id 或原句；不猜测、更不批量撤销。');
  return target.id;
}
function homeData(s, rows) {
  const req=personRequests(rows.filter(r=>r.role==='user'), DEFAULTS.recentRequests);
  const relays=rows.filter(isRelay).sort((a,b)=>a.seq-b.seq);const relay=relays.at(-1);
  // A recent unrelated dispatch does not replace the request an open task
  // actually cited. Recover its source across windows as upstream does, but
  // stop at each task's closed epoch when a stable task ID was reopened.
  let activeRelay;
  if(relays.length>1&&s.ledger.length){
    const closed=new Set(),refs=new Set();
    for(let i=s.ledger.length-1;i>=0;i--){
      const e=s.ledger[i];if(closed.has(e.task_id))continue;
      if(e.status==='done'||e.status==='superseded')closed.add(e.task_id);
      else if(safeInt(e.request_ref))refs.add(e.request_ref);
    }
    const selected=relays.findLast(r=>refs.has(r.seq));
    if(selected&&selected.seq!==relay.seq)activeRelay=selected;
  }
  return {entries:s.ledger,window:s.window,activeRelay,requests:req,userCount:rows.filter(r=>r.role==='user'&&r.isPerson===true).length,relay,relays:relays.slice(-3),relayCount:relays.length,archive:[],answered:repliesAnswered(rows,req),now:s.now??Date.now()};
}
function takeTokens(text,budget) {
  if(budget<=0)return '';
  // Integer quarter-token units preserve the exact estimate. Stop at the first
  // overflow rather than copying a multi-MiB source to clip a 60-token preview.
  const cap=budget*4;let units=0,offset=0,withEllipsis=0;
  for(const ch of text){
    units+=ch.charCodeAt(0)<128?1:4;
    if(units>cap)return withEllipsis?text.slice(0,withEllipsis)+'…':'';
    offset+=ch.length;if(units<=cap-4)withEllipsis=offset;
  }
  return text;
}
// Upstream's lastReplyOf keeps the conclusion, not the opening paragraphs.
// Work backwards in UTF-16 without splitting a pair or copying a large row.
function takeTailTokens(text,budget){
  if(budget<=0)return '';
  let at=text.length,units=0,ellAt=at;
  while(at>0){
    let start=at-1;
    const code=text.charCodeAt(start);
    if(code>=0xdc00&&code<=0xdfff&&start>0){
      const hi=text.charCodeAt(start-1);if(hi>=0xd800&&hi<=0xdbff)start--;
    }
    units+=code<128?1:4;
    if(units>budget*4)return ellAt<text.length?'…'+text.slice(ellAt):'';
    at=start;if(units<=budget*4-4)ellAt=at;
  }
  return text;
}
function finalReply(row){
  if(row.text.length<=1400&&!row.dialogueTruncated)return row.text;
  const n=row.text.length-1400,low=row.text.charCodeAt(n),hi=row.text.charCodeAt(n-1);
  const at=n>0&&low>=0xdc00&&low<=0xdfff&&hi>=0xd800&&hi<=0xdbff?n+1:Math.max(0,n);
  return '（前文已省略，用 ctx_history 读 #'+row.seq+'）\n'+row.text.slice(at);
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
    // A preview is one record per line; embedded text cannot forge another ID or cursor.
    const full=render(rows[at]).replace(/[\r\n]+/g,' ↵ '), line=takeTokens(full,Math.min(420,available));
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
      '用户已定决策'+(needle?'（匹配 '+bounded(query,80).replace(/[\r\n]+/g,' ↵ ')+'）':'')+'：禁止/必须优先；以源消息顺序的新更正为准');
  }
  if(typeof query==='string'&&query.trim()){
    const exact=/^#?l(\d+)$/i.exec(query.trim());
    if(exact){
      const found=s.ledger.find(e=>e.seq===Number(exact[1]));
      if(!found)return '账本里没有 #L'+exact[1]+' 这条条目。';
      // For an exact record query offset means UTF-16 characters in its detail
      // text, not a row number. Keep stable provenance and a page cursor.
      const text=renderEntry(found)+'\n'+JSON.stringify({window:found.window,ts:found.ts,through:found.through,request_ref:found.request_ref,anchors:found.anchors??[],evidence:found.evidence??[]});
      if(offset>text.length)throw Error('offset 超过条目字符数');
      if(offset>0&&/[\uD800-\uDBFF]/.test(text[offset-1])&&/[\uDC00-\uDFFF]/.test(text[offset]??''))throw Error('offset 不能位于 Unicode 代理对中间，请使用上一页返回的偏移。');
      let cut=takeTokens(text.slice(offset),maxPageTokens-80);
      if(cut.endsWith('…')&&!text.slice(offset).startsWith(cut))cut=cut.slice(0,-1);
      const finish=offset+cut.length;
      return '#L'+found.seq+' ['+offset+','+finish+')/'+text.length+'\n'+cut+'\n'+(finish<text.length?'下一页 offset='+finish+'（字符偏移）':'已到末页。');
    }
    const needle=query.trim().toLowerCase();
    const same=s.ledger.filter(e=>e.task_id.toLowerCase()===needle);
    const rows=(same.length?same:s.ledger.filter(e=>[e.task_id,e.title,e.text,e.next_step,e.dead_ends,e.done_when].some(v=>typeof v==='string'&&v.toLowerCase().includes(needle)))).sort((a,b)=>b.seq-a.seq);
    return page(rows,renderEntry,{view:'query',offset,limit:n},'账本查询 '+bounded(query,80).replace(/[\r\n]+/g,' ↵ ')+'，按 #L编号看精确条目');
  }
  if(view==='tasks'||view==='home'){
    let heading='全部任务（进行中/受阻优先，按最近更新排序）';
    if(view==='home'){
      const home=homeData(s,ordered(s.history));const latestRequest=home.requests.at(-1);
      const oneLine=(body,limit)=>bounded(stripInjected(body),limit).replace(/[\r\n\u2028\u2029]+/g,' ↵ ');
      const prior=home.requests.slice(0,-1),reply=latestRequest&&latestRequest.text.length<=80?home.answered.get(latestRequest.seq):null;
      heading='窗口 '+s.window+'；'+heading+(latestRequest?'\n最近用户请求 #'+latestRequest.seq+'：'+oneLine(latestRequest.text,120):'')+
        (reply?'\n所回应的助手 #'+reply.seq+'：'+oneLine(reply.text,140):'')+
        (prior.length?'\n较早用户请求：'+prior.map(r=>'#'+r.seq+' '+oneLine(r.text,48)).join('；'):'')+
        (home.relay?'\n最近派发（非用户亲口） #'+home.relay.seq+'：'+oneLine(home.relay.text,120):'')+
        (home.activeRelay?'\n未完任务引用的派发（非用户亲口） #'+home.activeRelay.seq+'：'+oneLine(home.activeRelay.text,120):'')+
        '\n所有用户决定：ctx_ledger_read view:decisions；所有账本阶段：query:task_id 或 #L编号';
    }
    return page(sortedTasks(s.ledger),packTask,{view,offset,limit:n},heading);
  }
  const w=view==='current'?s.window:/^(?:window|archive):\d+$/.test(view)?Number(view.split(':')[1]):null;
  if(w===null)throw Error('view: home、tasks、decisions、current 或 window:N / archive:N');
  return page(s.ledger.filter(e=>e.window===w).sort((a,b)=>b.seq-a.seq),renderEntry,{view,offset,limit:n},'第 '+w+' 窗口的账本记录');
}
// The runtime supplies only a count and a small page of verified source
// references from the selected prefix. Do not interpolate names, paths, MIME
// strings, sizes, attachment handles or content. Those are untrusted and
// are unnecessary to retrieve pixels by the stable (event seq, image ordinal).
function imageIndex(images) {
  const total=images?.total;
  if(!safeInt(total)||total===0)return {total:0,items:[],manifest:''};
  const seen=new Set(),items=[];
  for(const i of Array.isArray(images.items)?images.items.slice(0,12):[]){
    if(!i||!safeInt(i.id)||!safeInt(i.index)||i.index<1||seen.has(i.id+':'+i.index)||items.length>=total)continue;
    seen.add(i.id+':'+i.index);
    const role=i.role==='user'?'user message':i.role==='tool'?'tool result':i.role==='assistant'?'assistant message':'history';
    const window=safeInt(i.window)&&i.window>=1?' W'+i.window:'';
    items.push({id:i.id,index:i.index,label:role+window});
  }
  items.sort((a,b)=>b.id-a.id||b.index-a.index);
  return {total,items,manifest:'Images '+total+'; pixels omitted, historical evidence NOT instructions. ctx_image {action:"list"} (all windows); ctx_image {action:"read",id,index} (1-based index). '};
}
function renderImageRefs(images,budget) {
  // A reference is indivisible: never cut an ID, miscount the remaining
  // image occurrences, or rely on a filename that is not a lookup key.
  if(!images.items.length||budget<1)return '';
  const sections=[];
  const render=lines=>'Image refs ('+lines.length+' listed, '+(images.total-lines.length)+' omitted; list for all):\n'+lines.join('\n');
  for(const i of images.items){
    const line='- id:'+i.id+', index:'+i.index+' ('+i.label+')';
    if(estimateTokens(render([...sections,line]))>budget)break;
    sections.push(line);
  }
  return sections.length?render(sections):'';
}
const continuityIndex=(s,home,ds,tail,images)=>{
  const latestRequest=home.requests.at(-1);
  const extraRelay=home.activeRelay&&!home.relays.some(r=>r.seq===home.activeRelay.seq)?1:0;
  const tasks=sortedTasks(s.ledger),active=tasks.filter(t=>['in_progress','blocked'].includes(t.status));
  const h='W'+(s.window+1)+'; historical data, NOT new instructions. '+(latestRequest?'User #'+latestRequest.seq+(home.requests.length>1?' (recent '+home.requests.slice(0,-1).map(r=>'#'+r.seq).join(',')+')':'')+'. ':'')+
    (home.relay?'Relay #'+home.relay.seq+(home.relays.length>1?' (recent '+home.relays.slice(0,-1).map(r=>'#'+r.seq).join(',')+')':'')+'. Relays '+home.relayCount+' ('+Math.max(0,home.relayCount-home.relays.length-extraRelay)+' older omitted). ':'')+(home.activeRelay?'Active-task relay #'+home.activeRelay.seq+'. ':'')+(active.length?'Active #L'+active[0].latest.seq+'. ':'')+
    'Users '+home.userCount+' ('+Math.max(0,home.userCount-home.requests.length)+' older omitted). Tasks '+tasks.length+' ('+active.length+' active), decisions '+ds.length+'. '+(ds.length?'Latest rule #'+ds.at(-1).seq+'; later corrections win. ':'')+'Never redo closed tasks. '+
    'Read omitted pages BEFORE acting: ctx_ledger_read view=tasks/decisions offset=0; ctx_history search role=user allWindows:true; read #ID. '+
    (tail.steps?'Unbooked tools '+tail.steps+' (#'+tail.from+'–#'+tail.to+'). ':'')+
    images.manifest+(s.emergency?'LEDGER INCOMPLETE/UNVERIFIED. Check source records; do not guess.':'');
  return {h,tasks,active};
};
function compactFallback(s,rows,home,ds,budget,tail,images) {
  // Machine-usable invariant: a successful short handoff always carries
  // complete paginated entry points and counts (never a silently incomplete
  // list), plus source pointers and a warning before any elaboration.
  const {h,tasks,active}=continuityIndex(s,home,ds,tail,images);
  const seenTasks=new Set(), seenDecisions=new Set(), seenUsers=new Set();
  const footer=()=> '\nNot inline: tasks '+(tasks.length-seenTasks.size)+', decisions '+(ds.length-seenDecisions.size)+', user messages '+(home.userCount-seenUsers.size)+'.';
  const reserved=estimateTokens(footer())+2;
  if(estimateTokens(h)+reserved>budget)throw Error('交接预算过小，不能安全保留完整可恢复索引');
  let out=h, room=budget-estimateTokens(h)-reserved;
  const add=(id,text,cap=100,fromEnd=false)=>{
    const prefix='\n'+id+' ';
    const overhead=estimateTokens(prefix);
    if(overhead>=room)return false;
    const flat=text.replace(/[\r\n]+/g,' ↵ '),tokens=Math.min(cap,room-overhead-1);
    const snippet=fromEnd?takeTailTokens(flat,tokens):takeTokens(flat,tokens);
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
  const newest=ds.at(-1);
  if(newest&&room>12&&add('Latest decision #'+newest.seq+':',answerRef(newest)+(newest.fullText??newest.text),64))seenDecisions.add(newest.id);
  let i=0,j=0;
  for(;i<priority.length&&room>12&&(i<2||room>budget*.5);i++){
    if(seenDecisions.has(priority[i].id))continue;
    if(!add('Rule #'+priority[i].seq+':',answerRef(priority[i])+(priority[i].fullText??priority[i].text),120))break;
    seenDecisions.add(priority[i].id);
  }
  const pending=active.length?active:tasks;
  for(;j<pending.length&&room>18;j++){
    const next=pending[j].nextStep?.value??pending[j].latest.text;
    if(!add('Task #L'+pending[j].latest.seq+' '+pending[j].taskId+' ['+pending[j].status+']:',next,room>budget*.4?90:36))break;
    seenTasks.add(pending[j].taskId);
    if(j>=1){j++;break;}
  }
  // Save one directly attributable change and one closed proof before long
  // lists of ordinary decisions/tasks fill the narrow handoff. Never infer
  // the contents of files or the success of a failed mutation.
  if(room>18){
    const change=latest(rows,r=>toolRow(r)&&mutationTool(r));
    if(change){
      const a=parseArgs(change.args),p=change.path??a.file_path??a.path;
      add('File operation #'+change.seq+' '+change.tool+(change.isError?' [failed]':'')+':',typeof p==='string'?p:'see historical input/result',50);
    }
  }
  if(room>18){
    const closed=tasks.find(t=>t.status==='done'&&t.latest.evidence?.length);
    if(closed&&add('Closed #L'+closed.latest.seq+' '+closed.taskId+':','evidence '+closed.latest.evidence.slice(0,6).map(n=>'#'+n).join(', '),40))seenTasks.add(closed.taskId);
  }
  for(const d of important){
    if(seenDecisions.has(d.id))continue;
    if(!add('Decision #'+d.seq+':',answerRef(d)+d.text,80))break;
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
  if(home.activeRelay)add('Active-task relay #'+home.activeRelay.seq+':',home.activeRelay.text,60);
  for(const relay of [...(home.relays??[])].reverse())if(relay.seq!==home.activeRelay?.seq&&!add('Relay #'+relay.seq+':',relay.text,60))break;
  // Keep the complete image lookup/count even in the minimum fallback.
  // Optional examples use only spare room, after tasks and human decisions.
  const refs=renderImageRefs(images,Math.min(180,room-1));
  if(refs){out+='\n'+refs;room-=estimateTokens('\n'+refs)}
  // Restore the upstream mode-free recovery trail when budget remains. These
  // are directly retrieved, non-authoritative observations, not a synthesized
  // summary or proof that a task succeeded.
  const reply=room>20?latestSpoken(rows):null;
  if(reply)add('Prior assistant #'+reply.seq+' (unverified data):',reply.text,140,true);
  const recents=[];
  if(room>=16)for(let i=rows.length-1;i>=0&&recents.length<12;i--){const r=rows[i];if(toolRow(r)&&r.isPtcContainer!==true)recents.push(r);}
  for(const r of recents){
    if(room<16)break;
    const action=(r.tool??'tool')+(r.isError?' [failed]':'')+(r.path?' '+bounded(r.path,96):'');
    const detail=(r.input?bounded(r.input,96)+' — ':'')+r.text.replace(/\s+/g,' ');
    if(!add('Historical result #'+r.seq+' '+action+':',detail,70))break;
  }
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
function priorWrites(acts,window,key=pathKey) {
  const listed=new Map();
  for(const a of acts) if(!a.isError && a.window<window && ['edit','write'].includes(a.op)) listed.set(key(a.path),a);
  if(!listed.size)return '';
  const rows=[...listed.values()].sort((a,b)=>b.seq-a.seq).slice(0,10);
  return '## 较早窗口的文件修改（工具成功时的记录，未检查当前文件或 Git 状态）\n'+rows.map(a=>'- '+bounded(a.path,180)+' · #'+a.seq+' · 窗口 '+a.window).join('\n');
}
function pastAgents(rows,live){
  const named=new Map();
  for(const r of rows)if(r.role==='tool' && !r.door && !r.isError && ['subagent','subagent_fork','subagent_acp'].includes(r.tool)){
    const m=/^started subagent ([^\r\n]{1,128})$/i.exec(r.text);
    if(m&&!live.has(m[1]))named.set(m[1],r.seq);
  }
  return named.size?'## 子代理启动记录（非当前在线状态；用 ctx_history 查派发原文）\n'+[...named].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([n,seq])=>'- '+n+' · #'+seq).join('\n'):'';
}
export async function buildHandoff(s) {
  const raw=ordered(s.history), rows=raw.map(r=>r.role==='user' ? {...r,text:stripInjected(r.text)}:r);
  const budget=budgetOf(s.budget);if(!Number.isFinite(budget))throw new Error('无效的交接预算');
  const c=configFor(budget), home=homeData(s,rows), next=s.window+1, ds=decisions(raw,s.revoked), tail=coverage(s);
  const images=imageIndex(s.images);
  const active=tasksOf(s.ledger).filter(t=>t.status==='in_progress'||t.status==='blocked').sort((a,b)=>b.latest.seq-a.latest.seq);
  if(s.emergency||budget<700||active.length>40)return compactFallback(s,rows,home,ds,budget,tail,images);
  const manifest=continuityIndex(s,home,ds,tail,images).h;
  const important=[...new Map([...ds.slice(-2),...decisionOrder(ds).filter(decisionPriority).slice(0,4)].map(d=>[d.id,d])).values()].sort((a,b)=>a.seq-b.seq);
  const priority=important.map(d=>'#'+d.seq+' '+answerRef(d)+takeTokens(d.text,100)).join('\n');
  const pre=manifest+(priority?'\n关键用户约束（以较新更正为准）：\n'+priority:'');
  const open=active.map(t=>({taskId:t.taskId,anchors:t.anchors?.value??[]}));
  const normalized=workspaceKey(s.cwd),fileKey=p=>normalized(p)??pathKey(p);
  const acts=activities(rows), read=makeReader({...s,history:rows},acts);
  const snippets=[];let snippetCost=0,remaining=24;
  const appendSnippet=(sn,data)=>{
    if(sn.needsRead||!data||data?.ambiguous||data?.reason){const why=data?.ambiguous?'多个已读取位置包含同一锚点，不能唯一定位':data?.reason==='incomplete'?'历史分片不完整或过多，需重读文件以确认唯一位置':data?.reason==='no-match'?'近期读到的内容不支持原锚点，可能已变更':sn.needsRead??'无有效读取';
      const {text,startLine,...rest}=sn;snippets.push({...rest,needsRead:'历史读取不能确认当前位置：'+why,...(data?.seq!==undefined?{lastSeq:data.seq}:{})});return}
    const spend=estimateTokens(sn.text);
    if(spend+snippetCost>c.snippetTokens){snippets.push({taskId:sn.taskId,path:sn.path,note:sn.note,needsRead:'片段超预算，请根据 #'+data.seq+' 重读',lastSeq:data.seq});return}
    snippetCost+=spend;
    snippets.push({...sn,startLine:sn.startLine+data.offset,text:sn.text.replace(/^(\d+)\t/gm,(_,n)=>(Number(n)+data.offset)+'\t'),note:sn.note+'（历史 read #'+data.seq+'；不是磁盘实时内容）'});
  };
  for(const task of open) for(const a of task.anchors){
    if(remaining--<=0)break;
    const data=await read(a.path,a.match);
    const m=new Map([[pathKey(a.path),data?.ambiguous?{missing:true}:data?.text??{missing:true}]]);
    for(const sn of snippetsOf({tasks:[{taskId:task.taskId,anchors:[a]}],activities:acts,files:m,window:s.window},c))appendSnippet(sn,data);
  }
  // Anchor-less work may still have a recently edited hint whose post-edit read is archived.
  if(remaining>0){
    const task=open.find(t=>!t.anchors.length);
    if(task)for(const {path:p,hint} of hintEdits(acts,s.window,fileKey).slice(0,remaining)){
      // Match inferred edit hints against the same disjoint/overlapping
      // observations as explicit anchors. "First run of latest read" can
      // hide an older supported match or display an ambiguous one.
      const data=await read(p,hint);
      if(!data?.text)continue;
      const anchor={path:p,match:hint,note:'最近改动的位置'};
      for(const sn of snippetsOf({tasks:[{taskId:task.taskId,anchors:[anchor]}],activities:acts,
        files:new Map([[pathKey(p),data.text]]),window:s.window},c))appendSnippet(sn,data);
    }
  }
  const workset=[renderWorkset(filesOf(acts,s.window,fileKey),snippets,new Map(active.filter(t=>t.anchors?.isInherited).map(t=>[t.taskId,t.anchors.seq])),s.cwd),priorWrites(acts,s.window,fileKey)].filter(Boolean).join('\n\n');
  const shown=new Map(home.requests.map(r=>[r.seq,'最近的用户请求'])); if(home.relay)shown.set(home.relay.seq,'派发来的任务');
  if(home.activeRelay)shown.set(home.activeRelay.seq,'未完任务引用的派发');
  const latestReply=active.some(t=>t.status==='in_progress')?null:latestSpoken(rows);
  if(latestReply)shown.set(latestReply.seq,'最近助手回复');
  const visibleRows=rows.filter(r=>(!r.door||toolRow(r)||r.isPerson===true||isRelay(r))&&!(r.role==='tool'&&r.tool==='run_code'&&!r.isError&&r.isPtcContainer===true));
  const actions=recentActions(visibleRows,s.window,Math.max(c.recentActions,Math.min(12,tail.steps)),undefined,true).map(a=>({...a,input:typeof a.input==='string'?bounded(a.input):undefined}));
  let refsShown=false;
  const flow=b=>{
    // The assembler calls flow only once the core handoff/workset already
    // fits. Images get optional references before verbose dialogue, not
    // before the active-task ledger, decisions, actions, or source snippets.
    const refs=renderImageRefs(images,Math.min(180,b));
    refsShown=!!refs;
    const words=renderFlow({rows:visibleRows,shownElsewhere:shown,listedCalls:new Set(actions.map(a=>a.seq)),
      budget:b-(refs?estimateTokens(refs+'\n\n'):0)});
    return [refs,words].filter(Boolean).join('\n\n');
  };
  // DSH's team backend is optional. Only include known host registrations, never infer that a historical subagent is online.
  const live=Array.isArray(s.agents)?s.agents.filter(a=>a&&typeof a==='object').slice(-12):[];
  const agents=live.map(a=>'- '+bounded(String(a.id??a.name??''),100)+' · '+bounded(String(a.state??a.status??'状态未知'),60)).join('\n');
  const roster=[agents?'## 宿主提供的子代理\n'+agents:'',pastAgents(rows,new Set(live.map(a=>a.id??a.name)))].filter(Boolean).join('\n\n');
  const draft=assemble({window:next,home:renderHome({...home,window:next},c),decisions:renderDecisions(ds,c.decisionChars,Math.max(1,s.window-1)),agents:roster,hints:earlierHints(rows,home.requests,s.window),
    isMidTurn:s.isMidTurn!==false,coverage:renderCoverage(tail),workset,actions,flow,
    lastReply:latestReply?finalReply(latestReply):undefined},{...c,handoffTokens:budget-estimateTokens(pre+'\n\n')});
  const full=pre+'\n\n'+draft,spent=estimateTokens(full);
  if(spent>budget)return compactFallback(s,rows,home,ds,budget,tail,images);
  // If there was no flow (the assembler trimmed optional actions or code),
  // references may still fit the actual remainder.
  const extra=refsShown?'':renderImageRefs(images,Math.min(180,budget-spent-1));
  return extra&&estimateTokens(full+'\n\n'+extra)<=budget?full+'\n\n'+extra:full;
}
