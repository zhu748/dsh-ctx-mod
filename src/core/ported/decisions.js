// Adapted from ctx-mod 0.2.0 (46128c34). Copyright (c) 2026 yadaz; MIT, see LICENSE.
import { repliesAnswered, stripInjected } from './history.js';
import { MOD_NOTE_HEADS } from './types.js';
export const MAX_DECISION_CHARS = 300;
const REPLY_MAX_CHARS = 24;
const MAX_PER_MESSAGE = 3;
const ANSWERED_HEAD_CHARS = 60;
const ANSWERED_TAIL_CHARS = 100;
const CONSTRAINT_MARKERS = [
  /^(?:we (?:must|will|shall|decided)|I (?:require|confirm|want|choose|chose)|(?:please )?(?:always|never|must|do not|don't|keep|only use|use only|use|avoid|preserve|prefer|require))\b/i,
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
const REPLY_MARKERS = [
  /^(?:yes|confirmed|approved|agreed|go ahead|option [A-Za-z0-9])(?:[.!\s]|$)/i,
    /^(?:嗯|好|那|就|还是|都|全部)*\s*(?:可以|好的|确认|同意|是的|没问题|就这样|ok|OK)/,
    /^(?:嗯|好|那|就|\s)*(?:行|好|对)(?=$|[\s，,。．.!！?？]|(?:吧|呗|啊|呀|哈|了|哦|嘛))/,
    /^(?:就|那|还是|都|全部)*\s*选\s*[A-Za-z0-9一二三四五六七八九十]/,
    new RegExp(`^[A-Za-z0-9一二三四五六七八九十]+(?:\\s*[+＋]\\s*[A-Za-z0-9一二三四五六七八九十]+)+${TRAILING_PARTICLE}`)
];
const BARE_ANSWER = new RegExp(`^(?:嗯|好|那|就|\\s)*(?:可以|行|好的|好|确认|同意|对|是的|没问题|就这样|ok)${TRAILING_PARTICLE}`, 'i');
const ASKING_OPEN = /^(?:要不要|能不能|可不可以|是不是|有没有|行不行|会不会|为什么|为啥|怎么|如何|哪里|哪个|是否)/;
const ASKING_END = /(?:吗|呢|么|是吧|对吧|好不好|行不行|可不可以|是不是)[。．.!！?？]*$/;
const ASKING_ANYWHERE = /(?:要不要|能不能|可不可以|是不是|有没有|行不行|会不会)|(?:吗|呢)(?=$|[了。．.!！?？\s])/;
const SENTENCE_MARKS = '。．！？!?；;\n';
const sentencesOf = (text)=>{
    const out = [];
    let start = 0;
    for(let index = 0; index < text.length; index += 1){
        if (!SENTENCE_MARKS.includes(text[index])) continue;
        out.push(text.slice(start, index + 1));
        start = index + 1;
    }
    if (start < text.length) out.push(text.slice(start));
    return out.map((sentence)=>sentence.trim()).filter((sentence)=>sentence !== '');
};
const PASTED_BLOCK = /<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content>/g;
const PASTED_UNCLOSED = /<pasted_content\b[^>]*>[\s\S]*$/;
const stripPasted = (text)=>text.replace(PASTED_BLOCK, '\n').replace(PASTED_UNCLOSED, '\n');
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
const dedupeKey = (text)=>text.replace(/\s+/g, '').replace(/[。．.!！?？,，、；;：:…]+$/g, '');
const clipDecision = (text, seq)=>text.length > MAX_DECISION_CHARS ? `${text.slice(0, MAX_DECISION_CHARS)}……（原文更长，用 ctx_history 读 #${seq}）` : text;
const clipAnswered = (text)=>{
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length <= ANSWERED_HEAD_CHARS + ANSWERED_TAIL_CHARS ? flat : `${flat.slice(0, ANSWERED_HEAD_CHARS)} …… ${flat.slice(flat.length - ANSWERED_TAIL_CHARS)}`;
};
const isQuestion = (sentence)=>/^(?:should|would|can|could|may|do we|is it|how|why|what|which)\b/i.test(sentence) || ASKING_OPEN.test(sentence) || ASKING_END.test(sentence) || ASKING_ANYWHERE.test(sentence) || /[？?]\s*$/.test(sentence) && !CONSTRAINT_MARKERS.some((marker)=>marker.test(sentence));
const decisionOf = (sentence, reply)=>{
    const text = sentence.trim().replace(LIST_PREFIX, '');
    const bare = text.replace(/[。．.!！?？,，、；;：:\s]/g, '');
    if (bare.length === 0) return undefined;
    if (bare.length < 2 && !(reply !== undefined && BARE_ANSWER.test(bare))) return undefined;
    if (isQuestion(text)) return undefined;
    if (DOCUMENT_LINE.test(text)) return undefined;
    const constrained = CONSTRAINT_MARKERS.some((marker)=>marker.test(text));
    const answered = REPLY_MARKERS.some((marker)=>marker.test(text)) && text.length <= REPLY_MAX_CHARS;
    if (!constrained && !answered) return undefined;
    if (!constrained && reply === undefined) {
        if (BARE_ANSWER.test(text.replace(/[。．.!！?？,，、；;：:\s]+$/g, ''))) return undefined;
    }
    return answered && reply !== undefined ? {
        text,
        answered: reply
    } : {
        text
    };
};
export const extractDecisions = (rows, revoked = new Set())=>{
    const ordered = [
        ...rows
    ].sort((left, right)=>left.seq - right.seq);
    const people = ordered.filter((row)=>row.isPerson === true);
    const answered = repliesAnswered(ordered, people);
    const byKey = new Map();
    for (const row of people){
        if (revoked.has(row.seq)) continue;
        const text = stripModNotes(stripPasted(stripInjected(row.text)));
        if (text.trim() === '') continue;
        let taken = 0;
        for (const sentence of sentencesOf(text)){
            if (taken >= MAX_PER_MESSAGE) break;
            const decided = decisionOf(sentence, answered.get(row.seq));
            if (decided === undefined) continue;
            taken += 1;
            byKey.set(dedupeKey(decided.text), {
                seq: row.seq,
                ts: row.ts,
                window: row.window,
                text: clipDecision(decided.text, row.seq),
                ...decided.answered === undefined ? {} : {
                    answered: decided.answered
                }
            });
        }
    }
    return [
        ...byKey.values()
    ].sort((left, right)=>left.ts - right.ts || left.seq - right.seq);
};
const lineOf = (decision)=>{
    const head = `- [#${decision.seq}] ${new Date(decision.ts).toISOString()} ${decision.text}`;
    return decision.answered === undefined ? head : `${head}\n  - 回复的是助手 [#${decision.answered.seq}]：${clipAnswered(decision.answered.text)}`;
};
export const renderDecisions = (decisions, maxChars, protectedFrom = Number.NEGATIVE_INFINITY)=>{
    if (decisions.length === 0) return '';
    const kept = [
        ...decisions
    ];
    const build = ()=>{
        const omitted = decisions.length - kept.length;
        const lines = [
            '## 用户已定决策',
            '（用户在本会话里亲口定过的决定，跨全部窗口，原文照搬。后面的优先；与下面任务里的说法冲突时，以这里为准。用户明确撤回决定后可使用 decision_revoke（ctx_context）撤销；保留历史原话。）',
            ...kept.map(lineOf)
        ];
        if (omitted > 0) lines.push(`（已省略 ${omitted} 条较早的决策，用 ctx_history 按关键词搜索查看原文）`);
        return lines.join('\n');
    };
    while(kept.length > 1 && build().length > maxChars){
        const unprotected = kept.findIndex((decision)=>decision.window < protectedFrom);
        kept.splice(unprotected >= 0 ? unprotected : 0, 1);
    }
    return build();
};

