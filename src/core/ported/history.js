// Adapted from ctx-mod 0.2.0 (46128c34). Copyright (c) 2026 yadaz; MIT, see LICENSE.
import { OWN_TOOL_PREFIX } from './types.js';
const REMINDER_OPEN = '<system-reminder>';
const REMINDER_CLOSE = '</system-reminder>';
export const stripInjected = (text)=>{
    let rest = text;
    for(;;){
        const head = rest.trimStart();
        if (!head.startsWith(REMINDER_OPEN)) break;
        const end = head.indexOf(REMINDER_CLOSE);
        if (end < 0) return text;
        rest = head.slice(end + REMINDER_CLOSE.length);
    }
    return rest.trim();
};
export const isOwnRow = (row)=>typeof row.tool === 'string' && (row.tool.startsWith(OWN_TOOL_PREFIX) || [
        'ctx_history',
        'ctx_ledger_read',
        'ctx_ledger_append',
        'ctx_context',
        'ctx_decision_revoke'
    ].includes(row.tool));
const oneLine = (text)=>text.replace(/[\r\n]/g, " ");
const HEAD_CHARS = 80;
const SWITCH_HEAD_CHARS = 800;
export const recentActions = (rows, window, count, longFrom)=>{
    if (count <= 0) return [];
    const picked = [
        ...rows
    ].filter((row)=>row.window === window && row.role === 'tool' && !isOwnRow(row)).sort((a, b)=>a.seq - b.seq).slice(-count);
    return picked.map((row)=>{
        const action = {
            seq: row.seq,
            tool: row.tool ?? '',
            isError: row.isError === true,
            head: oneLine(row.text.slice(0, longFrom !== undefined && row.seq > longFrom ? SWITCH_HEAD_CHARS : HEAD_CHARS))
        };
        if (row.path !== undefined) action.path = row.path;
        if (row.input !== undefined) action.input = row.input;
        return action;
    });
};
export const personRequests = (rows, count)=>{
    if (count <= 0) return [];
    return [
        ...rows
    ].filter((row)=>row.isPerson === true).sort((a, b)=>a.seq - b.seq).slice(-count);
};
// Single pass (the upstream nested scan becomes quadratic for a long session).
export const repliesAnswered = (rows, requests)=>{
  const targets=new Set(requests.map(r=>r.seq)), answered=new Map();
  let reply;
  for (const row of rows) {
    if(targets.has(row.seq) && reply) answered.set(row.seq,reply);
    if(row.isPerson) reply=undefined;
    else if(row.role==='assistant' && !row.door) {
      // Tool placeholders are log indices, not a spoken question the user approved.
      const spoken=(row.dialogueText??row.text).split('\n').filter(line=>!/^\s*\[tool-call [^\]]+\]\s*$/.test(line)).join('\n').trim();
      if(spoken)reply={...row,text:spoken};
    }
  }
  return answered;
};
