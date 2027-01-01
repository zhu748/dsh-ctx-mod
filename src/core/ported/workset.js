// Adapted from ctx-mod 0.2.0 (46128c34). Copyright (c) 2026 yadaz; MIT, see LICENSE.
import { estimateTokens } from './types.js';
export const pathKey = (p)=>(/^(?:[A-Za-z]:[\\/]|\\\\)/.test(p) ? p.replace(/\\/g,'/').toLowerCase() : p).replace(/\/+$/, '');
const field = (input, name)=>typeof input === 'object' && input !== null ? input[name] : undefined;
const asPath = (value)=>typeof value === 'string' && value.trim() !== '' ? value : undefined;
const asLine = (value)=>typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const hintOf = (value)=>{
    if (typeof value !== 'string') return undefined;
    for (const row of value.split('\n')){
        const line = row.trim();
        if (line !== '') return line.slice(0, 200);
    }
    return undefined;
};
const QUOTES = [
    "'",
    '"',
    '`'
];
const isIdentifierChar = (ch)=>ch !== '' && /[A-Za-z0-9_$]/.test(ch);
function afterString(text, at) {
    const quote = text.charAt(at);
    let i = at + 1;
    while(i < text.length){
        const ch = text.charAt(i);
        if (ch === '\\') {
            i += 2;
            continue;
        }
        if (ch === quote) return i + 1;
        if (quote === '`' && ch === '$' && text.charAt(i + 1) === '{') {
            i = afterBraces(text, i + 1);
            continue;
        }
        if (quote !== '`' && ch === '\n') return i;
        i += 1;
    }
    return text.length;
}
function afterBraces(text, at) {
    let depth = 0;
    let i = at;
    while(i < text.length){
        const ch = text.charAt(i);
        if (QUOTES.includes(ch)) {
            i = afterString(text, i);
            continue;
        }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) return i + 1;
        }
        i += 1;
    }
    return text.length;
}
const literalAt = (text, at)=>{
    const quote = text.charAt(at);
    if (!QUOTES.includes(quote)) return undefined;
    let value = '';
    let i = at + 1;
    while(i < text.length){
        const ch = text.charAt(i);
        if (ch === '\\') {
            value += text.charAt(i + 1);
            i += 2;
            continue;
        }
        if (ch === quote) return value.trim() === '' ? undefined : value;
        if (quote === '`' && ch === '$' && text.charAt(i + 1) === '{') return undefined;
        if (quote !== '`' && ch === '\n') return undefined;
        value += ch;
        i += 1;
    }
    return undefined;
};
const closingParen = (code, open)=>{
    let depth = 0;
    let i = open;
    while(i < code.length){
        const ch = code.charAt(i);
        if (QUOTES.includes(ch)) {
            i = afterString(code, i);
            continue;
        }
        if (ch === '(') depth += 1;
        else if (ch === ')') {
            depth -= 1;
            if (depth === 0) return i;
        }
        i += 1;
    }
    return code.length;
};
const bindingsOf = (code)=>{
    const out = new Map();
    const decl = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g;
    let found;
    while((found = decl.exec(code)) !== null){
        const name = found[1];
        if (name === undefined) continue;
        const value = expressionAt(code, decl.lastIndex, out);
        if (value === undefined || out.has(name) && out.get(name) !== value) {
            if (value !== undefined) out.set(name, '\u0000');
            continue;
        }
        out.set(name, value);
    }
    for (const [name, value] of out)if (value === '\u0000') out.delete(name);
    return out;
};
const templateAt = (text, at, names)=>{
    if (text.charAt(at) !== '`') return undefined;
    let value = '';
    let i = at + 1;
    while(i < text.length){
        const ch = text.charAt(i);
        if (ch === '\\') {
            value += text.charAt(i + 1);
            i += 2;
            continue;
        }
        if (ch === '`') return value.trim() === '' ? undefined : value;
        if (ch === '$' && text.charAt(i + 1) === '{') {
            const end = text.indexOf('}', i + 2);
            if (end === -1) return undefined;
            const bound = names.get(text.slice(i + 2, end).trim());
            if (bound === undefined) return undefined;
            value += bound;
            i = end + 1;
            continue;
        }
        value += ch;
        i += 1;
    }
    return undefined;
};
const expressionAt = (text, at, names)=>{
    let value = '';
    let i = at;
    for(;;){
        while(i < text.length && /\s/.test(text.charAt(i)))i += 1;
        const ch = text.charAt(i);
        if (ch === '`') {
            const part = templateAt(text, i, names);
            if (part === undefined) return undefined;
            value += part;
            i = afterString(text, i);
        } else if (QUOTES.includes(ch)) {
            const part = literalAt(text, i);
            if (part === undefined) return undefined;
            value += part;
            i = afterString(text, i);
        } else {
            const name = /^[A-Za-z_$][\w$]*/.exec(text.slice(i))?.[0];
            if (name === undefined) return undefined;
            const bound = names.get(name);
            if (bound === undefined) return undefined;
            value += bound;
            i += name.length;
            if (/^[.([]/.test(text.charAt(i))) return undefined;
        }
        while(i < text.length && /[ \t]/.test(text.charAt(i)))i += 1;
        if (text.charAt(i) !== '+') return value.trim() === '' ? undefined : value;
        i += 1;
    }
};
const pathInArgs = (args, names = new Map())=>{
    let i = 0;
    while(i < args.length){
        const ch = args.charAt(i);
        if (QUOTES.includes(ch)) {
            i = afterString(args, i);
            continue;
        }
        if (args.startsWith('path', i) && !isIdentifierChar(args.charAt(i - 1))) {
            let j = i + 4;
            while(j < args.length && /\s/.test(args.charAt(j)))j += 1;
            if (args.charAt(j) === ':') {
                j += 1;
                const path = expressionAt(args, j, names);
                if (path !== undefined) return path;
            } else if (args.charAt(j) === ',' || args.charAt(j) === '}') {
                const path = names.get('path');
                if (path !== undefined) return path;
            }
        }
        i += 1;
    }
    return undefined;
};
const isAbsolutePath = (path)=>/^(?:[A-Za-z]:[\\/]|[\\/])/.test(path);
const withRoot = (path, root)=>{
    if (isAbsolutePath(path)) return path;
    const dir = asPath(root);
    if (dir === undefined) return path;
    return `${dir.replace(/[\\/]+$/, '')}/${path}`;
};
const isRunCode = (tool)=>/^mcp__[A-Za-z0-9_-]+__run_code$/.test(tool);
const codeActivities = (input, base)=>{
    const code = field(input, 'code');
    if (typeof code !== 'string') return [];
    const root = field(input, 'root');
    const names = bindingsOf(code);
    const call = /tools\.(write|edit|replace)\s*\(/y;
    const out = [];
    let i = 0;
    while(i < code.length){
        const ch = code.charAt(i);
        if (QUOTES.includes(ch)) {
            i = afterString(code, i);
            continue;
        }
        if (ch === '/' && code.charAt(i + 1) === '/') {
            const eol = code.indexOf('\n', i);
            i = eol === -1 ? code.length : eol + 1;
            continue;
        }
        if (ch === '/' && code.charAt(i + 1) === '*') {
            const end = code.indexOf('*/', i + 2);
            i = end === -1 ? code.length : end + 2;
            continue;
        }
        call.lastIndex = i;
        const found = isIdentifierChar(code.charAt(i - 1)) ? null : call.exec(code);
        if (found === null) {
            i += 1;
            continue;
        }
        const open = i + (found[0] ?? '').length - 1;
        const path = pathInArgs(code.slice(open + 1, closingParen(code, open)), names);
        if (path !== undefined) {
            out.push(base(withRoot(path, root), found[1] === 'write' ? 'write' : 'edit'));
        }
        i = open + 1;
    }
    return out;
};
const WRITES_HEADING = '本程序已生效的写操作：';
const MULTI_HEADING = '注意：以下写操作一次改了多处，确认每处都是有意改的：';
export const writesInResult = (text)=>{
    if (text === undefined) return [];
    const out = [];
    for (const heading of [
        WRITES_HEADING,
        MULTI_HEADING
    ]){
        let at = text.indexOf(heading);
        while(at !== -1){
            const lines = text.slice(at + heading.length).split('\n').slice(1);
            for (const line of lines){
                const found = /^- (?:write|edit|replace|copy|move|remove|batch|append)\S* (.+?)(?: ×\d+)?(?:（共 \d+ 处.*）)?\s*$/.exec(line);
                if (found === null) break;
                const path = found[1]?.trim();
                if (path !== undefined && path !== '' && !path.startsWith('…')) out.push(path);
            }
            at = text.indexOf(heading, at + heading.length);
        }
    }
    return [
        ...new Set(out)
    ];
};
const singleActivity = (tool, input, meta, base)=>{
    if (tool === 'Read') {
        const path = asPath(field(input, 'file_path'));
        if (path === undefined) return null;
        const activity = base(path, 'read');
        const offset = asLine(field(input, 'offset'));
        const limit = asLine(field(input, 'limit'));
        if (offset !== undefined) {
            activity.startLine = offset;
            if (limit !== undefined) activity.endLine = offset + limit - 1;
        }
        return activity;
    }
    if (tool === 'Edit') {
        const path = asPath(field(input, 'file_path'));
        if (path === undefined) return null;
        const activity = base(path, 'edit');
        const hint = hintOf(field(input, 'new_string'));
        if (hint !== undefined) activity.hint = hint;
        return activity;
    }
    if (tool === 'Write') {
        const path = asPath(field(input, 'file_path'));
        return path === undefined ? null : base(path, 'write');
    }
    if (tool === 'NotebookEdit') {
        const path = asPath(field(input, 'notebook_path'));
        return path === undefined ? null : base(path, 'edit');
    }
    if (tool === 'Grep' || tool === 'Glob') {
        const path = asPath(field(input, 'path'));
        return path === undefined ? null : base(path, 'search');
    }
    return null;
};
export const activitiesOf = (tool, input, meta, result)=>{
    const base = (path, op)=>({
            path,
            op,
            seq: meta.seq,
            window: meta.window,
            isError: meta.isError
        });
    if (isRunCode(tool)) {
        const root = field(input, 'root');
        const reported = writesInResult(result).map((path)=>withRoot(path, root));
        const said = reported.map((path)=>({
                ...base(path, 'edit'),
                isError: false
            }));
        const parsed = meta.isError ? [] : codeActivities(input, base);
        const seen = new Set(said.map((activity)=>pathKey(activity.path)));
        return [
            ...said,
            ...parsed.filter((activity)=>!seen.has(pathKey(activity.path)))
        ];
    }
    const one = singleActivity(tool, input, meta, base);
    return one === null ? [] : [
        one
    ];
};
export const activityOf = (tool, input, meta)=>activitiesOf(tool, input, meta)[0] ?? null;
export const filesOf = (activities, window, fileKey=pathKey)=>{
    const rows = new Map();
    for (const activity of activities){
        if (activity.isError || activity.op === 'search') continue;
        if (window !== undefined && activity.window !== window) continue;
        const key = fileKey(activity.path);
        let row = rows.get(key);
        if (row === undefined) {
            row = {
                path: activity.path,
                lastOp: activity.op,
                lastSeq: activity.seq,
                reads: 0,
                edits: 0,
                isEditedSinceRead: false
            };
            rows.set(key, row);
        }
        if (activity.seq >= row.lastSeq) {
            row.lastSeq = activity.seq;
            row.lastOp = activity.op;
            row.path = activity.path;
        }
        if (activity.op === 'read') {
            row.reads += 1;
            if (row.lastReadSeq === undefined || activity.seq > row.lastReadSeq) {
                row.lastReadSeq = activity.seq;
            }
        } else {
            row.edits += 1;
            if (row.lastEditSeq === undefined || activity.seq > row.lastEditSeq) {
                row.lastEditSeq = activity.seq;
            }
        }
    }
    const out = [
        ...rows.values()
    ];
    for (const row of out){
        row.isEditedSinceRead = row.lastEditSeq !== undefined && (row.lastReadSeq === undefined || row.lastEditSeq > row.lastReadSeq);
    }
    return out.sort((a, b)=>b.lastSeq - a.lastSeq);
};
const lineAt = (text, at)=>{
    let line = 1;
    for(let i = 0; i < at; i += 1){
        if (text.charCodeAt(i) === 10) line += 1;
    }
    return line;
};
export const locate = (fileText, match)=>{
    if (match === '') return {
        kind: 'no-match'
    };
    const text = fileText.replace(/\r\n/g, '\n');
    const needle = match.replace(/\r\n/g, '\n');
    let count = 0;
    let at = text.indexOf(needle);
    if (at === -1) return {
        kind: 'no-match'
    };
    const first = at;
    while(at !== -1){
        count += 1;
        at = text.indexOf(needle, at + 1);
    }
    return count === 1 ? {
        kind: 'ok',
        line: lineAt(text, first)
    } : {
        kind: 'ambiguous',
        count
    };
};
export const cut = (fileText, line, around)=>{
    const lines = fileText.replace(/\r\n/g, '\n').split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    const total = lines.length;
    if (total === 0) return {
        startLine: 1,
        endLine: 0,
        text: ''
    };
    const span = Number.isFinite(around) ? Math.max(0, Math.trunc(around)) : 0;
    const at = Number.isFinite(line) ? Math.min(Math.max(1, Math.trunc(line)), total) : 1;
    const startLine = Math.max(1, at - span);
    const endLine = Math.min(total, at + span);
    const rows = [];
    for(let n = startLine; n <= endLine; n += 1){
        rows.push(`${n}\t${lines[n - 1] ?? ''}`);
    }
    return {
        startLine,
        endLine,
        text: rows.join('\n')
    };
};
const goodAnchors = (anchors)=>{
    if (!Array.isArray(anchors)) return [];
    const out = [];
    for (const entry of anchors){
        if (typeof entry !== 'object' || entry === null) continue;
        const record = entry;
        const path = asPath(record['path']);
        const match = record['match'];
        if (path === undefined || typeof match !== 'string' || match === '') continue;
        const note = record['note'];
        out.push({
            path,
            match,
            note: typeof note === 'string' ? note : ''
        });
    }
    return out;
};
const goodTask = (task)=>{
    if (typeof task !== 'object' || task === null) return {
        taskId: '',
        anchors: []
    };
    const record = task;
    return {
        taskId: typeof record.taskId === 'string' ? record.taskId : '',
        anchors: goodAnchors(record.anchors)
    };
};
const goodActivities = (activities)=>Array.isArray(activities) ? activities : [];
export const hintEdits = (activities, window, fileKey=pathKey)=>{
    const sorted = activities.filter((activity)=>!activity.isError && activity.op === 'edit' && (window === undefined || activity.window === window)).sort((a, b)=>b.seq - a.seq);
    const picked = [];
    const seen = new Set();
    for (const activity of sorted){
        const hint = activity.hint;
        if (hint === undefined || hint === '') continue;
        const key = fileKey(activity.path);
        if (seen.has(key)) continue;
        seen.add(key);
        picked.push({
            path: activity.path,
            hint,
            seq: activity.seq
        });
        if (picked.length === 3) break;
    }
    return picked;
};
const lastReadSeq = (activities, path)=>{
    const key = pathKey(path);
    let last;
    for (const activity of activities){
        if (activity.isError || activity.op !== 'read') continue;
        if (pathKey(activity.path) !== key) continue;
        if (last === undefined || activity.seq > last) last = activity.seq;
    }
    return last;
};
export const pathsToRead = (tasks, activities, window)=>{
    const out = [];
    const seen = new Set();
    const list = Array.isArray(tasks) ? tasks : [];
    const acts = goodActivities(activities);
    let wantsFallback = false;
    const add = (path)=>{
        const key = pathKey(path);
        if (seen.has(key)) return;
        seen.add(key);
        out.push(path);
    };
    for (const raw of list){
        const task = goodTask(raw);
        if (task.anchors.length === 0) wantsFallback = true;
        for (const anchor of task.anchors)add(anchor.path);
    }
    if (wantsFallback) {
        for (const edit of hintEdits(acts, window))add(edit.path);
    }
    return out;
};
export const snippetsOf = (input, config)=>{
    const out = [];
    const seen = new Set();
    const list = Array.isArray(input.tasks) ? input.tasks : [];
    const acts = goodActivities(input.activities);
    let budget = 0;
    let count = 0;
    const needsRead = (path, taskId, note, reason)=>{
        const key = `${taskId}\u0000${pathKey(path)}\u0000${reason}`;
        if (seen.has(key)) return;
        seen.add(key);
        const seq = lastReadSeq(acts, path);
        out.push(seq === undefined ? {
            path,
            taskId,
            note,
            needsRead: reason
        } : {
            path,
            taskId,
            note,
            needsRead: reason,
            lastSeq: seq
        });
    };
    const snippet = (path, taskId, note, startLine, text)=>{
        const key = `${taskId}\u0000${pathKey(path)}\u0000#${startLine}`;
        if (seen.has(key)) return;
        seen.add(key);
        const tokens = estimateTokens(text);
        if (count > 0 && budget + tokens > config.snippetTokens) {
            needsRead(path, taskId, note, '超出片段预算');
            return;
        }
        budget += tokens;
        count += 1;
        out.push({
            path,
            taskId,
            note,
            startLine,
            text
        });
    };
    const fromFile = (path, taskId, note, match)=>{
        const content = input.files.get(pathKey(path));
        if (content === undefined || typeof content !== 'string') {
            const isTooLarge = typeof content === 'object' && content !== null && 'tooLarge' in content;
            needsRead(path, taskId, note, isTooLarge ? '文件太大，没有取片段' : '文件不存在或没有读到');
            return;
        }
        const at = locate(content, match);
        if (at.kind === 'no-match') {
            needsRead(path, taskId, note, '在文件里找不到锚点原文');
            return;
        }
        if (at.kind === 'ambiguous') {
            needsRead(path, taskId, note, `锚点原文出现了 ${at.count} 次，无法唯一定位`);
            return;
        }
        const part = cut(content, at.line, config.snippetLines);
        snippet(path, taskId, note, part.startLine, part.text);
    };
    let didFallback = false;
    for (const raw of list){
        const task = goodTask(raw);
        if (task.anchors.length === 0) {
            if (didFallback) continue;
            didFallback = true;
            for (const edit of hintEdits(acts, input.window)){
                const content = input.files.get(pathKey(edit.path));
                if (typeof content !== 'string') continue;
                const at = locate(content, edit.hint);
                if (at.kind !== 'ok') continue;
                const part = cut(content, at.line, config.snippetLines);
                snippet(edit.path, task.taskId, '最近改动的位置', part.startLine, part.text);
            }
            continue;
        }
        for (const anchor of task.anchors){
            fromFile(anchor.path, task.taskId, anchor.note, anchor.match);
        }
    }
    return out;
};
export const relativePath = (path, base)=>{
    if (base === undefined) return path;
    const root = base.replace(/[\\/]+$/, '');
    if (root === '') return path;
    const isWindows = /^[A-Za-z]:/.test(root) || root.includes('\\');
    const fold = (text)=>{
        const slashed = text.replace(/\\/g, '/');
        return isWindows ? slashed.toLowerCase() : slashed;
    };
    const prefix = `${fold(root)}/`;
    const full = fold(path);
    if (!full.startsWith(prefix) || full.length === prefix.length) return path;
    return path.slice(prefix.length);
};
export const MAX_LISTED_FILES = 30;
export const renderWorkset = (files, snippets, inherited = new Map(), base)=>{
    const lines = [
        '【文件工作集】'
    ];
    const shown = (path)=>relativePath(path, base);
    const isShortened = base !== undefined && (files.slice(0, MAX_LISTED_FILES).some((file)=>shown(file.path) !== file.path) || snippets.some((snippet)=>shown(snippet.path) !== snippet.path));
    if (isShortened) lines.push(`路径相对工作目录 ${base}`);
    if (files.length === 0) {
        lines.push('本窗口没有读写过文件');
    } else {
        for (const file of files.slice(0, MAX_LISTED_FILES)){
            const edited = file.isEditedSinceRead ? ' · 改后未重读' : '';
            lines.push(`${shown(file.path)} · 读 ${file.reads} 次/改 ${file.edits} 次 · 最后活动 #${file.lastSeq}${edited}`);
        }
        if (files.length > MAX_LISTED_FILES) lines.push(`另有 ${files.length - MAX_LISTED_FILES} 个`);
    }
    if (snippets.length > 0) {
        lines.push('', '【待改位置】');
        const marked = new Set();
        for (const snippet of snippets){
            const from = inherited.get(snippet.taskId);
            const mark = from === undefined || marked.has(snippet.taskId) ? '' : `（沿用 #L${from} 的记录，可能已过时）`;
            marked.add(snippet.taskId);
            if (snippet.needsRead !== undefined) {
                const seen = snippet.lastSeq === undefined ? '' : `（上次读取见 #${snippet.lastSeq}）`;
                lines.push(`- 任务 ${snippet.taskId}${mark} · ${shown(snippet.path)} · ${snippet.note} · 需重读：${snippet.needsRead}${seen}`);
                continue;
            }
            lines.push(`- 任务 ${snippet.taskId}${mark} · ${shown(snippet.path)}:${snippet.startLine} · ${snippet.note}`);
            lines.push('```');
            lines.push(snippet.text);
            lines.push('```');
        }
    }
    return lines.join('\n');
};

