// Adapted from ctx-mod 0.2.0 (46128c34). Copyright (c) 2026 yadaz; MIT, see LICENSE.
import { estimateTokens, isRelay, toJsonl } from './types.js';
const TASK_ID = /^[\w.-]{1,64}$/;
const MAX_TITLE_CHARS = 200;
const MAX_ANCHORS = 8;
const MAX_MATCH_CHARS = 300;
const MAX_REQUEST_CHARS = 2_000;
const MAX_SUPERSEDED_SHOWN = 5;
const MAX_WINDOW_NOTES = 3;
const WINDOW_NOTES_CHARS = 3_000;
const OLDER_NOTE_CHARS = 60;
const MAX_FULL_ACTIVE = 5;
const SHORT_FIELD_CHARS = 200;
const STALE_LINE_CHARS = 60;
const STATUSES = [
    'in_progress',
    'done',
    'superseded',
    'blocked'
];
const STATUS_LABEL = {
    in_progress: '进行中',
    done: '已完成',
    superseded: '已被取代',
    blocked: '受阻'
};
export const SNAPSHOT_PREFIX = '保活快照：';
export const MAX_FAMILY_SHOWN = 3;
const flatText = (text)=>(text.startsWith(SNAPSHOT_PREFIX) ? text.slice(SNAPSHOT_PREFIX.length) : text).replace(/\s+/g, ' ').trim();
export const recordKey = (entry)=>JSON.stringify([
        entry.status ?? null,
        flatText(typeof entry.text === 'string' ? entry.text : ''),
        typeof entry.next_step === 'string' ? flatText(entry.next_step) : null
    ]);
const FAMILY_SUFFIX = /(?:-v?\d+(?:\.\d+)*)+$/i;
export const familyKey = (taskId)=>taskId.replace(FAMILY_SUFFIX, '');
export const isFamily = (left, right)=>{
    if (left === right) return false;
    if (familyKey(left) === familyKey(right)) return true;
    const leftParts = left.split('-').filter((part)=>part !== '');
    const rightParts = right.split('-').filter((part)=>part !== '');
    let shared = 0;
    while(shared < leftParts.length && shared < rightParts.length && leftParts[shared] === rightParts[shared]){
        shared += 1;
    }
    return shared >= 2;
};
const isRecord = (value)=>typeof value === 'object' && value !== null && !Array.isArray(value);
const asText = (value)=>typeof value === 'string' ? value : '';
const asInt = (value)=>typeof value === 'number' && Number.isInteger(value) ? value : undefined;
const asStatus = (value)=>STATUSES.includes(value) ? value : 'in_progress';
const describe = (value)=>{
    try {
        if (typeof value === 'string') return value;
        const text = JSON.stringify(value);
        return text === undefined ? typeof value : text;
    } catch  {
        return `（${typeof value}）`;
    }
};
export const validate = (input, context)=>{
    if (!isRecord(input)) {
        return [
            'ledger_append 的输入必须是一个对象，至少包含 task_id、title、status、text 四个字段。'
        ];
    }
    const raw = input;
    const problems = [];
    const taskId = raw.task_id;
    if (typeof taskId !== 'string' || !TASK_ID.test(taskId)) {
        problems.push('task_id 只能由字母、数字、下划线、点和短横线组成，长度 1-64 个字符，请改成一个这样的短标识。');
    }
    const title = asText(raw.title).trim();
    if (title === '') {
        problems.push('title 不能为空，请用一句话说明这个任务要做什么。');
    } else if (raw.title.length > MAX_TITLE_CHARS) {
        problems.push(`title 有 ${raw.title.length} 个字符，最多 ${MAX_TITLE_CHARS} 个，请压缩。`);
    }
    const status = raw.status;
    if (!STATUSES.includes(status)) {
        problems.push(`status 只能是 in_progress、done、superseded、blocked 之一，收到的是「${describe(raw.status)}」。`);
    }
    if (raw.text === undefined || typeof raw.text !== 'string') {
        problems.push('text 必须是字符串，请用一句话说明这一步的要点。');
    } else if (raw.text.trim() === '') {
        problems.push('text 不能为空，请用一句话说明这一步的要点。');
    } else if (raw.text.length > context.config.maxTextChars) {
        problems.push(`text 有 ${raw.text.length} 个字符，超过上限 ${context.config.maxTextChars}，请拆成多条 ledger_append，这一条只留当前这一步的要点。`);
    }
    if (raw.next_step !== undefined && typeof raw.next_step !== 'string') {
        problems.push('next_step 必须是字符串，请用一句话写下一步做什么；不需要就整个省略。');
    }
    if (raw.dead_ends !== undefined && typeof raw.dead_ends !== 'string') {
        problems.push('dead_ends 必须是字符串，请写已经试过、走不通、不要再重复的做法；不需要就整个省略。');
    }
    if (raw.done_when !== undefined && typeof raw.done_when !== 'string') {
        problems.push('done_when 必须是字符串，请用一句话写什么情况下算完成；不需要就整个省略。');
    }
    if (status === 'in_progress') {
        const given = raw.next_step;
        // One task's inherited next step does not require rebuilding every task.
        // An explicit blank or any closed epoch stops inheritance, as in resolveField.
        let earlier;
        if(given===undefined)for(let i=context.entries.length-1;i>=0;i--){
            const e=context.entries[i];if(e.task_id!==taskId)continue;
            if(isClosedStatus(e.status))break;
            if(typeof e.next_step==='string'){earlier=e.next_step;break}
        }
        const hasStep = typeof given === 'string' ? given.trim() !== '' : given === undefined && (earlier ?? '').trim() !== '';
        if (!hasStep && (given === undefined || typeof given === 'string')) {
            problems.push('status 是 in_progress，必须写 next_step：换窗口后要接着做的下一步。任务做完了就标 done。');
        }
    }
    if (raw.superseded_by !== undefined && typeof raw.superseded_by !== 'string') {
        problems.push('superseded_by 必须是字符串：取代它的那个 task_id。');
    }
    const refSeq = asInt(raw.request_ref);
    if (raw.request_ref !== undefined && refSeq === undefined) {
        problems.push('request_ref 必须是历史编号（有限整数），请用 ctx_history 查一个真实的编号。');
    } else if (refSeq !== undefined) {
        const record = context.history(refSeq);
        if (record === undefined) {
            problems.push(`request_ref #${refSeq} 在历史里不存在，请用 ctx_history 查一个真实的历史编号。`);
        } else if ((record.role !== 'user'||record.isPerson !== true) && !isRelay(record)) {
            problems.push(`request_ref #${refSeq} 的 role 是 ${record.role}，不是真人请求，也不是派发任务的转交，请指向用户亲口提的那条消息或派发这个任务的那条转交；都没有就省略 request_ref。`);
        }
    }
    const evidenceGiven = raw.evidence !== undefined;
    const evidence = Array.isArray(raw.evidence) ? raw.evidence : [];
    if (evidenceGiven && !Array.isArray(raw.evidence)) {
        problems.push('evidence 必须是历史编号的数组，例如 [12, 15]，请把非编号的内容去掉。');
    } else {
        const junk = evidence.filter((item)=>asInt(item) === undefined);
        if (junk.length > 0) {
            problems.push(`evidence 里只能放历史编号（有限整数），有 ${junk.length} 项不是，请把它们去掉。`);
        }
    }
    if (context.nativeOrder && status !== 'done') {
        // Progress and blockers may cite a human message or an error result,
        // but a source number which does not exist is still not evidence.
        for (const seq of evidence) if(asInt(seq)!==undefined && context.history(seq)===undefined) {
            problems.push(`evidence #${seq} 在历史里不存在，请换成真实的历史编号。`);
        }
    }
    if (status === 'done') {
        const seqs = evidence.filter((item)=>asInt(item) !== undefined);
        if (seqs.length === 0) {
            problems.push('status 是 done，必须给出 evidence：至少一个能证明做完的历史编号。');
        }
        const start = taskStart(taskId, refSeq, context);
        // Check the same source stamp() will persist. An existing task's
        // earlier evidence cannot prove completion of a newer implicit
        // request. The caller can explicitly cite the earlier real request.
        const stampedRef = context.nativeOrder ? (refSeq ?? defaultRequestSeq(context.latestPersonSeq, context.latestRelaySeq)) : null;
        for (const seq of seqs){
            const record = context.history(seq);
            if (record === undefined) {
                problems.push(`evidence #${seq} 在历史里不存在，请换成真实的历史编号。`);
            } else if (record.role !== 'tool') {
                problems.push(`evidence #${seq} 的 role 是 ${record.role}，不是 tool，完成的证据要是工具结果。`);
            } else if (record.isError === true) {
                problems.push(`evidence #${seq} 是一次报错的工具结果，不能当作完成的证据，请换成成功的工具结果。`);
            } else if (stampedRef!=null && seq<=stampedRef) {
                problems.push(`evidence #${seq} 的编号早于本条记录所指的请求 #${stampedRef}；请使用该请求之后的证据。如果是在结束较早的任务，请明确指定它真正的 request_ref。`);
            } else if (start !== null && (start.afterSeq!==undefined ? seq<=start.afterSeq : record.ts<start.ts)) {
                problems.push(`evidence #${seq} 的时间早于这个任务的起点（${start.from}），请换成任务开始之后的工具结果。`);
            }
        }
    }
    if (status === 'superseded') {
        const by = asText(raw.superseded_by).trim();
        if (by === '') {
            if (typeof raw.superseded_by === 'string' || raw.superseded_by === undefined) {
                problems.push('status 是 superseded，必须写 superseded_by：取代它的那个 task_id。');
            }
        } else if (by === taskId) {
            problems.push('superseded_by 不能是任务自己，请写真正取代它的另一个 task_id。');
        }
    }
    const rawAnchors = raw.anchors;
    if (rawAnchors !== undefined && !Array.isArray(rawAnchors)) {
        problems.push('anchors 必须是数组，每项是一个含 path、match、note 三个字符串字段的对象。');
    } else {
        const anchors = Array.isArray(rawAnchors) ? rawAnchors : [];
        if (anchors.length > MAX_ANCHORS) {
            problems.push(`anchors 最多 ${MAX_ANCHORS} 个，收到 ${anchors.length} 个，请删掉不重要的。`);
        }
        anchors.forEach((anchor, index)=>{
            const at = index + 1;
            if (!isRecord(anchor)) {
                problems.push(`锚点 ${at} 必须是对象，含 path、match、note 三个字符串字段，请改写。`);
                return;
            }
            const wrong = [];
            if (typeof anchor.path !== 'string') wrong.push('path');
            if (typeof anchor.match !== 'string') wrong.push('match');
            if (anchor.note !== undefined && typeof anchor.note !== 'string') wrong.push('note');
            if (wrong.length > 0) {
                problems.push(`锚点 ${at} 的 ${wrong.join('、')} 必须是字符串（note 可以省略），请改正。`);
            }
            const path = asText(anchor.path).trim();
            const match = asText(anchor.match).trim();
            if (typeof anchor.path === 'string' && path === '') {
                problems.push(`锚点 ${at} 的 path 不能为空，请给出文件路径。`);
            }
            if (typeof anchor.match === 'string') {
                if (match === '') {
                    problems.push(`锚点 ${at} 的 match 不能为空，请给一段在文件里能找到的原文。`);
                } else if (match.length > MAX_MATCH_CHARS) {
                    problems.push(`锚点 ${at} 的 match 有 ${match.length} 个字符，最多 ${MAX_MATCH_CHARS} 个，请截短。`);
                }
            }
            if (path === '' || match === '') return;
            const check = context.checkAnchor({
                path: anchor.path,
                match: anchor.match,
                note: typeof anchor.note === 'string' ? anchor.note : ''
            });
            if (check === 'incomplete') {
                problems.push(`锚点 ${at} 的历史分片不完整或过多，无法确认唯一位置；请用宿主工具完整重读文件。`);
            } else if (check === 'missing-file') {
                problems.push(`锚点 ${at} 的文件不存在或缺少可核对的读取：${path}，请先用宿主工具重读。`);
            } else if (check === 'no-match') {
                problems.push(`锚点 ${at} 在 ${path} 里找不到 match 这段原文，请换一段确实存在于文件里的原文。`);
            } else if (check === 'ambiguous') {
                problems.push(`锚点 ${at} 的 match 在 ${path} 里出现多次，请换一段能唯一定位的原文。`);
            }
        });
    }
    return problems;
};
export const defaultRequestSeq = (personSeq, relaySeq)=>{
    const person = personSeq ?? null;
    const relay = relaySeq ?? null;
    if (person === null) return relay;
    if (relay === null) return person;
    return Math.max(person, relay);
};
const taskStart = (taskId, refSeq, context)=>{
    let first,last,closed=false;
    for(const e of context.entries)if(e.task_id===taskId){
        if(!first||context.nativeOrder&&closed&&!isClosedStatus(e.status))first=e;
        last=e;closed=isClosedStatus(e.status);
        if(!context.nativeOrder)break;
    }
    if(context.nativeOrder&&closed)first=last;
    if (first !== undefined) {
        const ts = asInt(first.ts);
        return ts === undefined ? null : {
            ts,
            ...(context.nativeOrder&&Number.isSafeInteger(first.through)?{afterSeq:Math.max(first.through,closed?(refSeq??defaultRequestSeq(context.latestPersonSeq,context.latestRelaySeq)??-1):-1)}:{}),
            from: `这个任务本阶段的第一条记录 #L${first.seq}`
        };
    }
    const seq = refSeq ?? defaultRequestSeq(context.latestPersonSeq, context.latestRelaySeq);
    if (seq === null) return null;
    const record = context.history(seq);
    if (record === undefined) return null;
    return {
        ts: record.ts,
        ...(context.nativeOrder?{afterSeq:seq}:{}),
        from: refSeq === undefined ? `省略 request_ref 时默认对应的请求 #${seq}；任务其实来自更早的请求，就用 request_ref 指明` : `request_ref 指向的 #${seq}`
    };
};
const anchorOf = (value)=>{
    if (!isRecord(value)) return undefined;
    return {
        path: asText(value.path),
        match: asText(value.match),
        note: asText(value.note)
    };
};
const anchorsOf = (value)=>{
    if (!Array.isArray(value)) return undefined;
    const anchors = [];
    for (const item of value){
        const anchor = anchorOf(item);
        if (anchor !== undefined) anchors.push(anchor);
    }
    return anchors;
};
const intsOf = (value)=>{
    if (!Array.isArray(value)) return undefined;
    const ints = [];
    for (const item of value){
        const int = asInt(item);
        if (int !== undefined) ints.push(int);
    }
    return ints;
};
export const stamp = (input, meta)=>{
    const raw = isRecord(input) ? input : {};
    const entry = {
        task_id: asText(raw.task_id),
        title: asText(raw.title),
        status: asStatus(raw.status),
        text: asText(raw.text),
        seq: meta.seq,
        ts: meta.ts,
        window: meta.window,
        request_ref: asInt(raw.request_ref) ?? defaultRequestSeq(meta.latestPersonSeq, meta.latestRelaySeq) ?? (meta.nativeOrder ? null : 0)
    };
    if (typeof raw.next_step === 'string') entry.next_step = raw.next_step;
    if (typeof raw.dead_ends === 'string') entry.dead_ends = raw.dead_ends;
    if (typeof raw.done_when === 'string') entry.done_when = raw.done_when;
    const anchors = anchorsOf(raw.anchors);
    if (anchors !== undefined) entry.anchors = anchors;
    const evidence = intsOf(raw.evidence);
    if (evidence !== undefined) entry.evidence = evidence;
    if (typeof raw.superseded_by === 'string') entry.superseded_by = raw.superseded_by;
    if (meta.through !== undefined) entry.through = meta.through;
    return entry;
};
const isClosedStatus = (status)=>status === 'done' || status === 'superseded';
const resolveField = (entries, pick, isEmpty)=>{
    const last = entries[entries.length - 1];
    if (last === undefined || isClosedStatus(last.status)) return undefined;
    for(let at = entries.length - 1; at >= 0; at -= 1){
        const entry = entries[at];
        if (entry === undefined || at < entries.length - 1 && isClosedStatus(entry.status)) return undefined;
        const value = pick(entry);
        if (value === undefined) continue;
        return isEmpty(value) ? undefined : {
            value,
            seq: entry.seq,
            isInherited: at < entries.length - 1
        };
    }
    return undefined;
};
const substantiveOf = (entries)=>{
    const first = entries[0];
    let at = first === undefined ? {
        seq: 0,
        window: 1,
        ts: 0
    } : {
        seq: first.seq,
        window: first.window,
        ts: first.ts
    };
    for(let index = 0; index < entries.length; index += 1){
        const entry = entries[index];
        if (entry === undefined) continue;
        const previous = entries[index - 1];
        if (entry.text.startsWith(SNAPSHOT_PREFIX) && previous !== undefined && recordKey(entry) === recordKey(previous)) {
            continue;
        }
        at = {
            seq: entry.seq,
            window: entry.window,
            ts: entry.ts
        };
    }
    return at;
};
export const tasksOf = (entries)=>{
    const byId = new Map();
    for (const entry of entries){
        const found = byId.get(entry.task_id);
        if (found === undefined) {
            byId.set(entry.task_id, {
                taskId: entry.task_id,
                title: entry.title,
                status: entry.status,
                first: entry,
                latest: entry,
                entries: [
                    entry
                ],
                lastSubstantive: {
                    seq: entry.seq,
                    window: entry.window,
                    ts: entry.ts
                }
            });
            continue;
        }
        found.entries.push(entry);
        found.title = entry.title;
        found.status = entry.status;
        found.latest = entry;
    }
    const tasks = [
        ...byId.values()
    ];
    for (const task of tasks){
        task.lastSubstantive = substantiveOf(task.entries);
        const nextStep = resolveField(task.entries, (entry)=>typeof entry.next_step === 'string' ? entry.next_step : undefined, (value)=>value.trim() === '');
        if (nextStep !== undefined) task.nextStep = nextStep;
        const deadEnds = resolveField(task.entries, (entry)=>typeof entry.dead_ends === 'string' ? entry.dead_ends : undefined, (value)=>value.trim() === '');
        if (deadEnds !== undefined) task.deadEnds = deadEnds;
        const doneWhen = resolveField(task.entries, (entry)=>typeof entry.done_when === 'string' ? entry.done_when : undefined, (value)=>value.trim() === '');
        if (doneWhen !== undefined) task.doneWhen = doneWhen;
        const anchors = resolveField(task.entries, (entry)=>Array.isArray(entry.anchors) ? entry.anchors : undefined, (value)=>value.length === 0);
        if (anchors !== undefined) task.anchors = anchors;
    }
    return tasks;
};
export const hasFreshEntry = (entries, sinceTs, window)=>entries.some((entry)=>entry.window === window && entry.ts >= sinceTs);
const dayOf = (ts)=>new Date(ts).toISOString().slice(0, 10);
const clipRequest = (text, seq)=>text.length > MAX_REQUEST_CHARS ? `${text.slice(0, MAX_REQUEST_CHARS)}……（原文更长，用 ctx_history 读 #${seq}）` : text;
const SHORT_REQUEST_CHARS = 30;
const ANSWERED_HEAD_CHARS = 100;
const ANSWERED_TAIL_CHARS = 160;
const clipAnswered = (text)=>{
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length <= ANSWERED_HEAD_CHARS + ANSWERED_TAIL_CHARS ? flat : `${flat.slice(0, ANSWERED_HEAD_CHARS)} …… ${flat.slice(flat.length - ANSWERED_TAIL_CHARS)}`;
};
const clipText = (text, limit)=>text.length > limit ? `${text.slice(0, limit)}……` : text;
const clipNote = (text)=>text.length > OLDER_NOTE_CHARS ? `${text.slice(0, OLDER_NOTE_CHARS)}…` : text;
const newestFirst = (tasks)=>[
        ...tasks
    ].sort((left, right)=>right.latest.ts - left.latest.ts || right.latest.seq - left.latest.seq);
const anchorLine = (task)=>{
    const by = task.latest.superseded_by;
    return typeof by === 'string' && by.trim() !== '' ? `- ${task.title}（已由 ${by} 取代）` : `- ${task.title}`;
};
const windowNotesOf = (task, entries)=>{
    const newest = entries.filter((entry)=>entry.task_id === task.latest.task_id).sort((left, right)=>right.window - left.window || right.seq - left.seq);
    const picked = [];
    let chars = 0;
    for (const entry of newest){
        if (picked.length >= MAX_WINDOW_NOTES) break;
        if (picked.length > 0 && chars + entry.text.length > WINDOW_NOTES_CHARS) break;
        picked.push(entry);
        chars += entry.text.length;
    }
    return picked.reverse();
};
export const renderHome = (input, config)=>{
    const tasks = tasksOf(input.entries);
    const active = tasks.filter((task)=>task.status === 'in_progress' || task.status === 'blocked');
    const archived = input.archived === undefined ? [] : tasksOf(input.archived);
    const currentIds=new Set(tasks.map(task=>task.taskId));
    const pool=[...archived.filter(task=>!currentIds.has(task.taskId)),...tasks];
    const keys=id=>{
        const parts=id.split('-').filter(Boolean);
        return ['family:'+familyKey(id),...(parts.length>=2?['prefix:'+parts.slice(0,2).join('-')]:[])];
    };
    const activeKeys=new Set(active.flatMap(t=>keys(t.taskId)));
    const relatesToOpen=id=>keys(id).some(k=>activeKeys.has(k));
    // A sorted bounded family index answers each family lookup without walking
    // the full task ledger (including huge histories sharing one family).
    const siblings=new Map();
    for(const task of newestFirst(pool))for(const k of keys(task.taskId)){
        const list=siblings.get(k)??[];
        if(list.length<=MAX_FAMILY_SHOWN)list.push(task);
        siblings.set(k,list);
    }
    const now = input.now ?? input.entries.reduce((latest, entry)=>Math.max(latest, entry.ts), 0);
    const doneTasks = newestFirst(tasks.filter((task)=>task.status === 'done'));
    const doneLines = doneTasks.map((task)=>`- ${task.title}`);
    const doneKept = doneTasks.map((task)=>relatesToOpen(task.taskId));
    const archiveLines = input.archive.map((page)=>`- 第 ${page.page} 页：${page.titles.join('、')}（#${page.fromSeq}-${page.toSeq}，${dayOf(page.fromTs)} 至 ${dayOf(page.toTs)}）`);
    const superseded = newestFirst(tasks.filter((task)=>task.status === 'superseded'));
    const pastCap = Math.max(0, superseded.length - MAX_SUPERSEDED_SHOWN);
    const shownSuperseded = superseded.slice(0, MAX_SUPERSEDED_SHOWN);
    const superLines = shownSuperseded.map(anchorLine);
    const superKept = shownSuperseded.map((task)=>relatesToOpen(task.taskId));
    const isStaleTask = (task)=>{
        const last = task.lastSubstantive;
        const days = Math.max(0, Math.floor((now - last.ts) / 86_400_000));
        return input.window - last.window >= config.staleWindows || days >= config.staleDays;
    };
    const headerOf = (task)=>{
        const last = task.lastSubstantive;
        const days = Math.max(0, Math.floor((now - last.ts) / 86_400_000));
        const isStale = isStaleTask(task);
        const when = `最后实质更新：第 ${last.window} 窗口，${days} 天前${isStale ? '，可能已过时，提之前先确认' : ''}`;
        return `- ${task.taskId}：${task.title}（${STATUS_LABEL[task.status]}；${when}）`;
    };
    const familyLinesOf=task=>newestFirst([...new Map(keys(task.taskId).flatMap(k=>siblings.get(k)??[]).filter(other=>other.taskId!==task.taskId&&isFamily(task.taskId,other.taskId)).map(other=>[other.taskId,other])).values()]).slice(0,MAX_FAMILY_SHOWN).map(other=>`  - 同族：${other.taskId} ${STATUS_LABEL[other.status]} #L${other.latest.seq}`);
    const head = [];
    head.push(input.window === 1 ? '当前是第 1 个窗口。' : `当前是第 ${input.window} 个窗口（上一个是第 ${input.window - 1} 个）。`);
    head.push('', '## 最近的用户请求');
    if (input.requests.length === 0) head.push('无');
    for (const record of input.requests){
        const midTurn = record.name === 'queued_command' ? '（回合进行中插入）' : '';
        head.push(`- [#${record.seq}] ${new Date(record.ts).toISOString()} ${midTurn}${clipRequest(record.text, record.seq)}`);
        const reply = record.text.length <= SHORT_REQUEST_CHARS ? input.answered?.get(record.seq) : undefined;
        if (reply !== undefined) head.push(`  - 回复的是助手 [#${reply.seq}]：${clipAnswered(reply.text)}`);
    }
    if (input.relay !== undefined) {
        const relay = input.relay;
        head.push('', '## 派发来的任务（协调者等转交的，不是用户亲口说的）');
        head.push(`- [#${relay.seq}] ${new Date(relay.ts).toISOString()} ${clipRequest(relay.text, relay.seq)}`);
    }
    if(input.activeRelay){
        const relay=input.activeRelay;
        head.push('', '## 未完任务引用的派发（非用户亲口）');
        head.push(`- [#${relay.seq}] ${new Date(relay.ts).toISOString()} ${clipRequest(relay.text, relay.seq)}`);
    }
    head.push('', '## 进行中 / 受阻的任务');
    if (active.length === 0) {
        head.push('无');
    } else {
        const ordered = newestFirst(active);
        const current = ordered.filter((task)=>!isStaleTask(task));
        const stale = ordered.filter(isStaleTask);
        const full = current.slice(0, MAX_FULL_ACTIVE);
        const short = current.slice(MAX_FULL_ACTIVE);
        for (const task of full){
            head.push(headerOf(task));
            const notes = windowNotesOf(task, task.entries);
            if (notes.length <= 1) {
                head.push(`  - 最新：${task.latest.text}`);
            } else {
                head.push(`  - 记录（最近 ${notes.length} 条，旧→新；只有最新一条是全文，较早的已截断，需要原文用 ctx_ledger_read #L编号）：`);
                notes.forEach((note, at)=>{
                    const from = note.window === task.latest.window ? '' : `（第 ${note.window} 个窗口）`;
                    const body = at === notes.length - 1 ? note.text : clipNote(note.text);
                    head.push(`    - #L${note.seq}${from}：${body}`);
                });
            }
            const next = task.nextStep;
            if (next !== undefined) {
                head.push(next.isInherited ? `  - 下一步（沿用 #L${next.seq} 的记录，可能已过时）：${next.value}` : `  - 下一步：${next.value}`);
            }
            const doneWhen = task.doneWhen;
            if (doneWhen !== undefined) {
                head.push(doneWhen.isInherited ? `  - 完成条件（沿用 #L${doneWhen.seq} 的记录）：${doneWhen.value}` : `  - 完成条件：${doneWhen.value}`);
            }
            const deadEnds = task.deadEnds;
            if (deadEnds !== undefined) {
                head.push(deadEnds.isInherited ? `  - 走不通的路（沿用 #L${deadEnds.seq} 的记录）：${deadEnds.value}` : `  - 走不通的路：${deadEnds.value}`);
            }
            head.push(...familyLinesOf(task));
        }
        for (const task of short){
            head.push(headerOf(task));
            head.push(`  - 最新 #L${task.latest.seq}：${clipText(task.latest.text, SHORT_FIELD_CHARS)}`);
            const next = task.nextStep;
            if (next !== undefined) {
                const value = clipText(next.value, SHORT_FIELD_CHARS);
                head.push(next.isInherited ? `  - 下一步（沿用 #L${next.seq} 的记录，可能已过时）：${value}` : `  - 下一步：${value}`);
            }
            head.push(...familyLinesOf(task));
        }
        if (short.length > 0) {
            head.push(`（还有 ${short.length} 个较早更新的任务只显示了摘要，完整记录用 ctx_ledger_read 按 task_id 查）`);
        }
        for (const task of stale){
            head.push(`${headerOf(task)} · 最新 #L${task.latest.seq}：${clipText(task.latest.text, STALE_LINE_CHARS)}`);
        }
        if (stale.length > 0) {
            head.push(`（以上 ${stale.length} 个任务很久没有实质更新，只列一行：可能已在别处做完。确认做完的标 done 或 superseded；要接着做先用 ctx_ledger_read 按 task_id 看全文）`);
        }
    }
    // Count the exact same characters once; the old loop joined and scanned
    // all remaining lines after each removal. Preserve trim order and costs.
    const count=text=>{
      let ascii=0,other=0;for(const ch of text)(ch.charCodeAt(0)<128?ascii++:other++);
      return [ascii,other];
    };
    const groups=[
      {heading:'## 已完成',lines:doneLines,protected:doneKept,drop:new Set()},
      {heading:'## 归档目录',lines:archiveLines,drop:new Set()},
      {heading:'## 不要继续这些（已被取代）',lines:superLines,protected:superKept,drop:new Set()}
    ];
    let [ascii,other]=count(head.join('\n')),trimmed=0;
    for(const g of groups){
      g.cost=count('\n\n'+g.heading);g.live=g.lines.length;g.rows=g.lines.map(l=>count('\n'+l));
      if(g.live){ascii+=g.cost[0];other+=g.cost[1]}
      for(const row of g.rows){ascii+=row[0];other+=row[1]}
    }
    const note=n=>`（已省略 ${n} 条，用 ctx_ledger_read 查看）`;
    const estimate=()=>{
      const omitted=trimmed+pastCap,[a,o]=omitted?count('\n\n'+note(omitted)):[0,0];
      return Math.ceil((ascii+a)/4)+other+o;
    };
    const reverse=(g,protectedValue)=>g.lines.map((_,i)=>i).reverse().filter(i=>g.protected?.[i]===protectedValue).map(i=>[g,i]);
    const removals=[
      ...reverse(groups[0],false),...groups[1].lines.map((_,i)=>[groups[1],i]),
      ...reverse(groups[2],false),...reverse(groups[0],true),...reverse(groups[2],true)
    ];
    for(const [g,i] of removals){
      if(estimate()<=config.homeTokens)break;
      if(g.drop.has(i))continue;
      g.drop.add(i);trimmed++;g.live--;ascii-=g.rows[i][0];other-=g.rows[i][1];
      if(g.live===0){ascii-=g.cost[0];other-=g.cost[1]}
    }
    const output=[...head];
    for(const g of [groups[2],groups[0],groups[1]])if(g.live)output.push('',g.heading,...g.lines.filter((_,i)=>!g.drop.has(i)));
    const omitted=trimmed+pastCap;if(omitted)output.push('',note(omitted));
    return output.join('\n');

};
const isClosed = (task)=>{
    if (task.status === 'superseded') return true;
    if (task.status !== 'done') return false;
    const evidence = task.latest.evidence;
    return Array.isArray(evidence) && evidence.length > 0;
};
export const turnPage = (entries, protectedTaskIds, config)=>{
    if (estimateTokens(toJsonl(entries)) <= config.pageTokens) {
        return {
            keep: [
                ...entries
            ],
            moved: []
        };
    }
    const movable = new Set();
    for (const task of tasksOf(entries)){
        if (protectedTaskIds.has(task.taskId)) continue;
        if (isClosed(task)) movable.add(task.taskId);
    }
    const keep = [];
    const moved = [];
    for (const entry of entries){
        if (movable.has(entry.task_id)) moved.push(entry);
        else keep.push(entry);
    }
    return {
        keep,
        moved
    };
};
export const pageOf = (page, moved)=>{
    if (moved.length === 0) {
        return {
            page,
            titles: [],
            fromSeq: 0,
            toSeq: 0,
            fromTs: 0,
            toTs: 0
        };
    }
    const titles = [];
    for (const task of tasksOf(moved)){
        if (!titles.includes(task.title)) titles.push(task.title);
    }
    const first = moved[0];
    const last = moved[moved.length - 1];
    let fromTs = first.ts;
    let toTs = first.ts;
    for (const entry of moved){
        if (entry.ts < fromTs) fromTs = entry.ts;
        if (entry.ts > toTs) toTs = entry.ts;
    }
    return {
        page,
        titles,
        fromSeq: first.seq,
        toSeq: last.seq,
        fromTs,
        toTs
    };
};
export const archiveName = (page)=>`archive-${String(page).padStart(3, '0')}.jsonl`;
export const QUERY_INDEX_ABOVE = 3;
export const QUERY_DEFAULT_LIMIT = 20;
export const QUERY_MAX_LIMIT = 100;
const INDEX_TEXT_CHARS = 60;
const SEQ_QUERY = /^#?l(\d+)$/i;
export const renderEntry = (entry)=>{
    const parts = [
        entry.task_id,
        STATUS_LABEL[entry.status],
        entry.title,
        entry.text
    ];
    if (entry.next_step !== undefined && entry.next_step.trim() !== '') parts.push(`下一步：${entry.next_step}`);
    if (entry.done_when !== undefined && entry.done_when.trim() !== '') parts.push(`完成条件：${entry.done_when}`);
    if (entry.dead_ends !== undefined && entry.dead_ends.trim() !== '') parts.push(`走不通的路：${entry.dead_ends}`);
    if (Array.isArray(entry.evidence) && entry.evidence.length > 0) {
        parts.push(`证据：${entry.evidence.map((seq)=>`#${seq}`).join('、')}`);
    }
    if (entry.superseded_by !== undefined && entry.superseded_by !== '') {
        parts.push(`由 ${entry.superseded_by} 取代`);
    }
    return `#L${entry.seq} · ${parts.join(' · ')}`;
};
export const renderEntries = (entries)=>entries.length === 0 ? '账本里还没有条目。' : entries.map(renderEntry).join('\n');
const newestFirstEntries = (entries)=>[
        ...entries
    ].sort((left, right)=>right.ts - left.ts || right.seq - left.seq);
const indexLine = (entry)=>{
    const text = entry.text.replace(/\s+/g, ' ').trim();
    const head = text.length > INDEX_TEXT_CHARS ? `${text.slice(0, INDEX_TEXT_CHARS)}…` : text;
    return `#L${entry.seq} · ${entry.task_id} · ${STATUS_LABEL[entry.status]} · ${entry.title} · ${head}`;
};
export const renderQueryResult = (entries, query, limit)=>{
    const text = query.trim();
    const seq = SEQ_QUERY.exec(text);
    if (seq !== null) {
        const wanted = Number(seq[1]);
        const found = entries.find((entry)=>entry.seq === wanted);
        return found === undefined ? `账本里没有 #L${wanted} 这条条目。` : renderEntry(found);
    }
    const needle = text.toLowerCase();
    const exact = entries.filter((entry)=>entry.task_id.toLowerCase() === needle);
    if (exact.length > 0) {
        const newest = newestFirstEntries(exact);
        const shown = newest.slice(0, limit);
        const lines = shown.map(renderEntry);
        const omitted = newest.length - shown.length;
        if (omitted > 0) {
            lines.push('', `（这个任务共 ${newest.length} 条记录，只显示最新的 ${shown.length} 条，省略 ${omitted} 条；可用 limit 调整）`);
        }
        return lines.join('\n');
    }
    const hits = entries.filter((entry)=>{
        const fields = [
            entry.task_id,
            entry.title,
            entry.text,
            entry.next_step ?? '',
            entry.dead_ends ?? '',
            entry.done_when ?? ''
        ];
        return fields.some((field)=>typeof field === 'string' && field.toLowerCase().includes(needle));
    });
    if (hits.length === 0) return `没有匹配「${text}」的账本条目。`;
    if (hits.length <= QUERY_INDEX_ABOVE) {
        const shown = hits.slice(0, limit);
        const lines = shown.map(renderEntry);
        const omitted = hits.length - shown.length;
        if (omitted > 0) {
            lines.push('', `（共 ${hits.length} 条命中，只显示了 ${shown.length} 条，省略 ${omitted} 条；可用 limit 调整）`);
        }
        return lines.join('\n');
    }
    const newest = newestFirstEntries(hits);
    const shown = newest.slice(0, limit);
    const omitted = newest.length - shown.length;
    const lines = shown.map(indexLine);
    lines.push('', omitted > 0 ? `共 ${newest.length} 条命中，只显示最新的 ${shown.length} 条，省略 ${omitted} 条；用 query 填 task_id 或 #L编号 看全文` : `共 ${newest.length} 条命中；用 query 填 task_id 或 #L编号 看全文`);
    return lines.join('\n');
};

