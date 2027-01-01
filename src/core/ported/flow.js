// Adapted from ctx-mod 0.2.0 (46128c34). Copyright (c) 2026 yadaz; MIT, see LICENSE.
import { estimateTokens, isRelay } from './types.js';
import { isOwnRow, spokenText } from './history.js';
const REPLY_TOKENS = 700;
const SAID_TOKENS = 500;
const MIN_TOKENS = 200;
const CODE_LINES = 15;
const CALL_CHARS = 48;
const NOISE = /^mcp__(ccd_turn|effort-auto)__|__mark_chapter$/;
const HEADING = [
    '## 最近的对话',
    '（切换前的记录，用来接上下文：话照录，超长处省略；「·」行是工具调用索引，只列最近的一部分。原文用 ctx_history 按 #编号 读，做过的事不要重做。）'
].join('\n');
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const foldCode = (text, seq)=>{
    const lines = text.split('\n');
    const out = [];
    for(let at = 0; at < lines.length; at += 1){
        const open = FENCE.exec(lines[at] ?? '')?.[1];
        if (open === undefined) {
            out.push(lines[at] ?? '');
            continue;
        }
        let end = at + 1;
        for(; end < lines.length; end += 1){
            const close = (lines[end] ?? '').trim();
            if (close.startsWith(open) && close === (open[0] ?? '').repeat(close.length)) break;
        }
        if (end === lines.length) {
            out.push(...lines.slice(at), open);
            break;
        }
        const body = end - at - 1;
        if (body > CODE_LINES) out.push(`[代码 ${body} 行已省略，见 #${seq}]`);
        else out.push(...lines.slice(at, end + 1));
        at = end;
    }
    return out.join('\n');
};
const take = (chars, tokens, fromEnd)=>{
    let used = 0;
    let count = 0;
    for(; count < chars.length; count += 1){
        const char = chars[fromEnd ? chars.length - 1 - count : count] ?? '';
        used += char.charCodeAt(0) < 128 ? 0.25 : 1;
        if (used > tokens) break;
    }
    return (fromEnd ? chars.slice(chars.length - count) : chars.slice(0, count)).join('');
};
const isFenceOpen = (text)=>text.split('\n').filter((line)=>FENCE.test(line)).length % 2 === 1;
const cap = (text, tokens, seq)=>{
    if (estimateTokens(text) <= tokens) return text;
    const chars = Array.from(text);
    const head = take(chars, Math.floor(tokens * 0.6), false);
    const tail = take(chars, Math.floor(tokens * 0.4), true);
    return [
        isFenceOpen(head) ? `${head}\n\`\`\`` : head,
        `……（中间省略，用 ctx_history 读 #${seq}）……`,
        isFenceOpen(tail) ? `\`\`\`\n${tail}` : tail
    ].join('\n');
};
const said = (who, seq, body)=>`${who} #${seq}：${body.replace(/\n/g, '\n  ')}`;
const itemOf = (row, input)=>{
    if (row.door === 'compaction' || isOwnRow(row)) return null;
    const item = (isCall, text)=>({
            isCall,
            seq: row.seq,
            window: row.window,
            text,
            cost: estimateTokens(text) + 1
        });
    if (row.role === 'tool') {
        if (row.door !== undefined || NOISE.test(row.tool ?? '') || input.listedCalls.has(row.seq)) return null;
        const summary = row.input || row.path || /^description: (.+)$/m.exec(row.args ?? '')?.[1] || '';
        const about = summary.replace(/\s+/g, ' ').trim();
        const short = about.length > CALL_CHARS ? `${Array.from(about).slice(0, CALL_CHARS).join('')}…` : about;
        const name = (row.tool ?? '').replace(/^mcp__.+?__/, '');
        return item(true, `· #${row.seq} ${name}${short === '' ? '' : ` ${short}`}${row.isError === true ? '（失败）' : ''}`);
    }
    const isReply = row.role === 'assistant' && row.door === undefined;
    const who = isReply ? '助手' : row.isPerson === true ? '用户' : isRelay(row) ? '转交' : null;
    const text = isReply ? spokenText(row) : row.text.trim();
    if (who === null || text === '') return null;
    const elsewhere = input.shownElsewhere.get(row.seq);
    if (elsewhere !== undefined) return item(false, said(who, row.seq, `（原文见${elsewhere}）`));
    const body = isReply ? cap(foldCode(text, row.seq), REPLY_TOKENS, row.seq) : cap(text, SAID_TOKENS, row.seq);
    return item(false, said(who, row.seq, body));
};
const render = (items)=>{
    const lines = [
        HEADING
    ];
    const isSpanning = new Set(items.map((item)=>item.window)).size > 1;
    let window;
    for (const item of items){
        if (isSpanning && item.window !== window) lines.push(`—— 第 ${item.window} 个窗口 ——`);
        window = item.window;
        lines.push(item.text);
    }
    return lines.join('\n');
};
export const renderFlow = (input)=>{
    if (input.budget < MIN_TOKENS) return '';
    const items = [];
    const callRoom = Math.floor(input.budget / 3);
    let wordRoom = input.budget - estimateTokens(HEADING);
    let callsUsed = 0;
    let isCallsFull = false;
    let words = 0;
    for(let at = input.rows.length - 1; at >= 0; at -= 1){
        const row = input.rows[at];
        const item = row === undefined ? null : itemOf(row, input);
        if (item === null) continue;
        if (item.isCall) {
            isCallsFull ||= callsUsed + item.cost > callRoom;
            if (isCallsFull) continue;
            callsUsed += item.cost;
            wordRoom -= item.cost;
        } else {
            if (item.cost > wordRoom) break;
            wordRoom -= item.cost;
            words += 1;
        }
        items.unshift(item);
    }
    if (words === 0) return '';
    while(items.length > 0 && estimateTokens(render(items)) > input.budget)items.shift();
    return items.some((item)=>!item.isCall) ? render(items) : '';
};

