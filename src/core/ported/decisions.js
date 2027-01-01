// Adapted from ctx-mod 0.2.0 (46128c34). Copyright (c) 2026 yadaz; MIT, see LICENSE.
import { repliesAnswered, spokenText } from './history.js';
import { MOD_NOTE_HEADS } from './types.js';
import { createHash } from 'node:crypto';
export const MAX_DECISION_CHARS = 300;
const REPLY_MAX_CHARS = 24;
const ANSWERED_HEAD_CHARS = 60;
const ANSWERED_TAIL_CHARS = 100;
const CONSTRAINT_MARKERS = [
  /撤回|撤销|收回|废止|作废|不再(?:要求|坚持|限制|适用)|改用|改为|换成|\b(?:revoke|withdraw|retract|rescind)\b/i,
  /\b(?:must|shall|cannot|may not|(?:is|are) (?:required|mandatory|forbidden)|a hard requirement)\b/i,
  /^(?:we (?:must|will|shall|decided)|I (?:require|confirm|want|choose|chose)|(?:please )?(?:always|never|must|do not|don['’]t|keep|only use|use only|use|avoid|preserve|prefer|require))\b/i,
    /不要/,
    /不用/,
    /别再?[用把在给写改动碰删加调弄]/,
    /(?:^|[，,、；;：:\s])别(?!的|人)/,
    /必须/,
    /务必/,
    /一律/,
    /以后/,
    /默认/,
    /先[^。！？!?\n]{1,40}再/,
    /改成/,
    /就用/,
    /统一/,
    /禁止/,
    /不准/,
    /保留/,
    /只用/,
    /只做/,
    /仅用/,
    /只允许/,
    /只给/,
    /不能再/,
    /不再/,
    /还得/,
    /得要/,
    /要能/,
    /需要(?:你|按|用|先|只|做|能|把|改|加|跑|测)/,
    /应该(?:用|按|只|先|直|默)/,
    /就先/,
    /不跑/,
    /别跑/,
    /就行(?:了)?/,
    /没必要/,
    /先[^。！？!?\n]{1,40}吧/,
    /只[^。！？!?\n]{0,20}不/,
    /仿造|仿照/,
    /(?:^|[\s，,、])[\d][\d.%％万千wkKW]*\s*(?:吧|呗)[。！!]*$/
];
const TRAILING_PARTICLE = '(?:吧|呗|啊|呀|哈|了|哦|嘛)?[。．.!！?？]*$';
export const NEGATIVE_REPLY=/^(?:no(?: thanks)?|nope|not approved|declined|rejected|不同意|不批准|不可以|不接受|不行|否|不)[。．.!！\s]*$/i;
const REPLY_MARKERS = [
    NEGATIVE_REPLY,
  /^(?:yes|confirmed|approved|agreed|go ahead|option [A-Za-z0-9])(?:[.!\s]|$)/i,
    /^(?:嗯|好|那|就|还是|都|全部)*\s*(?:可以|好的|确认|同意|是的|没问题|就这样|ok|OK)/,
    /^(?:嗯|好|那|就|\s)*(?:行|好|对)(?=$|[\s，,。．.!！?？]|(?:吧|呗|啊|呀|哈|了|哦|嘛))/,
    /^(?:就|那|还是|都|全部)*\s*选\s*[A-Za-z0-9一二三四五六七八九十]/,
    new RegExp(`^[A-Za-z0-9一二三四五六七八九十]+(?:\\s*[+＋]\\s*[A-Za-z0-9一二三四五六七八九十]+)+${TRAILING_PARTICLE}`)
];
const BARE_ANSWER = /^(?:(?:嗯|好|那|就|\s)*(?:可以|行|好的|好|确认|同意|对|是的|没问题|就这样)(?:吧|呗|啊|呀|哈|了|哦|嘛)?|yes|yep|ok(?:ay)?|confirmed|approved|agreed|go ahead)(?:[。．.!！?？])*$/i;
const ASKING_OPEN = /^(?:要不要|能不能|可不可以|是不是|有没有|行不行|会不会|为什么|为啥|怎么|如何|哪里|哪个|是否)/;
const ASKING_END = /(?:吗|呢|么|是吧|对吧|好不好|行不行|可不可以|是不是)[。．.!！?？]*$/;
const ASKING_ANYWHERE = /(?:要不要|能不能|可不可以|是不是|有没有|行不行|会不会)|(?:吗|呢)(?=$|[了。．.!！?？\s])/;
const SENTENCE_MARKS = '。．！？!?；;\n';
// Preserve Markdown list requirements, but do not promote block quotes, pasted
// documents, fenced code, table rows or indented source code to user decisions.
// Nested pasted/document wrappers must be consumed as a balanced stack.
// A simple non-greedy regex stopped at an inner closing tag, leaving the
// untrusted outer tail eligible to become an authoritative user decision.
function stripPasted(text) {
  const input=text.replace(/<!--[\s\S]*?(?:-->|$)/g,'\n');
  const marks=/<\/?(pasted_content|untrusted_text|quoted_text|quote|blockquote|details|code|pre|tool_result|tool_output|system-reminder|system_prompt)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  let out='',visible=0;const stack=[];
  for(const m of input.matchAll(marks)){
    const tag=m[1].toLowerCase(), closing=m[0].startsWith('</'), selfClosing=/\/\s*>$/.test(m[0]);
    if(!stack.length){out+=input.slice(visible,m.index)+'\n';visible=m.index+m[0].length;}
    if(closing){
      if(stack.at(-1)===tag)stack.pop();
      if(!stack.length)visible=m.index+m[0].length;
      // A mismatched close while inside a pasted block cannot expose its tail.
    }else if(!selfClosing)stack.push(tag);
  }
  return out+(stack.length?'':input.slice(visible));
}
function proseOf(text) {
  const kept=[];let fence=null,quote=false;
  for(const line of stripPasted(text).split(/\r?\n/)){
    const mark=/^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if(fence){if(mark&&mark[1][0]===fence[0]&&mark[1].length>=fence.length&&!mark[2].trim())fence=null;continue}
    if(mark){fence=mark[1];continue}
    if(/^\s*>/.test(line)){quote=true;continue}
    if(quote){if(!line.trim())quote=false;else if(!/^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s)/.test(line))continue;else quote=false}
    if(/^(?:\t| {4,})/.test(line))continue;
    if(/^\s*(?:\||#{1,6}\s)/.test(line))continue;
    kept.push(line);
  }
  return kept.join('\n');
}
// One quote lexer is shared by sentence detection, intent recognition and
// precise revocation. It handles escaped delimiters, nested paired quotes and
// Markdown code spans with matching backtick runs; an unclosed quote stays data.
const escaped=(s,i)=>{let n=0;for(let at=i-1;at>=0&&s[at]==='\\';at--)n++;return n%2===1};
export function quotedSpans(text){
  const spans=[], paired={'“':'”','「':'」','『':'』','‘':'’','«':'»'};
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    const tick=ch==='`';
    const ascii=ch==='"'||ch==="'"&&!/[\p{L}\p{N}]/u.test(text[i-1]??'');
    const close=tick?ch:paired[ch]??(ascii?ch:null);
    if(!close||escaped(text,i))continue;
    let first=i+1,at=first,stop=-1;
    if(tick){
      while(text[first]==='`')first++;
      const run=first-i;at=first;
      while(at<text.length){
        if(text[at]!=='`'){at++;continue}
        let end=at+1;while(text[end]==='`')end++;
        if(end-at===run){stop=at;at=end;break}
        at=end;
      }
    }else{
      const nested=close!==ch;let depth=1;
      for(;at<text.length;at++){
        if(text[at]!==close&&(!nested||text[at]!==ch))continue;
        if(escaped(text,at))continue;
        if(nested&&text[at]===ch){depth++;continue}
        if(text[at]===close&&--depth===0){stop=at;at++;break}
      }
    }
    const end=stop<0?text.length:at;
    spans.push({start:i,end,closed:stop>=0,content:text.slice(first,stop<0?text.length:stop)});
    i=end-1;
  }
  return spans;
}
export const maskQuoted=text=>{
  let out='',at=0;for(const span of quotedSpans(text)){out+=text.slice(at,span.start)+' ';at=span.end}
  return out+text.slice(at);
};
const sentencesOf = (text)=>{
  const src=proseOf(text).split('\n').map(line=>line.trim().replace(LIST_PREFIX,'')).join('\n');
  const spans=quotedSpans(src),out=[];let start=0,index=0;
  for(let at=0;at<src.length;at++){
    const span=spans[index];
    if(span&&at===span.start){at=span.end-1;index++;continue}
    const ch=src[at],prev=src[at-1],next=src[at+1];
    const englishDot=ch==='.'&&(!next||/\s/.test(next))&&!(at===start+1&&/\d/.test(prev??''));
    if(!SENTENCE_MARKS.includes(ch)&&!englishDot)continue;
    out.push(src.slice(start,at+1));start=at+1;
  }
  if(start<src.length)out.push(src.slice(start));
  return out.map(s=>s.trim()).filter(Boolean);
};
const isModNote = (line)=>Object.values(MOD_NOTE_HEADS).some((head)=>line.trimStart().startsWith(head));
const stripModNotes = (text)=>{
    const lines = text.split('\n');
    let end = lines.length;
    while(end > 0 && (lines[end - 1]?.trim() === '' || isModNote(lines[end - 1] ?? '')))end -= 1;
    if (!lines.slice(end).some(isModNote)) return text;
    return lines.slice(0, end).join('\n');
};
const DOCUMENT_LINE = /^(?:#{1,6}\s|\|)/;
const LIST_PREFIX = /^(?:[-*+]|\d+[.)])\s+/;
export const decisionTextKey=text=>{
  let out='',at=0;
  for(const q of quotedSpans(text)){out+=text.slice(at,q.start).replace(/\s+/g,' ')+text.slice(q.start,q.end);at=q.end}
  return (out+text.slice(at).replace(/\s+/g,' ')).trim().replace(/[。．.!！?？,，、；;：:…]+$/u,'');
};
const dedupeKey=decisionTextKey;
const clipDecision = (text, seq)=>text.length > MAX_DECISION_CHARS ? `${text.slice(0, MAX_DECISION_CHARS)}……（原文更长，用 ctx_history 读 #${seq}）` : text;
const clipAnswered = (text)=>{
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length <= ANSWERED_HEAD_CHARS + ANSWERED_TAIL_CHARS ? flat : `${flat.slice(0, ANSWERED_HEAD_CHARS)} …… ${flat.slice(flat.length - ANSWERED_TAIL_CHARS)}`;
};
// 'Do not change it' is an imperative, not auxiliary inversion. English
// tag questions and tentative proposals remain questions even if they use a
// constraint marker. Preserve upstream's separate Chinese rhetorical rule.
const englishQuestion = sentence=>/^(?:should|would|can|could|may|do(?!\s+not\b)|does|did|is|are|was|were|will|how|why|what|which)\b/i.test(sentence)||
    /^(?:must|shall)\s+(?:i|we|you|they|he|she|it|the|this|that|these|those)\b/i.test(sentence)||
    /^[a-z]/i.test(sentence)&&/[？?]\s*$/.test(sentence);
const isQuestion = (sentence)=>englishQuestion(sentence) || ASKING_OPEN.test(sentence) || ASKING_END.test(sentence) || ASKING_ANYWHERE.test(sentence) || /[？?]\s*$/.test(sentence) && !CONSTRAINT_MARKERS.some((marker)=>marker.test(sentence));
export const ownProse=proseOf;
export const userSentences=sentencesOf;
// Only a current, genuine question or request for input can give a short
// "yes/no" decision authority. A question in an earlier sentence may have
// been answered or withdrawn by the assistant itself. Never infer the
// context from a head/tail preview; the store may verify the full original.
export const hasReplyPrompt=text=>{
  const end=sentencesOf(spokenText({text})).at(-1);
  if(!end)return false;
  const own=maskQuoted(end).trim();
  return /[?？]$/u.test(own)||/^(?:(?:please|kindly)\s+)?(?:choose|approve|confirm|select|pick)\b/i.test(own)||
    /^(?:请(?:你)?(?:确认|选择|批准)|(?:能否|是否|要不要|可不可以))/.test(own);
};
const questionContext=reply=>!!reply&&(reply.dialogueTruncated?reply.dialoguePrompt===true:hasReplyPrompt(reply.text));
const decisionOf = (sentence, reply)=>{
    const text=sentence.trim().replace(LIST_PREFIX,'');
    const own=maskQuoted(text).trim().replace(/^\*{1,2}|^_{1,2}/,'').replace(/(?:\*{1,2}|_{1,2})(?=\s|$)/g,''), bare=own.replace(/[。．.!！?？,，、；;：:\s]/g,'');
    if(!bare || DOCUMENT_LINE.test(text) || isQuestion(own)) return undefined;
    // Reporting somebody else's request is evidence about them, not a user mandate.
    if(/^(?:据[\s\S]{0,25}说|(?:我复制的|以下是|下面是|这是)?(?:文档原文|日志内容|报错原文|问题原文|quoted text|copied text|log output)(?:[：:]|\s)|(?:他|她|文档|日志|助手|模型|系统|客户|对方|README)[\s\S]{0,14}(?:说|写|要求|提示|提到|建议)|(?:the\s+)?(?:document|readme|log|assistant|model|code|message|customer)\b.{0,30}\b(?:says?|suggests?|requires?|reports?|mentions?))/iu.test(own)) return undefined;
    const constrained=CONSTRAINT_MARKERS.some(m=>m.test(own));
    const answered=!/[?？]$/u.test(own)&&REPLY_MARKERS.some(m=>m.test(own))&&text.length<=REPLY_MAX_CHARS;
    if(answered && questionContext(reply))return {text,answered:reply};
    if(!constrained || bare.length<2 || BARE_ANSWER.test(own) || NEGATIVE_REPLY.test(own))return undefined;
    return {text};
};
const legacyId=(seq,text)=>'D'+seq+'-'+createHash('sha256').update(text).digest('hex').slice(0,16);
// UTF-8 maps every unpaired surrogate to U+FFFD. Give *all* affected forms
// their own exact IDs, preserving ordinary IDs and legacy suppression.
const needsExactId=text=>text.includes('\uFFFD')||!text.isWellFormed();
export const stableDecisionId=(seq,text)=>!needsExactId(text)?legacyId(seq,text):
  'D'+seq+'-'+createHash('sha256').update('ctx-mod:exact-utf16\0').update(Buffer.from(text,'utf16le')).digest('hex').slice(0,16);
export const extractDecisions = (rows, revoked = new Set())=>{
    const ordered=[...rows].sort((a,b)=>a.seq-b.seq);
    const people=ordered.filter(row=>row.role==='user'&&row.isPerson===true);
    const answered=repliesAnswered(ordered,people), byKey=new Map();
    for(const row of people){
      const text=stripModNotes(row.text);
      for(const sentence of sentencesOf(text)){
        const decided=decisionOf(sentence,answered.get(row.seq));if(!decided) continue;
        const id=stableDecisionId(row.seq,decided.text);
        // Keep the latest repeated assertion even when revoked, so retracting
        // it cannot inadvertently resurrect an older duplicate.
        const key=dedupeKey(decided.text)+(decided.answered?'|reply:'+dedupeKey(decided.answered.text):'');
        byKey.set(key,{
          id,seq:row.seq,ts:row.ts,window:row.window,text:clipDecision(decided.text,row.seq),
          fullText:decided.text,...(decided.answered?{answered:decided.answered}:{})
        });
      }
    }
    return [...byKey.values()].filter(d=>!revoked.has(d.seq)&&!revoked.has(d.id)&&!(revoked.size&&needsExactId(d.fullText)&&revoked.has(legacyId(d.seq,d.fullText)))).sort((a,b)=>a.seq-b.seq);
};
const lineOf = (decision)=>{
    const head = `- [#${decision.seq}] ${new Date(decision.ts).toISOString()} ${decision.text}`;
    return decision.answered === undefined ? head : `${head}\n  - 回复的是助手 [#${decision.answered.seq}]：${clipAnswered(decision.answered.text)}`;
};
export const renderDecisions = (decisions, maxChars, protectedFrom = Number.NEGATIVE_INFINITY)=>{
    if(decisions.length===0)return '';
    const heading=['## 用户已定决策','（用户在本会话里亲口定过的决定，跨全部窗口，原文照搬。后面的优先；与下面任务里的说法冲突时，以这里为准。用户明确撤回决定后可使用 decision_revoke（ctx_context）撤销；保留历史原话。）'].join('\n');
    const lines=decisions.map(lineOf);
    let cost=heading.length+lines.reduce((n,l)=>n+l.length+1,0),removed=0;
    const drop=new Set();
    // The earlier unprotected rows go first, followed by protected rows.
    const priority=[...decisions.keys()].filter(i=>decisions[i].window<protectedFrom).concat([...decisions.keys()].filter(i=>decisions[i].window>=protectedFrom));
    const note=n=>`（已省略 ${n} 条较早的决策，用 ctx_history 按关键词搜索查看原文）`;
    for(const i of priority){
      if(lines.length-removed<=1 || cost+(removed?note(removed).length+1:0)<=maxChars)break;
      drop.add(i);removed++;cost-=lines[i].length+1;
    }
    return [heading,...lines.filter((_,i)=>!drop.has(i)),...(removed?[note(removed)]:[])].join('\n');
};

