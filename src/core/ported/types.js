// Adapted from ctx-mod 0.2.0 (46128c34). Copyright (c) 2026 yadaz; MIT, see LICENSE.
export const DEFAULTS = {
    homeTokens: 1500,
    handoffTokens: 15000,
    flowTokens: 4000,
    decisionChars: 3000,
    snippetTokens: 6000,
    staleWindows: 3,
    staleDays: 3,
    pageTokens: 4000,
    snippetLines: 30,
    recentActions: 5,
    recentRequests: 3,
    maxTextChars: 1500
};
export const estimateTokens = (text)=>{
    let ascii = 0;
    let other = 0;
    for (const char of text){
        if (char.charCodeAt(0) < 128) ascii += 1;
        else other += 1;
    }
    return Math.ceil(ascii / 4) + other;
};
export const toJsonl = (rows)=>rows.length === 0 ? '' : `${rows.map((row)=>JSON.stringify(row)).join('\n')}\n`;
export const parseJsonl = (text)=>{
    const rows = [];
    for (const line of text.split('\n')){
        if (line.trim() === '') continue;
        try {
            rows.push(JSON.parse(line));
        } catch  {}
    }
    return rows;
};
export const RELAY_ORIGIN_NAMES = Object.freeze([
    'agent-message', 'team-message',
    'coordinator',
    'projects-relay',
    'scheduled-trigger',
    'channel',
    'slack-ping'
]);
const RELAY_ORIGINS=new Set(RELAY_ORIGIN_NAMES);
const COORDINATOR_RELAY = /^(?:\s*<system-reminder>[\s\S]*?<\/system-reminder>)*\s*<relay\b[^>]*\bfrom="coordinator"/;
export const isRelay = (row)=>{
    if (row.role !== 'user' || row.isPerson === true) return false;
    if (row.origin !== undefined && RELAY_ORIGINS.has(row.origin)) return true;
    return row.door === undefined && (row.origin === undefined || row.origin === 'unclassified') && COORDINATOR_RELAY.test(row.text);
};
export const OWN_TOOL_PREFIX = 'mcp__ctx-mod__';
export const MOD_NOTE_HEADS = {
    images: '（用户原消息附了图片',
    lost: '（附件提示：'
};

