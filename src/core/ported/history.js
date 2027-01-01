// Adapted from ctx-mod 0.2.0 (46128c34). Copyright (c) 2026 yadaz; MIT, see LICENSE.
import { OWN_TOOL_PREFIX } from './types.js';
// Remove only a leading, balanced host reminder. A nested close cannot
// expose the outer tail; a missing close cannot turn it into human speech.
export const stripInjected = (text)=>{
    const open=/^\s*<system-reminder\b/i;
    if(!open.test(text))return text;
    const tags=/<(\/?)system-reminder\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
    let rest=text;
    while(open.test(rest)){
        tags.lastIndex=0;let depth=0,end=-1;
        for(const m of rest.matchAll(tags)){
            if(m[1])depth--;else if(!/\/\s*>$/.test(m[0]))depth++;
            if(depth===0){end=m.index+m[0].length;break}
        }
        if(end<0)return '';
        rest=rest.slice(end);
    }
    return rest.replace(/^(?:[ \t]*\r?\n)+/,'');
};
export const isOwnRow = (row)=>typeof row.tool === 'string' && (row.tool.startsWith(OWN_TOOL_PREFIX) || [
        'ctx_history',
        'ctx_image',
        'ctx_ledger_read',
        'ctx_ledger_append',
        'ctx_context',
        'ctx_decision_revoke'
    ].includes(row.tool));
const oneLine = (text)=>text.replace(/[\r\n]/g, " ");
const HEAD_CHARS = 80;
const SWITCH_HEAD_CHARS = 800;
export const recentActions = (rows, window, count, longFrom, assumeOrdered=false)=>{
    if(count<=0)return [];
    let picked;
    if(assumeOrdered){
      picked=[];
      for(let i=rows.length-1;i>=0&&picked.length<count;i--){
        const row=rows[i];
        if(row.window===window&&row.role==='tool'&&!isOwnRow(row))picked.push(row);
      }
      picked.reverse();
    }else picked=[...rows].filter(row=>row.window===window&&row.role==='tool'&&!isOwnRow(row)).sort((a,b)=>a.seq-b.seq).slice(-count);
    return picked.map(row=>{
      const action={seq:row.seq,tool:row.tool??'',isError:row.isError===true,
        head:oneLine(row.text.slice(0,longFrom!==undefined&&row.seq>longFrom?SWITCH_HEAD_CHARS:HEAD_CHARS))};
      if(row.path!==undefined)action.path=row.path;
      if(row.input!==undefined)action.input=row.input;
      return action;
    });
};
export const personRequests = (rows, count)=>{
    if (count <= 0) return [];
    return [
        ...rows
    ].filter((row)=>row.isPerson === true).sort((a, b)=>a.seq - b.seq).slice(-count);
};
/** Only real spoken text can receive a user response; tool call placeholders
 * are transport indices, never a proposal or permission request. */
export function spokenText(row){
  return (row.dialogueText??row.text).split('\n').filter(line=>!/^\s*\[tool-call [^\]]+\]\s*$/.test(line)).join('\n').trim();
}
export function latestSpoken(rows){
  for(let i=rows.length-1;i>=0;i--){const r=rows[i];if(r.role!=='assistant'||r.door)continue;
    const text=spokenText(r);if(text)return {...r,text};
  }
  return null;
}
// A user's response can only answer the genuine last reply since the previous
// human message. Stop at the last requested human row: a 100k-event tool turn
// after that row cannot retroactively change its earlier approval context.
// Defer actual text parsing to the relevant request, scanning candidate
// assistants backwards once, rather than reformatting every old assistant.
export const repliesAnswered = (rows, requests)=>{
  const targets=new Set(requests.map(r=>r.seq)), answered=new Map();
  if(!targets.size)return answered;
  const last=requests.reduce((n,r)=>Math.max(n,r.seq),-Infinity);
  let chunk=[];
  for(const row of rows){
    if(row.seq>last)break;
    if(row.isPerson){
      if(targets.has(row.seq)){const reply=latestSpoken(chunk);if(reply)answered.set(row.seq,reply)}
      chunk=[];
    }else if(row.role==='assistant'&&!row.door)chunk.push(row);
    if(row.seq===last)break;
  }
  return answered;
};
