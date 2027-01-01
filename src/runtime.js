// Local durability, host-log projection and policy gates. Only the host engine replaces messages.
import { defaultRoot, openStore, tx, project, key, state, eraseSession, assertActive, committed, sql, markPendingDeletion, clearPendingDeletion, fieldMeta, RAW_TEXT_ALIAS, assertStoreIdentity, sessionBinding, deletedSessionError, sessionIdentityError, imageCursor, imageSourceRow, verifyHash } from './store.js'
import {DEFAULT_THRESHOLD_RATIO} from './settings.js'
import * as core from './core/index.js'
import {RELAY_ORIGIN_NAMES} from './core/ported/types.js'
import {spokenText} from './core/ported/history.js'
import {fold,searchMask,searchParam} from './search-index.js'
import {eventFileRef,eventImages,imageMeta,imageItem,reliableImageRow} from './image-index.js'
import {hostRead} from './performance/host-read.js'
import {estimateEvent,SINGLE,CHUNK} from './performance/event-budget.js'
import { dirname } from 'node:path'
import {threadId} from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { runHandoffWorker, runImageVerifyWorker, fileIdentity } from './performance/dispatch.js'
import {commandProofTool,commandProofTailChars} from './core/shell-proof.js'
const {prepareEntry,buildHandoff,readLedger,coverage,decisions}=core
const cap = (n,def,max) => Number.isInteger(n)? Math.max(1,Math.min(max,n)):def
// A second runtime (hot reload, another panel/store handle) is not a
// process restart. Never finalize its owner's in-flight durable audit.
const liveAudits=globalThis[Symbol.for('dsh-ctx-mod.live-audits.v1')]??=new Set()
const guid=(db,sid,attempt)=>JSON.stringify([fileIdentity(db.location()),sid,attempt])
const reason = e => (e instanceof Error?e.message:String(e)).slice(0,500)
const fieldMap = {text:'h.body',input:'h.args',raw:'h.raw',path:'h.path',error:"COALESCE(d.error,'')"}
const int = n => Number.isSafeInteger(n)&&n>=0
const ownTool=t=>typeof t==='string'&&['ctx_history','ctx_context','ctx_ledger_read','ctx_ledger_append','ctx_decision_revoke','ctx_image'].includes(t)
const terminal=new Set(['success','failure','interrupted','recovered','no-change','skipped','error'])
const from='history h LEFT JOIN details d ON d.sid=h.sid AND d.seq=h.seq'
const rowShape = r => ({seq:r.seq,ts:r.ts,window:r.win,role:r.role,text:r.body instanceof Uint8Array?Buffer.from(r.body).toString('utf16le'):r.body,isPerson:r.person===1,origin:r.origin,
  tool:r.tool||undefined,input:r.input||undefined,args:r.args||undefined,path:r.path||undefined,isError:r.err===1||r.transport==='ptc-unsettled',
  callId:r.callid?(r.tool==='run_code'&&r.nativeStart!=null?r.callid+'@'+r.nativeStart:r.callid):undefined,door:r.transport==='derived'?'derived':r.transport==='ptc-unsettled'?undefined:r.door||undefined,transport:r.transport||'native',
  rootCallId:r.rootcall?(r.ptcRootStart!=null?r.rootcall+'@'+r.ptcRootStart:r.rootcall):undefined,parentCallId:r.parentcall||undefined,subCallId:r.subcall||undefined,
  isPtcContainer:r.container===1})
const fieldValue=(db,sid,seq,col,field,meta)=>{
  if(meta?.alias&&field==='raw'){
    const row=sql(db,'SELECT body,raw FROM history WHERE sid=? AND seq=?').get(sid,seq)
    if(!row||row.raw!==RAW_TEXT_ALIAS)throw Error('原始内容去重索引缺失 #'+seq)
    const raw=JSON.stringify([{type:'text',text:row.body}])
    if(raw.length!==meta.n16)throw Error('原始内容去重长度不一致 #'+seq)
    return raw
  }
  if(meta?.unpaired){
    const row=sql(db,'SELECT bytes FROM field_utf16 WHERE sid=? AND seq=? AND field=?').get(sid,seq,field)
    if(!row)throw Error('精确 UTF-16 字段缺失 #'+seq)
    return Buffer.from(row.bytes).toString('utf16le')
  }
  return sql(db,'SELECT '+col+' AS val FROM '+from+' WHERE h.sid=? AND h.seq=?').get(sid,seq)?.val
}
const imageRole=role=>['user','assistant','tool'].includes(role)
const exactImageIndex=n=>Number.isSafeInteger(n)&&n>=1
function assertImageProjection(db,sid,s){
  assertActive(db,sid)
  if(!s||imageCursor(db,sid)!==s.cursor)throw Error('历史图片索引尚未完成原始宿主日志校验，请重试')
}
// An image occurrence is immutable and its entire event is committed in one
// transaction. Once both verified cursors reach the requested boundary,
// identical last eligible image seq means the same set, even when intervening
// list calls added text-only log events. Do not cache capabilities, refs or
// file bytes. Session deletion/identity fences run before and after paging.
const imageCountCache=new WeakMap()
function imagePage(db,sid,s,{role,beforeId,beforeIndex,limit=20,cutoff=s.cursor-1}={}){
  assertImageProjection(db,sid,s)
  const where=['sid=?','seq<=?'],args=[sid,Math.min(cutoff,s.cursor-1)]
  if(role!==undefined){
    if(!imageRole(role))throw Error('无效历史图片 role')
    where.push('role=?');args.push(role)
  }
  // Count the selected historical scope, never just the remaining page.
  let cache=imageCountCache.get(db)
  if(!cache){cache=new Map();imageCountCache.set(db,cache)}
  const scope=where.join(' AND ')
  const lastSource=sql(db,'SELECT max(seq) n FROM image_history WHERE '+scope).get(...args).n
  const cacheKey=JSON.stringify([sid,s.birth,role??null,lastSource])
  let counts=cache.get(cacheKey)
  if(!counts){
    const count=lastSource===null?0:sql(db,'SELECT count(*) n FROM image_history WHERE '+scope).get(...args).n
    // Only native run_code (role=tool) occurrences can forward images.
    const ignored=count&&(!role||role==='tool')?sql(db,'SELECT count(*) n FROM image_forwarded WHERE sid=? AND seq<=?').get(args[0],args[1]).n:0
    counts={total:count-ignored,ignored}
    if(cache.size>=64)cache.delete(cache.keys().next().value)
    cache.set(cacheKey,counts)
  }
  const {total,ignored}=counts
  if(ignored)where.push('NOT EXISTS (SELECT 1 FROM image_forwarded x WHERE x.sid=image_history.sid AND x.seq=image_history.seq AND x.ordinal=image_history.ordinal)')
  if(beforeIndex!==undefined){
    if(!int(beforeId)||!exactImageIndex(beforeIndex))throw Error('图片分页需要有效 beforeId 和 beforeIndex')
    where.push('(seq,ordinal)<(?,?)');args.push(beforeId,beforeIndex)
  }else if(beforeId!==undefined){
    if(!int(beforeId))throw Error('无效图片分页 beforeId')
    where.push('seq<?');args.push(beforeId)
  }
  limit=cap(limit,20,100)
  const records=sql(db,'SELECT seq,ordinal,role,win,meta FROM image_history WHERE '+where.join(' AND ')+' ORDER BY seq DESC,ordinal DESC LIMIT ?').all(...args,limit+1)
  const items=records.slice(0,limit).map(imageItem),last=items.at(-1)
  return {items,total,...(records.length>limit?{next:{beforeId:last.id,beforeIndex:last.index}}:{})}
}
const readImageRow=(db,sid,id,index)=>sql(db,'SELECT seq,ordinal,role,win,meta FROM image_history WHERE sid=? AND seq=? AND ordinal=?').get(sid,id,index)
// Re-read the authoritative event, rather than accepting a cached ref or a
// caller-supplied attachmentId. A successful result is an exact occurrence,
// not authority to open arbitrary bytes elsewhere in the host store.
async function verifiedImage(db,session,sid,id,index,birth,signal){
  const check=()=>{
    signal?.throwIfAborted();assertActive(db,sid)
    const current=state(db,sid)
    if(!current||session.id!==sid||session.header?.createdAt!==birth||current.birth!==birth||session.seq<current.cursor)
      throw sessionIdentityError()
    assertImageProjection(db,sid,current)
    if(!int(id)||!exactImageIndex(index)||id>=current.cursor)throw Error('本会话没有已核验的历史图片编号')
    return readImageRow(db,sid,id,index)
  }
  const row=check()
  if(!row)throw Error('本会话历史图片 #'+id+'/'+index+' 不存在或不是可恢复的原始图片')
  const events=await hostRead((a,b)=>session.readEvents(a,b),id,id+1,signal)
  const after=check()
  if(!after||JSON.stringify(after)!==JSON.stringify(row))throw Error('历史图片归档在读取期间改变')
  if(!Array.isArray(events)||events.length!==1||events[0]?.seq!==id)throw Error('历史图片的宿主事件不可读取')
  const event=events[0]
  const weight=estimateEvent(event,SINGLE)
  if(weight>=SINGLE)throw Error('历史图片源事件超过归档安全内存预算，未读取图片')
  let img,workerHash
  if(weight>=CHUNK){
    img=await runImageVerifyWorker({file:db.location(),sid,birth,event,index,signal});workerHash=img.hash
    const currentRow=check()
    if(!currentRow||JSON.stringify(currentRow)!==JSON.stringify(row))throw Error('历史图片归档在校验期间改变')
  }else{
    verifyHash(db,sid,event);img=eventImages(event).find(x=>x.index===index)
  }
  const source=imageSourceRow(db,sid,id)
  if(!img||!reliableImageRow(source,img)||row.role!==img.role||row.win!==source.win||JSON.stringify(imageMeta(img.ref))!==row.meta)
    throw Error('历史图片索引与已核验宿主来源不一致')
  const hash=sql(db,'SELECT hex(hash) hash FROM event_hash WHERE sid=? AND seq=?').get(sid,id)?.hash
  if(!hash||workerHash!==undefined&&workerHash!==hash)throw Error('历史图片来源指纹已改变')
  return {id,index,ref:structuredClone(img.ref),witness:{sid,birth,identity:fileIdentity(db.location()),id,index,hash}}
}
// Official DSH human transcript uses append-origin messages. A replacement can
// legally carry source.kind=user (or a relay) but it is a model-surface copy,
// not the person speaking again. v2+ already journaled its lineage: enforce
// this at read time without rewriting any existing raw history or ledger.
const originalRow=alias=>'NOT EXISTS (SELECT 1 FROM replacement_sources x WHERE x.sid='+alias+'.sid AND x.seq='+alias+'.seq)'
const copyCache=new WeakMap()
function hasCopiedMessages(db,sid){
  // Most histories contain only system rewrites, prunes and compact
  // checkpoints. Check new lineage once, not every historical replacement
  // on each ordinary search. Both source tables commit with the cursor.
  const top=sql(db,'SELECT max(seq) n FROM replacement_sources WHERE sid=?').get(sid).n
  if(top==null)return false
  let cache=copyCache.get(db);if(!cache){cache=new Map();copyCache.set(db,cache)}
  const prev=cache.get(sid)
  if(prev&&top>=prev.top&&(prev.yes||top===prev.top))return prev.yes
  const yes=!!sql(db,"SELECT 1 FROM replacement_sources x CROSS JOIN history h ON h.sid=x.sid AND h.seq=x.seq WHERE x.sid=? AND x.seq>? AND h.role IN ('user','assistant') LIMIT 1").get(sid,prev&&prev.top<top?prev.top:-1)
  if(cache.size>=64)cache.delete(cache.keys().next().value)
  cache.set(sid,{top,yes});return yes
}
const citesReplacement=(db,sid,entry)=>[entry.request_ref,...(Array.isArray(entry.evidence)?entry.evidence:[])].some(
  seq=>int(seq)&&sql(db,'SELECT 1 FROM replacement_sources WHERE sid=? AND seq=?').get(sid,seq))
function snapshot(db,sid,extra={},mode='all',input={}) {
  const s=state(db,sid),where=['h.sid=?'],params=[sid];let prefix='',source=from,headArgs=[]
  const copies=hasCopiedMessages(db,sid),orig=copies?' AND '+originalRow('history'):''
  if(copies)where.push(originalRow('h'))
  if(int(extra.throughSeq)){where.push('h.seq<=?');params.push(extra.throughSeq)}
  if(mode==='append'){
    // No need to load unrelated command output just to validate one ledger
    // entry. Keep explicit references, the latest person and actual relay,
    // bounded file candidates when needed, and the final source watermark.
    const ids=[input.request_ref,...(Array.isArray(input.evidence)?input.evidence:[])].filter(int).slice(0,101)
    const sets=["SELECT max(seq) FROM history INDEXED BY history_role WHERE sid=? AND role='user' AND person=1"+orig,
      "SELECT max(seq) FROM history INDEXED BY history_role WHERE sid=? AND role='user' AND person=0 AND origin IN ("+RELAY_ORIGIN_NAMES.map(()=>'?').join(',')+")"+orig,
      // Legacy unclassified rows may only be attributable by their original
      // coordinator wrapper; retain those exceptional candidates for isRelay.
      "SELECT seq FROM history INDEXED BY history_role WHERE sid=? AND role='user' AND person=0 AND origin='unclassified' AND door=''",
      "SELECT max(seq) FROM history WHERE sid=?"+orig]
    headArgs=[sid,sid,...RELAY_ORIGIN_NAMES,sid,sid]
    if(Array.isArray(input.anchors)&&input.anchors.length){
      sets.push("SELECT seq FROM history INDEXED BY history_tool WHERE sid=? AND tool IN ('read','write','edit','glob','grep','apply_patch','str_replace_editor')");headArgs.push(sid)
    }
    if(ids.length){sets.push('SELECT seq FROM history WHERE sid=? AND seq IN ('+ids.map(()=>'?').join(',')+')');headArgs.push(sid,...ids)}
    prefix='WITH selected(seq) AS MATERIALIZED ('+sets.join(' UNION ')+') '
    source='selected i CROSS JOIN history h ON h.sid=? AND h.seq=i.seq LEFT JOIN details d ON d.sid=h.sid AND d.seq=h.seq'
    headArgs.push(sid)
  } else if(mode==='home')where.push("h.role IN ('user','assistant')")
  else if(mode==='ledger')where.push('0')
  // File read contents are fetched on demand by the renderer, not embedded in
  // every in-memory snapshot. Assistant text gets a bounded preview; user
  // requests are retained in full for deterministic decision extraction.
  const query=sql(db,prefix+`SELECT h.seq,h.ts,h.win,h.role,h.person,h.origin,h.door,h.tool,h.path,h.err,h.callid,
    d.transport,d.parentcall,d.rootcall,d.subcall,
    CASE WHEN h.tool='run_code' THEN COALESCE((SELECT n.startseq FROM native_occurrence n WHERE n.sid=h.sid AND n.resultseq=h.seq LIMIT 1),
        (SELECT n.seq FROM native_call n WHERE n.sid=h.sid AND n.callid=h.callid AND n.seq<h.seq)) END nativeStart,
    CASE WHEN d.transport IN ('ptc','ptc-start','ptc-unsettled') THEN COALESCE(
      (SELECT p.rootstart FROM ptc_occurrence p WHERE p.sid=h.sid AND p.startseq=h.seq),
      (SELECT p.rootstart FROM ptc_occurrence p WHERE p.sid=h.sid AND p.settledseq=h.seq LIMIT 1)) END ptcRootStart,
    CASE WHEN h.tool='run_code' AND h.err=0 AND EXISTS(SELECT 1 FROM ptc_occurrence p WHERE p.sid=h.sid AND p.rootstart=COALESCE((SELECT n.startseq FROM native_occurrence n WHERE n.sid=h.sid AND n.resultseq=h.seq LIMIT 1),
        (SELECT n.seq FROM native_call n WHERE n.sid=h.sid AND n.callid=h.callid AND n.seq<h.seq)) AND p.settledseq IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM ptc_occurrence p WHERE p.sid=h.sid AND p.rootstart=COALESCE((SELECT n.startseq FROM native_occurrence n WHERE n.sid=h.sid AND n.resultseq=h.seq LIMIT 1),
        (SELECT n.seq FROM native_call n WHERE n.sid=h.sid AND n.callid=h.callid AND n.seq<h.seq)) AND p.settledseq IS NULL) THEN 1 ELSE 0 END container,
    CASE WHEN h.role='assistant' THEN (SELECT meta FROM field_sizes WHERE sid=h.sid AND seq=h.seq) END aMeta,
    CASE WHEN h.role='user' THEN COALESCE((SELECT bytes FROM field_utf16 WHERE sid=h.sid AND seq=h.seq AND field='text'),h.body) WHEN h.role='assistant' THEN substr(h.body,1,2401) ELSE substr(h.body,1,300) END body,
    CASE WHEN h.tool IN ('read','write','edit','glob','grep','apply_patch','str_replace_editor') THEN substr(h.args,1,32768) ELSE substr(h.args,1,300) END args,
    substr(h.args,1,300) input FROM ${source} WHERE ${where.join(' AND ')} ORDER BY h.seq`)
  // Keep a hard envelope at every session size. A handful of huge human
  // inputs or many long ledger entries can exceed it without 250k events.
  // Iterate to avoid first materializing two complete arrays on the heap.
  let estimated=0
  const weigh=bytes=>{if((estimated+=bytes)>320*1024*1024)throw Error('历史或账本快照超过安全内存预算；未换窗，全部来源保留，请按历史编号或 #L 编号分页读取')}
  const h=[],l=[]
  const proofIds=new Set(mode==='append'&&input.status==='done'&&Array.isArray(input.evidence)?input.evidence:[])
  let lastAssistant,questionReadBudget=8*1024*1024
  for(const raw of query.iterate(...headArgs,...params)){
    const row=rowShape(raw)
    if(proofIds.has(row.seq)&&row.role==='tool'&&commandProofTool(row.tool)){
      // Ordinary snapshots only hold the first 300 characters of tool
      // output. Recover the actual bounded terminal status, even past NUL
      // or supplementary characters; never infer a clean exit from a head.
      const size=fieldMeta(db,sid,row.seq,'text')
      if(!size)throw Error('命令记录缺少已核验的结果长度 #'+row.seq)
      row.commandProofTail=page(db,sid,row.seq,'text',Math.max(0,size.n16-commandProofTailChars),commandProofTailChars).value
    }
    if(row.role==='assistant'){
      const m=raw.aMeta&&JSON.parse(raw.aMeta).text
      if(!m)throw Error('助手消息缺少已核验的长度 #'+row.seq)
      const n=m[0]
      if(n>2400){
        const head=page(db,sid,row.seq,'text',0,1200).value
        let tail=page(db,sid,row.seq,'text',n-1200,1200).value
        if(/^[\uDC00-\uDFFF]/.test(tail))tail=tail.slice(1)
        row.text=head+'\n……（中间省略，用 ctx_history 读 #'+row.seq+'）……\n'+tail
        row.dialogueTruncated=true
      }else if(m[2]||row.text.length!==n)row.text=page(db,sid,row.seq,'text',0,2400).value
      if(!row.door&&spokenText(row))lastAssistant={row,n}
    }else if(row.isPerson){
      // A bounded excerpt cannot establish the meaning of "yes": omitted
      // material may open a quote, close a fence or withdraw a question.
      // Inspect the full public message only for a short person's reply.
      if(row.isPerson&&row.text.length<=128&&lastAssistant?.row.dialogueTruncated&&
        lastAssistant.n<=32768&&lastAssistant.n<=questionReadBudget){
        const a=lastAssistant.row,meta=fieldMeta(db,sid,a.seq,'text')
        a.dialoguePrompt=core.hasReplyPrompt(fieldValue(db,sid,a.seq,fieldMap.text,'text',meta))
        questionReadBudget-=lastAssistant.n
      }
      lastAssistant=undefined
    }
    weigh(640+2*((row.text?.length??0)+(row.args?.length??0)+(row.input?.length??0)+(row.path?.length??0)+(row.callId?.length??0)))
    h.push(row)
  }
  let ledgerRows=0
  for(const r of sql(db,'SELECT entry FROM ledger WHERE sid=? ORDER BY num').iterate(sid)){
    ++ledgerRows
    weigh(320+r.entry.length*4);const entry=JSON.parse(r.entry)
    // Only exact #L inspection reads a legacy entry that cites a
    // replacement. No ordinary view, coverage check or later task update
    // should take its claims as verified. Never renumber its durable id.
    if(copies&&citesReplacement(db,sid,entry))continue
    l.push(entry)
  }
  const revoked=[...sql(db,'SELECT seq FROM revocations WHERE sid=?').all(sid).map(r=>r.seq),...sql(db,'SELECT id FROM decision_revoked d WHERE sid=?'+(copies?' AND NOT EXISTS(SELECT 1 FROM replacement_sources x WHERE x.sid=d.sid AND x.seq=d.correction)':'')).all(sid).map(r=>r.id)]
  const visibleIds=new Set(h.map(r=>r.seq));let remaining=24*1024*1024
  const readHistory=async(row,{field='text',maxChars=8*1024*1024}={})=>{
    const col=Object.hasOwn(fieldMap,field)?fieldMap[field]:null
    if(!col||!int(row?.seq)||!visibleIds.has(row.seq))return null
    const m=fieldMeta(db,sid,row.seq,field)
    if(!m || m.n16>Math.min(maxChars,remaining,8*1024*1024))return null
    const value=fieldValue(db,sid,row.seq,col,field,m);if(typeof value!=='string')return null;remaining-=value.length;return value
  }
  return {...extra,ledger:l,history:h,window:s.win,revoked,readHistory,copies,ledgerRows}
}
function page(db,sid,seq,field,start,limit) {
  const col=fieldMap[field], m=fieldMeta(db,sid,seq,field)
  if(!m)throw Error('本会话没有可读的历史 #'+seq)
  if(!int(start)||start>m.n16)throw Error('offset 超出本条字段的范围')
  let v,offset
  if(m.unpaired||m.binary){
    const row=sql(db,'SELECT substr(bytes,?,?) bytes FROM field_utf16 WHERE sid=? AND seq=? AND field=?').get(start*2+1,(limit+2)*2,sid,seq,field)
    if(!row)throw Error('精确 UTF-16 字段缺失 #'+seq)
    v=Buffer.from(row.bytes).toString('utf16le');offset=0
  }
  else if(m.alias||m.nul||m.n16<=8192){v=fieldValue(db,sid,seq,col,field,m);offset=start}
  else {
    const mark=sql(db,'SELECT pos16,cp FROM field_mark WHERE sid=? AND seq=? AND field=? AND pos16<=? ORDER BY pos16 DESC LIMIT 1').get(sid,seq,field,start)
    const hasMarks=mark||sql(db,'SELECT 1 FROM field_mark WHERE sid=? AND seq=? AND field=? LIMIT 1').get(sid,seq,field)
    const origin=mark??(hasMarks?{pos16:0,cp:0}:{pos16:start,cp:start})
    offset=start-origin.pos16
    v=sql(db,'SELECT substr('+col+',?,?) AS val FROM '+from+' WHERE h.sid=? AND h.seq=?').get(origin.cp+1,offset+limit+2,sid,seq)?.val
  }
  if(typeof v!=='string')throw Error('历史字段缺失 #'+seq)
  let end=Math.min(v.length,offset+limit)
  if(end>offset&&start+end-offset<m.n16&&/[\uD800-\uDBFF]/.test(v[end-1])&&/[\uDC00-\uDFFF]/.test(v[end]??''))end=end===offset+1?end+1:end-1
  return {value:v.slice(offset,end),end:start+end-offset,total:m.n16}
}
async function selectedCutoff(db,sid,selected,earliest=false){
  // A later checkpoint/pruned node can precede an earlier unread raw node
  // on the surface. Traverse actual replacement lineage, ignoring adjacent
  // transaction bookkeeping seqs that are not history rows.
  const queue=[...selected],seen=new Set();let bound=earliest?Infinity:-1,tick=performance.now()
  const lineage=sql(db,'SELECT sources FROM replacement_sources WHERE sid=? AND seq=?')
  const raw=sql(db,'SELECT h.seq,d.transport FROM '+from+' WHERE h.sid=? AND h.seq=?')
  while(queue.length){
    const seq=queue.pop();if(!int(seq)||seen.has(seq))continue;seen.add(seq)
    const derived=lineage.get(sid,seq)
    if(derived){for(const p of JSON.parse(derived.sources))queue.push(p)}
    else {const row=raw.get(sid,seq);if(row&&row.transport!=='derived')bound=earliest?Math.min(bound,seq):Math.max(bound,seq)}
    if(performance.now()-tick>=12){await new Promise(r=>setImmediate(r));assertActive(db,sid);tick=performance.now()}
  }
  return bound
}
function assertVerifiedView(db,sid,verified){
  assertActive(db,sid)
  const current=state(db,sid)
  if(!current||!verified||verified.id!==sid||current.birth!==verified.birth||current.cursor!==verified.cursor||current.win!==verified.win)
    throw Error('宿主归档在读取期间已推进；请重试校验后再使用历史')
}
function unresolved(db,sid){
  return sql(db,'SELECT name,startseq FROM ptc_occurrence WHERE sid=? AND settledseq IS NULL AND closedseq IS NULL ORDER BY startseq').all(sid).filter(r=>!ownTool(r.name))
}
// Single-statement witness for all session-specific mutable inputs. Source
// history and ledger rows are append-only; every legitimate update advances
// cursor, ledger/revocation counts or the failure barrier atomically.
export function handoffRevision(db,sid){
  assertActive(db,sid)
  const r=sql(db,`SELECT s.birth,s.cursor,s.win,s.step,s.barrier,s.issue,
      (SELECT cursor FROM v2_state WHERE sid=s.id) verified,
      (SELECT min(i.cursor,f.cursor) FROM image_index_cursor i JOIN image_forward_cursor f USING(sid) WHERE i.sid=s.id) imageVerified,
      (SELECT hex(hash) FROM event_hash WHERE sid=s.id AND seq=s.cursor-1) tail,
      (SELECT COALESCE(MAX(num),0) FROM ledger WHERE sid=s.id) ledgerTop,
      (SELECT count(*) FROM ledger WHERE sid=s.id) entries,
      (SELECT count(*) FROM revocations WHERE sid=s.id) revokedLegacy,
      (SELECT count(*) FROM decision_revoked WHERE sid=s.id) revoked,
      (SELECT count(*) FROM ptc_occurrence WHERE sid=s.id AND closedseq IS NOT NULL) uncertain,
      (SELECT COALESCE(MAX(seq),-1) FROM replacement_sources WHERE sid=s.id) replacement,
      COALESCE((SELECT enabled FROM session_fallback WHERE sid=s.id),0) fallbackEnabled,
      COALESCE((SELECT epoch FROM fallback_epoch WHERE sid=s.id),0) fallbackEpoch
    FROM sessions s WHERE s.id=?`).get(sid)
  if(!r||r.verified!==r.cursor||r.imageVerified!==r.cursor||(r.cursor>0&&!r.tail))throw Error('归档版本未完成校验；保留上下文')
  return r
}
// A ledger entry can be written after the selected suffix without depending
// on new work (the assistant may be calling our bookkeeping tool itself).
// Stop at the first subsequent substantive observation, NOT merely the next
// human message. Refuse unknown shapes rather than claiming their provenance.
async function nextRetainedWork(db,sid,cutoff,copies){
  const names=['ctx_ledger_append','ctx_ledger_read','ctx_history','ctx_context','ctx_decision_revoke','ctx_image']
  const marks=names.map(()=>'?').join(',')
  const query=sql(db,`SELECT seq,role,CASE WHEN role='assistant' AND substr(body,1,10)='[tool-call' THEN substr(raw,1,32769) END raw
    FROM history WHERE sid=? AND seq>? ${copies?' AND '+originalRow('history'):''} AND NOT (role='tool' AND tool IN (${marks})) ORDER BY seq LIMIT 32`)
  let at=cutoff
  for(;;){
    const rows=query.all(sid,at,...names)
    for(const r of rows){
      if(r.role!=='assistant'||!r.raw||r.raw.length>32768)return r.seq
      let parts;try{parts=JSON.parse(r.raw)}catch{return r.seq}
      if(!Array.isArray(parts)||!parts.length||!parts.every(b=>{
        if(b?.type!=='tool-call'||typeof b.id!=='string'||typeof b.arguments!=='string')return false
        if(ownTool(b.name))return true
        if(b.name!=='run_code'||typeof b.id!=='string')return false
        // A PTC bookkeeping request does not add an observation in itself.
        // Require the exact next invocation in the SAME step, with a known
        // child and no non-bookkeeping child. Its eventual public root
        // RESULT, which may contain arbitrary program output, is never exempt.
        const root=sql(db,'SELECT startseq FROM native_occurrence WHERE sid=? AND callid=? AND step<=? AND startseq>? ORDER BY startseq LIMIT 1').get(sid,b.id,r.seq,r.seq)
        if(!root)return false
        const {total,others}=sql(db,`SELECT count(*) total,count(*) FILTER (WHERE name NOT IN (${marks})) others FROM ptc_occurrence WHERE sid=? AND rootstart=?`).get(...names,sid,root.startseq)
        return total>0&&others===0
      }))return r.seq
      at=r.seq
    }
    if(rows.length<32)return undefined
    await new Promise(r=>setImmediate(r));assertActive(db,sid)
  }
}
export async function renderInDb(db,sid,option={}){
  const s=state(db,sid);assertActive(db,sid)
  if(!s||s.issue)throw Error(s?.issue??'会话归档不存在')
  if(s.barrier===s.step)throw Error('最近一批记账失败；等下一次模型请求并补记后重试')
  const pending=unresolved(db,sid);if(pending.length)throw Error('PTC 仍有未结算的操作，拒绝换窗：'+pending.map(p=>p.name+' #'+p.startseq).slice(0,6).join('、'))
  const cutoff=option.cutoff
  if(s.cursor>=250000){
    const upper=int(cutoff)?cutoff:s.cursor-1
    const estimate=sql(db,`SELECT count(*) n,COALESCE(SUM(
      CASE WHEN h.role='user' THEN COALESCE(json_extract(f.meta,'$.text[0]'),0)
      WHEN h.role='assistant' THEN min(COALESCE(json_extract(f.meta,'$.text[0]'),0),2400)
      ELSE min(COALESCE(json_extract(f.meta,'$.text[0]'),0),300) END+
      CASE WHEN h.tool IN ('read','write','edit','glob','grep','apply_patch','str_replace_editor')
      THEN min(COALESCE(json_extract(f.meta,'$.input[0]'),0),32768)
      ELSE min(COALESCE(json_extract(f.meta,'$.input[0]'),0),300) END+
      min(COALESCE(json_extract(f.meta,'$.input[0]'),0),300)),0) chars
      FROM history h JOIN field_sizes f ON f.sid=h.sid AND f.seq=h.seq WHERE h.sid=? AND h.seq<=?`).get(sid,upper)
    if(estimate.n*640+estimate.chars*2>320*1024*1024)
      throw Error('历史交接预览预计超过安全内存预算；未换窗，全部原文和账本仍可按编号/窗口分页检索（不自动截断原文）')
  }
  const snap=snapshot(db,sid,{cwd:option.cwd,localFiles:false,budget:option.budget,agents:option.agents,
    isMidTurn:option.isMidTurn,throughSeq:cutoff,emergency:option.emergency===true})
  const images=imagePage(db,sid,s,{cutoff:cutoff??s.cursor-1,limit:12})
  snap.images={items:images.items,total:images.total}
  // A ledger after the selected assistant message is valid if there was no
  // retained later human request. Its tool completion itself may be retained.
  if(int(cutoff)){
    const next=option.hasRetained?await nextRetainedWork(db,sid,cutoff,snap.copies):sql(db,"SELECT seq FROM history INDEXED BY history_role WHERE sid=? AND role='user' AND seq>?"+(snap.copies?' AND '+originalRow('history'):'')+' ORDER BY seq LIMIT 1').get(sid,cutoff)?.seq
    snap.throughSeq=next==null?undefined:next-1
    if(option.hasRetained){
      // Keep a bookkeeping timestamp after the cut, not *evidence* or a
      // request reference taken from an occurrence outside the selected cut.
      snap.ledger=snap.ledger.filter(e=>int(e.through)&&(!int(e.request_ref)||e.request_ref<=cutoff)&&
        (!Array.isArray(e.evidence)||e.evidence.every(id=>int(id)&&id<=cutoff)))
    }
    if(next!=null){
      // A retained newer prompt (human, relay or host background) and its
      // derived ledger must not be injected into an earlier checkpoint.
      // Coverage alone is not enough: the renderer uses this same ledger.
      // Legacy entries lacking a through witness remain in ctx_ledger_read;
      // they cannot authorize or populate this ambiguous partial handoff.
      snap.ledger=snap.ledger.filter(e=>int(e.through)&&e.through<next&&
        (!int(e.request_ref)||e.request_ref<next)&&(!Array.isArray(e.evidence)||e.evidence.every(id=>int(id)&&id<next)))
    }
  }
  const c=coverage(snap),strict=['model','model-request','manual','user'].includes(option.trigger)
  const stale=!c.fresh||c.steps>(strict?5:25)||(strict&&c.unbookedWrites.length>0)
  if(option.requireStale===true&&!stale)throw Error('账本已更新，请重试正常模板；不需要调用摘要模型')
  if(!option.emergency&&stale)throw Object.assign(Error('账本未覆盖当前工作：当前窗口最近用户请求之后须有效记账；未记账工具 '+c.steps+' 条，未记账写操作 '+c.unbookedWrites.length+' 项。未批准无摘要换窗。'),{code:'CTX_MOD_LEDGER_STALE'})
  const out=await buildHandoff(snap);assertActive(db,sid);return out
}
export async function searchInDb(db,sid,s,input,opts={}){
  assertVerifiedView(db,sid,s);opts.signal?.throwIfAborted()
      const clauses=['h.sid=?'],args=[sid],searchFields=['text','input','path','error']
      // For ordinary needles normalizing a lone surrogate to U+FFFD cannot
      // affect matches or offsets. Only ambiguous needles require the exact
      // archived UTF16 blob (SQLite TEXT cannot represent the distinction).
      const exactCol=(f,needle)=>needle&&(!needle.isWellFormed()||needle.includes('\uFFFD'))
        ? `coalesce((SELECT bytes FROM field_utf16 WHERE sid=h.sid AND seq=h.seq AND field='${f}'),${fieldMap[f]})`:fieldMap[f]
      const posExpr=f=>'ctx_literal_pos('+exactCol(f,input.query)+',?)'
      const needle=input.query?searchParam(fold(input.query)):null
      if(input.query){
        const fallback='('+searchFields.map(f=>posExpr(f)+'>0').join(' OR ')+')'
        if(typeof needle==='string'&&!needle.includes('\uFFFD')){
          // A large native-fold-safe row can be rejected entirely inside
          // SQLite, without transcoding megabytes into JS for a miss.
          const native='('+searchFields.map(f=>'instr(lower('+fieldMap[f]+'),?)>0').join(' OR ')+')'
          clauses.push(`(CASE WHEN (SELECT sig=x'a5' FROM field_sizes WHERE sid=h.sid AND seq=h.seq) THEN ${native} ELSE ${fallback} END)`)
          args.push(...searchFields.map(()=>needle))
        }else clauses.push(fallback)
        args.push(...searchFields.map(()=>needle))
      }
      if(hasCopiedMessages(db,sid))clauses.push(originalRow('h'))
      for(const k of ['role','tool','door']) if(input[k]){clauses.push('h.'+k+'=?');args.push(input[k])}
      if(!input.door){clauses.push("(h.door IN ('','assistant-attempt',"+RELAY_ORIGIN_NAMES.map(()=>'?').join(',')+") OR d.transport='ptc-unsettled') AND COALESCE(d.transport,'')<>'derived'");args.push(...RELAY_ORIGIN_NAMES)}
      if(!input.tool)clauses.push("h.tool NOT IN ('ctx_history','ctx_context','ctx_ledger_read','ctx_ledger_append','ctx_decision_revoke','ctx_image')")
      if(input.path){clauses.push('ctx_path_contains('+exactCol('path',input.path)+',?)=1');args.push(searchParam(fold(input.path.replaceAll('\\','/'))))}
      if(input.beforeId!==undefined){if(!int(input.beforeId))throw Error('无效 beforeId');clauses.push('h.seq<?');args.push(input.beforeId)}
      const limit=cap(input.limit,20,100)
      const mask=searchMask(input.query),indexed=mask&&(sql(db,'SELECT cursor FROM field_index_cursor WHERE sid=?').get(sid)?.cursor??0)>=s.cursor
      // Keep newest-first semantics and a fixed high-water mark, but yield
      // between bounded scans so concurrent sessions / SSE can stay responsive.
      const lookup=async(range,vs)=>{
        const found=[],bounds=sql(db,'SELECT MIN(seq) lo,MAX(seq) hi FROM history h WHERE h.sid=? AND '+range).get(sid,...vs)
        let hi=Math.min(bounds.hi??-1,s.cursor-1,input.beforeId===undefined?Number.MAX_SAFE_INTEGER:input.beforeId-1),tick=performance.now()
        const statement=sql(db,"SELECT h.seq,h.win,h.role,h.tool,h.path,h.err,d.transport,substr(h.body,1,180) preview FROM "+from+" WHERE "+clauses.join(' AND ')+' AND '+range+' AND h.seq BETWEEN ? AND ? ORDER BY h.seq DESC LIMIT ?')
        while(hi>=(bounds.lo??0)&&found.length<=limit){
          const lo=Math.max(bounds.lo??0,hi-1023)
          if(indexed){
            const candidates=sql(db,'SELECT seq FROM field_sizes WHERE sid=? AND seq>=? AND seq<=? AND (sig IS NULL OR ctx_might_contain(sig,?)=1) ORDER BY seq DESC').all(sid,lo,hi,mask)
            if(candidates.length&&candidates.length<=128){
              // The Bloom mask can only reject impossible candidates. Even a
              // positive candidate must pass the original exact SQL search.
              const exact=sql(db,"SELECT h.seq,h.win,h.role,h.tool,h.path,h.err,d.transport,substr(h.body,1,180) preview FROM "+from+" WHERE "+clauses.join(' AND ')+' AND '+range+' AND h.seq IN ('+candidates.map(()=>'?').join(',')+') ORDER BY h.seq DESC LIMIT ?')
              found.push(...exact.all(...args,...vs,...candidates.map(r=>r.seq),limit+1-found.length))
            }else if(candidates.length)found.push(...statement.all(...args,...vs,lo,hi,limit+1-found.length))
          }else found.push(...statement.all(...args,...vs,lo,hi,limit+1-found.length))
          hi=lo-1
          if(performance.now()-tick>=12){await new Promise(r=>setImmediate(r));assertVerifiedView(db,sid,s);opts.signal?.throwIfAborted();tick=performance.now()}
        }
        return found
      }
      let rows,scope
      if(input.window!==undefined){if(!int(input.window)||input.window<1)throw Error('无效窗口编号');rows=await lookup('h.win=?',[input.window]);scope='窗口 '+input.window}
      else if(input.allWindows||input.beforeId!==undefined){rows=await lookup('1',[]);scope='全部窗口 1–'+s.win}
      else {
        const lo=Math.max(1,s.win-2);rows=await lookup('h.win>=?',[lo]);scope='窗口 '+lo+'–'+s.win
        if(!rows.length && lo>1){rows=await lookup('h.win<?',[lo]);scope='全部窗口 1–'+s.win}
        else if(lo>1)scope+='（可用 allWindows:true 搜索全部）'
      }
      const more=rows.length>limit;rows=rows.slice(0,limit)
      const hit=sql(db,'SELECT '+searchFields.map(f=>posExpr(f)+' AS '+f).join(',')+' FROM '+from+' WHERE h.sid=? AND h.seq=?')
      const lines=rows.map(r=>{
        let detail=r.preview,where=''
        if(input.query){
          const found=hit.get(...searchFields.map(()=>needle),sid,r.seq),f=searchFields.find(f=>found[f]>0)
          if(f){const pos=found[f]-1,start=Math.max(0,pos-50)
            detail=page(db,sid,r.seq,f,start,Math.min(360,Math.max(180,input.query.length+80))).value
            where=' · '+f+' offset='+pos}
        }
        return '#'+r.seq+' w'+r.win+' '+r.role+(r.tool?' '+r.tool:'')+(r.err||r.transport==='ptc-unsettled'?' [错误/未确认]':'')+' '+r.path+where+' '+detail.replace(/\s+/g,' ')
      })
      assertVerifiedView(db,sid,s);opts.signal?.throwIfAborted();return scope+'：'+(lines.length?'\n'+lines.join('\n')+(more?'\n更多：beforeId='+rows.at(-1).seq+'；allWindows:true':''):'无匹配')
}
export function createRuntime(root) {
  let db
  const locked=new Map(),bad=new Map(),live=new Map(),deleting=new Set(),countCache=new Map()
  const store=()=>{if(db){assertStoreIdentity(db);return db}return db=openStore(root??defaultRoot())}
  async function serial(s,f) {
    const k=key(s),birth=s.header?.createdAt
    const check=()=>{if(deleting.has(k))throw deletedSessionError();if(s.id!==k||s.header?.createdAt!==birth)throw sessionIdentityError()}
    const old=locked.get(k)??Promise.resolve(),job=old.catch(()=>{}).then(async()=>{check();const v=await f(store(),k);check();return v})
    locked.set(k,job)
    try{return await job}finally{if(locked.get(k)===job)locked.delete(k)}
  }
  function writeAudit(sid,e,session){
    if(typeof e.attempt!=='string'||!e.attempt||!e.phase)throw Error('日志缺少 attempt/phase')
    const db=store()
    return tx(db,()=>{
      if(deleting.has(sid))throw deletedSessionError()
      if(session)sessionBinding(db,sid,session.header?.createdAt,true);else assertActive(db,sid)
      if(terminal.has(e.phase)){
        const prior=sql(db,'SELECT a.event FROM audit_final f JOIN audit a ON a.id=f.id WHERE f.sid=? AND f.attempt=?').get(sid,e.attempt)
        if(prior)return JSON.parse(prior.event)
      }
      if(e.phase==='success'&&e.hostCompactionId&&!committed(db,sid,e.hostCompactionId))throw Error('不能报告未核实的宿主压缩成功')
      const at=Date.now(),rec={...e,timestamp:at}
      const {lastInsertRowid}=sql(db,'INSERT INTO audit(sid,stamp,event) VALUES(?,?,?)').run(sid,at,JSON.stringify(rec))
      if(terminal.has(e.phase))sql(db,'INSERT INTO audit_final VALUES(?,?,?)').run(sid,e.attempt,lastInsertRowid)
      if(e.retryBackoff!==undefined&&['failure','fallback'].includes(e.phase)){
        const b=e.retryBackoff
        if(typeof b?.key!=='string'||!/^([a-f0-9]{64})$/.test(b.key)||!int(b.count)||b.count<1||b.count>20||!int(b.until))
          throw Error('无效持久回退冷却记录')
        const prior=sql(db,'SELECT count,until FROM retry_backoff WHERE sid=? AND key=?').get(sid,b.key)
        if(e.phase==='fallback'&&prior?.until>at)throw Error('同一付费回退正在冷却；未开始额外摘要')
        if(!prior||prior.count<=b.count)sql(db,'INSERT INTO retry_backoff VALUES (?,?,?,?,?) ON CONFLICT(sid,key) DO UPDATE SET count=excluded.count,until=excluded.until,stamp=excluded.stamp').run(sid,b.key,b.count,b.until,at)
        sql(db,'DELETE FROM retry_backoff WHERE sid=? AND key NOT IN (SELECT key FROM retry_backoff WHERE sid=? ORDER BY stamp DESC LIMIT 32)').run(sid,sid)
      }
      return rec
    })
  }
  function recover(db,sid) {
    const opened=sql(db,`SELECT event FROM audit a WHERE sid=? AND json_extract(event,'$.phase')='start'
      AND NOT EXISTS(SELECT 1 FROM audit_final b WHERE b.sid=a.sid AND b.attempt=json_extract(a.event,'$.attempt')) ORDER BY id DESC LIMIT 64`).all(sid)
    for(const row of opened) {
      const o=JSON.parse(row.event)
      if(liveAudits.has(guid(db,sid,o.attempt)))continue
      if(o.pid===process.pid&&o.thread!==undefined&&o.thread!==threadId)continue
      if(o.pid&&o.pid!==process.pid){try{process.kill(o.pid,0);continue}catch(e){if(e.code!=='ESRCH')continue}}
      const linked=sql(db,"SELECT event FROM audit WHERE sid=? AND json_extract(event,'$.attempt')=? AND json_extract(event,'$.phase')='host-start' ORDER BY id DESC LIMIT 1").get(sid,o.attempt)
      const exact=linked?JSON.parse(linked.event).hostCompactionId:o.hostCompactionId
      // The next event may belong to another compactor. A matching cursor
      // alone never links a successful host transaction to this attempt.
      const h=typeof exact==='string'?committed(db,sid,exact):null
      writeAudit(sid,{attempt:o.attempt,phase:h?'recovered':'interrupted',trigger:o.trigger,
        before:o.before??null,after:null,hostCompactionId:h?h.hostid:undefined,
        reason:h?'宿主日志证实上次检查点已提交；没有伪造压缩后的占用测量。':'上次执行缺少已提交的完整宿主事务；未重放或覆盖任何消息。'})
    }
  }
  async function durableProject(db,session,opts={}){
    const id=key(session),birth=session.header?.createdAt
    const check=()=>{opts.signal?.throwIfAborted();if(session.id!==id||session.header?.createdAt!==birth)throw sessionIdentityError()}
    check();const max=typeof opts.flush==='function'?await opts.flush():opts.maxSeq;check()
    const projected=await project(db,session,max,{signal:opts.signal});check();return projected
  }
  async function settleEarlier(db,sid,session,opts,verified){
    // PTC resolves program values before appending settlement log sidework.
    // Wait a bounded time for preceding nested operations, never wait for this
    // ledger invocation's own completion (it cannot finish until we return).
    const deadline=Date.now()+1500
    for(;;){
      opts.signal?.throwIfAborted()
      const pending=unresolved(db,sid)
      if(!pending.length)return verified
      if(Date.now()>=deadline)throw Error('PTC 调度尚未可靠结算：'+pending.map(p=>p.name+' #'+p.startseq).slice(0,6).join('、')+'；在下次模型步骤补记')
      await new Promise(r=>setTimeout(r,25));verified=await durableProject(db,session,opts)
    }
  }
  const api={
    close(){db?.close();db=undefined;bad.clear();countCache.clear();for(const k of live.keys())liveAudits.delete(k);live.clear()},
    sync(session,opts={}){return serial(session,async(db,sid)=>{const s=await durableProject(db,session,opts);recover(db,sid);assertVerifiedView(db,sid,s);return {window:s.win,cursor:s.cursor,issue:s.issue??null,unresolved:unresolved(db,sid).length}})},
    taskCounts(session,opts={}){return serial(session,async(db,sid)=>{
      const s=await durableProject(db,session,opts);assertVerifiedView(db,sid,s)
      const top=sql(db,'SELECT coalesce(max(num),0) top FROM ledger WHERE sid=?').get(sid).top
      let cached=countCache.get(sid)
      if(!cached||cached.top!==top||cached.birth!==s.birth){
        // Compute from one stable ledger prefix. The CTE retains only latest
        // entry numbers, not task text, anchors, command output or evidence.
        const copies=hasCopiedMessages(db,sid)
        const {n}=sql(db,`WITH latest AS (SELECT max(num) num FROM ledger l0
          WHERE sid=? AND num<=? ${copies?`AND NOT EXISTS(SELECT 1 FROM replacement_sources x WHERE x.sid=l0.sid AND x.seq=json_extract(l0.entry,'$.request_ref'))
          AND NOT EXISTS(SELECT 1 FROM json_each(l0.entry,'$.evidence') e JOIN replacement_sources x ON x.sid=l0.sid AND x.seq=e.value)`:''} GROUP BY json_extract(entry,'$.task_id'))
          SELECT count(*) n FROM latest JOIN ledger l ON l.sid=? AND l.num=latest.num
          WHERE json_extract(l.entry,'$.status') IN ('in_progress','blocked')`).get(sid,top,sid)
        cached={top,birth:s.birth,n}
        if(countCache.size>=64)countCache.delete(countCache.keys().next().value)
        countCache.set(sid,cached)
      }
      assertVerifiedView(db,sid,s);opts.signal?.throwIfAborted();return {window:s.win,activeTasks:cached.n}
    })},
    confirm(session,hostId,opts={}){return serial(session,async(db,sid)=>{await durableProject(db,session,opts);const h=committed(db,sid,hostId);if(!h)throw Error('宿主压缩事务缺少完整提交证据：'+hostId);return h})},
    async removeSessions(ids){
      const archiveRoot=db?dirname(db.location()):root??defaultRoot()
      // Stage all confirmed-deleted host ids before waiting on SQLite. A crash
      // or a long reader cannot erase this deletion obligation.
      for(const sid of ids){deleting.add(sid);markPendingDeletion(archiveRoot,sid)}
      for(const sid of ids){
        const deadline=Date.now()+30000
        for(;;){try{eraseSession(store(),sid);clearPendingDeletion(archiveRoot,sid);break}catch(e){
          if(e.code!=='CTX_DB_BUSY'||Date.now()>=deadline)throw Error('插件副本待删除；已保存恢复标记，下次打开档案继续处理：'+reason(e),{cause:e})
          await new Promise(r=>setTimeout(r,75))
        }}
        deleting.delete(sid);bad.delete(sid);countCache.delete(sid);for(const [k,owner] of live)if(owner===sid){liveAudits.delete(k);live.delete(k)}
      }
    },
    deleteSession(sid){return api.removeSessions([sid])},
    getSettings(session){
      const db=store(),sid=session?key(session):null
      if(sid&&deleting.has(sid))throw deletedSessionError()
      const bound=sid&&sessionBinding(db,sid,session.header?.createdAt)
      const settings={thresholdRatio:sql(db,'SELECT ratio FROM prefs WHERE singleton=1').get()?.ratio??DEFAULT_THRESHOLD_RATIO,
        summaryFallback:!!bound&&sql(db,'SELECT enabled FROM session_fallback WHERE sid=?').get(sid)?.enabled===1}
      if(sid)assertActive(db,sid)
      return settings
    },
    setSettings(patch={},session) {
      const {thresholdRatio:r,summaryFallback:f,expectedThresholdRatio:er,expectedSummaryFallback:ef}=patch
      if(!Object.hasOwn(patch,'thresholdRatio')&&!Object.hasOwn(patch,'summaryFallback'))throw Error('没有可保存的设置')
      if(Object.hasOwn(patch,'thresholdRatio')&&(!Number.isFinite(r)||r<0.05||r>0.95))throw Error('阈值比例须为 0.05 至 0.95（含）')
      if(Object.hasOwn(patch,'summaryFallback')&&(typeof f!=='boolean'||!session))throw Error('summaryFallback 须为布尔值并明确所属会话')
      if(er!==undefined&&(!Number.isFinite(er)||er<.05||er>.95))throw Error('无效期望阈值')
      if(ef!==undefined&&(typeof ef!=='boolean'||!session))throw Error('无效期望回退状态')
      const db=store()
      return tx(db,()=>{
        if(session)sessionBinding(db,key(session),session.header?.createdAt,true)
        const old=api.getSettings(session)
        if((er!==undefined&&old.thresholdRatio!==er)||(ef!==undefined&&old.summaryFallback!==ef))throw Error('设置在另一客户端已改变，请刷新后重试')
        if(r!==undefined)sql(db,'INSERT INTO prefs VALUES (1,?) ON CONFLICT(singleton) DO UPDATE SET ratio=excluded.ratio').run(r)
        if(f!==undefined){const sid=key(session);assertActive(db,sid);sql(db,'INSERT INTO session_fallback VALUES (?,?) ON CONFLICT(sid) DO UPDATE SET enabled=excluded.enabled').run(sid,f?1:0)
          if(f!==old.summaryFallback)sql(db,'INSERT INTO fallback_epoch VALUES (?,1) ON CONFLICT(sid) DO UPDATE SET epoch=epoch+1').run(sid)
        }
        return api.getSettings(session)
      })
    },
    ledgerAppend(session,input,opts={}){return serial(session,async(db,sid)=>{
      let s=await durableProject(db,session,opts)
      try {
        if(Array.isArray(input?.evidence)&&input.evidence.length>100)throw Error('证据列表最多 100 项')
        s=await settleEarlier(db,sid,session,opts,s)
        for(let retry=0;retry<3;retry++){
          assertVerifiedView(db,sid,s);const cursor=s.cursor
          const snap=snapshot(db,sid,{cwd:opts.cwd??session.header?.cwd,localFiles:false},'append',input)
          const entry=await prepareEntry(input,snap);opts.signal?.throwIfAborted()
          const wrote=tx(db,()=>{
            opts.signal?.throwIfAborted();assertActive(db,sid)
            if(session.id!==sid||session.header?.createdAt!==s.birth)throw sessionIdentityError()
            const last=sql(db,'SELECT MAX(num) n FROM ledger WHERE sid=?').get(sid).n??0
            if(last!==snap.ledgerRows || state(db,sid).win!==snap.window||state(db,sid).cursor!==cursor)return false
            // The live host may append after this associated snapshot. Such
            // results keep larger seq IDs, and will be unbooked on next use.
            if(snap.copies)entry.seq=last+1 // a filtered legacy row still owns its old id
            sql(db,'INSERT INTO ledger VALUES (?,?,?)').run(sid,entry.seq,JSON.stringify(entry));return true
          })
          if(wrote){opts.signal?.throwIfAborted();return '已记账 #L'+entry.seq+' · '+entry.task_id+' · '+entry.status+'（窗口 '+entry.window+'）'}
        }
        throw Error('并发记账冲突，请重试')
      }catch(e){
        opts.signal?.throwIfAborted()
        if(['CTX_SESSION_IDENTITY_CHANGED','CTX_SESSION_DELETED','CTX_ARCHIVE_IDENTITY_CHANGED'].includes(e.code))throw e
        tx(db,()=>{sessionBinding(db,sid,session.header?.createdAt);sql(db,'UPDATE sessions SET barrier=? WHERE id=? AND step=?').run(s.step,sid,s.step)})
        bad.set(sid,s.step)
        throw Error('记账失败，本批压缩已暂停：'+reason(e),{cause:e})
      }
    })},
    revokeDecision(session,input,opts={}){return serial(session,async(db,sid)=>{
      const verified=await durableProject(db,session,opts);assertVerifiedView(db,sid,verified)
      if(typeof core.checkRevocation!=='function')throw Error('撤销决定须有用户明确更正')
      const snap=snapshot(db,sid,{},'home')
      const correctionSeq=input?.correctionSeq??input?.correction_seq
      const id=core.checkRevocation(snap,{...input,correctionSeq})
      if(typeof id!=='string'||!id)throw Error('撤销决定失败')
      opts.signal?.throwIfAborted();tx(db,()=>{opts.signal?.throwIfAborted();assertVerifiedView(db,sid,verified);sql(db,'INSERT INTO decision_revoked VALUES(?,?,?,?)').run(sid,id,Date.now(),correctionSeq)})
      opts.signal?.throwIfAborted();return '决定 '+id+' 已从后续交接撤下；原文未删除。'
    })},
    ledgerRead(session,input={},opts={}) {return serial(session,async(db,sid)=>{
      const verified=await durableProject(db,session,opts);assertVerifiedView(db,sid,verified)
      const decisionView=input.view==='decisions'
      const seq=!decisionView&&typeof input.query==='string'?/^#?l(\d+)$/i.exec(input.query.trim()):null
      let result
      if(seq){const r=sql(db,'SELECT entry FROM ledger WHERE sid=? AND num=?').get(sid,Number(seq[1]));result=readLedger({ledger:r?[JSON.parse(r.entry)]:[],history:[],window:verified.win},input)}
      else {
        // Decision filtering (even by ID) needs the same verified human and
        // assistant sources as the unfiltered page, not just ledger records.
        const mode=decisionView||(!input.query&&(!input.view||input.view==='home'))?'home':'ledger'
        result=readLedger(snapshot(db,sid,{},mode),input)
      }
      assertVerifiedView(db,sid,verified);opts.signal?.throwIfAborted();return result
    })},
    history(session,input={},opts={}) {return serial(session,async(db,sid)=>{
      const s=await durableProject(db,session,opts);assertVerifiedView(db,sid,s)
      if(input.action==='read'){
        const field=input.field??'text'
        if(!Object.hasOwn(fieldMap,field)||!int(input.id))throw Error('read 需要 id 和有效 field: text/input/raw/error/path')
        if(input.id>=s.cursor)throw Error('本会话历史编号尚未得到宿主校验 #'+input.id)
        const start=input.offset??0,part=page(db,sid,input.id,field,start,cap(input.limit,4000,8192));assertVerifiedView(db,sid,s);opts.signal?.throwIfAborted()
        const derived=sql(db,'SELECT 1 FROM replacement_sources WHERE sid=? AND seq=?').get(sid,input.id)
        return '#'+input.id+' '+field+(derived?'（宿主派生替换，非原始发言或执行证据）':'')+' ['+start+','+part.end+')/'+part.total+(part.end<part.total?'；下一页 offset='+part.end:'；完')+'\n'+part.value
      }
      if(input.action!=='search')throw Error('action 必须为 search 或 read')
      const heavy=input.query&&sql(db,'SELECT long_field FROM field_index_cursor WHERE sid=?').get(sid)?.long_field===1
      let out
      if(heavy){
        const {runSearchWorker}=await import('./performance/dispatch.js')
        out=await runSearchWorker({file:db.location(),sid,birth:s.birth,cursor:s.cursor,input,signal:opts.signal})
      }else out=await searchInDb(db,sid,s,input,opts)
      assertVerifiedView(db,sid,s);opts.signal?.throwIfAborted();return out
    })},
    // No file index or file bytes. A scoped synchronous presenter receives
    // only the original, re-fingerprinted human upload, never caller data.
    fileHandle(session,id,index,present,opts={}){return serial(session,async(db,sid)=>{
      if(!int(id)||!exactImageIndex(index)||typeof present!=='function')throw Error('file_handle needs an original human event id and one-based file index')
      const s=await durableProject(db,session,opts)
      const check=()=>{
        assertVerifiedView(db,sid,s);opts.signal?.throwIfAborted()
        if(session.id!==sid||session.header?.createdAt!==s.birth||session.seq<s.cursor)throw sessionIdentityError()
      }
      check()
      if(id>=s.cursor)throw Error('file_handle: no verified original upload at that event')
      const ev=await hostRead((a,b)=>session.readEvents(a,b),id,id+1,opts.signal)
      check()
      if(!Array.isArray(ev)||ev.length!==1||ev[0]?.seq!==id)throw Error('file_handle: original event unavailable')
      const event=ev[0],weight=estimateEvent(event,SINGLE)
      if(weight>=SINGLE)throw Error('file_handle: original event too large')
      let r
      if(weight>=CHUNK){
        const v=await runImageVerifyWorker({file:db.location(),sid,birth:s.birth,event,index,signal:opts.signal,kind:'file'})
        check()
        if(v.hash!==sql(db,'SELECT hex(hash) hash FROM event_hash WHERE sid=? AND seq=?').get(sid,id)?.hash)throw Error('file_handle: original event changed')
        r=v.ref
      }else{
        verifyHash(db,sid,event);r=eventFileRef(event,index)
      }
      if(!r)throw Error('file_handle: no valid original human file upload at this index')
      const out=present(structuredClone(r))
      check()
      if(typeof out!=='string'||!out.trim())throw Error('file_handle: Host did not return a file handle')
      return 'Original human upload #'+id+', file '+index+' (historical evidence only). Host handle; existence and contents not checked.\n'+out
    })},
    images(session,input={},opts={}) {return serial(session,async(db,sid)=>{
      const {action,id,index,beforeId,beforeIndex,limit,role}=input
      if(action!=='list'&&action!=='get')throw Error('图片 action 必须为 list 或 get')
      if(action==='get'&&(!int(id)||!exactImageIndex(index)))throw Error('读取图片需要原始事件 id 和 1 起始图片 index')
      if(action==='list'){
        if(role!==undefined&&!imageRole(role))throw Error('无效历史图片 role')
        if(beforeId!==undefined&&!int(beforeId)||beforeIndex!==undefined&&(!int(beforeId)||!exactImageIndex(beforeIndex)))throw Error('无效历史图片分页游标')
      }
      const s=await durableProject(db,session,opts);assertVerifiedView(db,sid,s)
      if(action==='get'&&id>=s.cursor)throw Error('图片事件不在本次宿主持久化边界内')
      const out=action==='list'?imagePage(db,sid,s,{role,beforeId,beforeIndex,limit})
        :await verifiedImage(db,session,sid,id,index,s.birth,opts.signal)
      assertVerifiedView(db,sid,s);opts.signal?.throwIfAborted();return out
    })},
    validateImageWitness(session,witness,opts={}){return serial(session,async(db,sid)=>{
      if(!witness||witness.sid!==sid||session.header?.createdAt!==witness.birth||
        fileIdentity(db.location())!==witness.identity||!int(witness.id)||!exactImageIndex(witness.index))
        throw Error('历史图片会话或归档身份已改变，拒绝返回')
      const actual=await verifiedImage(db,session,sid,witness.id,witness.index,witness.birth,opts.signal)
      if(actual.witness.hash!==witness.hash||actual.witness.identity!==witness.identity)throw Error('历史图片来源已改变，拒绝返回')
      opts.signal?.throwIfAborted();return true
    })},
    handoff(session,options={}) {return serial(session,async(db,sid)=>{
      options.signal?.throwIfAborted()
      const s=await durableProject(db,session,options);recover(db,sid)
      if(s.issue)throw Error(s.issue)
      if(s.barrier===s.step || bad.get(sid)===s.step)throw Error('最近一批记账失败；等下一次模型请求并补记后重试')
      const pending=unresolved(db,sid);if(pending.length)throw Error('PTC 仍有未结算的操作，拒绝换窗：'+pending.map(p=>p.name+' #'+p.startseq).slice(0,6).join('、'))
      // Host passes actual selected surface seqs (including any previously
      // pruned originals via lineage). Do not require a retained new human
      // prompt to have already been answered/booked.
      const selected=options.range?.seqs
      const cutoff=Array.isArray(selected)&&selected.length?await selectedCutoff(db,sid,selected):int(options.range?.end)?await selectedCutoff(db,sid,[options.range.end]):undefined
      const retained=options.range?.retainedSeqs,hasRetained=Array.isArray(retained)&&retained.length>0
      if(int(cutoff)&&hasRetained&&await selectedCutoff(db,sid,retained,true)<=cutoff)
        throw Error('选段与保留节点的原始历史交错，拒绝并入未选来源')
      if(cutoff===-1)throw Error('待替换区间没有可确认的原始历史，保留上下文')
      const option={cwd:options.cwd??session.header?.cwd,budget:options.budget,
        agents:Array.isArray(options.agents)?options.agents.slice(-12).map(a=>({id:a?.id??a?.name,status:a?.status??a?.state})):undefined,
        isMidTurn:options.isMidTurn,emergency:options.emergency===true,requireStale:options.requireStale===true,trigger:options.trigger,cutoff,hasRetained}
      assertVerifiedView(db,sid,s)
      const revision=handoffRevision(db,sid),liveSeq=session.seq,birth=session.header?.createdAt,identity=fileIdentity(db.location())
      if(revision.cursor!==s.cursor||revision.birth!==s.birth)throw Error('生成交接前归档已推进，请重试校验')
      // A readonly worker is advisory only; state can be changed by another
      // process or the user while it renders. A stale-coverage error can
      // authorize a paid fallback, so check it with exactly the same fence.
      const fence=()=>{
        if(deleting.has(sid))throw deletedSessionError()
        assertActive(db,sid);options.signal?.throwIfAborted()
        if(session.seq!==liveSeq||session.header?.createdAt!==birth||fileIdentity(db.location())!==identity||
          JSON.stringify(handoffRevision(db,sid))!==JSON.stringify(revision))throw Error('生成交接期间宿主历史或账本已变更；未批准换窗，请重试')
      }
      let out
      try{
        // Count bytes of unabridged human/relay text and ledger data even
        // in very short sessions; tools are bounded previews in snapshot.
        const heavy=s.cursor>=8192||sql(db,`SELECT
          (SELECT coalesce(sum(json_extract(f.meta,'$.text[0]')),0)*2 FROM history h INDEXED BY history_role
           JOIN field_sizes f ON f.sid=h.sid AND f.seq=h.seq WHERE h.sid=? AND h.role='user' AND h.seq<=?) +
          (SELECT coalesce(sum(octet_length(entry)),0) FROM ledger WHERE sid=?) >=262144 AS heavy`).get(sid,cutoff??s.cursor,sid).heavy
        out=heavy
          ? await runHandoffWorker({file:db.location(),sid,option,expectedRevision:revision,signal:options.signal})
          : await renderInDb(db,sid,option)
      }catch(e){if(e?.code==='CTX_MOD_LEDGER_STALE')fence();throw e}
      fence();return options.returnWitness?{text:out,witness:{sid,seq:liveSeq,birth,identity,revision}}:out
    })},
    backoffState(session,opts={}){return serial(session,async(db,sid)=>{
      const verified=await durableProject(db,session,opts);assertVerifiedView(db,sid,verified)
      const rev=handoffRevision(db,sid)
      if(rev.cursor!==verified.cursor||rev.birth!==verified.birth)throw Error('归档变化，请重新检查回退冷却')
      // Cursor alone cannot reset the cooldown: ordinary commands or failed
      // requests append events. Real ledger/policy/model/replacement changes do.
      const signature=JSON.stringify(opts.signature??null)
      if(signature.length>10000)throw Error('无效回退路由签名')
      const key=createHash('sha256').update(JSON.stringify([rev.birth,rev.win,rev.ledgerTop,rev.revoked,rev.revokedLegacy,
        rev.replacement,rev.fallbackEnabled,rev.fallbackEpoch,signature])).digest('hex')
      const previous=sql(db,'SELECT key,count,until FROM retry_backoff WHERE sid=? AND key=?').get(sid,key)??null
      assertVerifiedView(db,sid,verified);opts.signal?.throwIfAborted()
      return {key,previous}
    })},
    validateWitness(session,witness){return serial(session,async(db,sid)=>{
      if(!witness||witness.sid!==sid||session.seq!==witness.seq||session.header?.createdAt!==witness.birth||
         fileIdentity(db.location())!==witness.identity||JSON.stringify(handoffRevision(db,sid))!==JSON.stringify(witness.revision))
        throw Error('生成交接后会话、账本或归档身份已改变；未采用旧交接')
      assertActive(db,sid);return true
    })},
    audit(session,e){const sid=key(session),k=guid(store(),sid,e.attempt)
      const r=writeAudit(sid,e.phase==='start'?{...e,startCursor:session.seq,pid:process.pid,thread:threadId}:e,session)
      if(e.phase==='start'){live.set(k,sid);liveAudits.add(k)}
      else if(terminal.has(e.phase)){live.delete(k);liveAudits.delete(k)}
      return r
    },
    async logs(session,limit=20,opts={}){
      const page=await api.logsPage(session,{...opts,limit});return page.integrityNotice?[page.integrityNotice,...page.rows]:page.rows
    },
    logsPage(session,opts={}){return serial(session,async(db,sid)=>{
      let failure
      if(opts.beforeId!==undefined&&opts.beforeId!==null&&(!int(opts.beforeId)||opts.beforeId===0))throw Error('无效审计分页 beforeId')
      try{await durableProject(db,session,opts);recover(db,sid)}catch(e){
        // Same-id but different session birth cannot see old metadata.
        if(['CTX_SESSION_IDENTITY_CHANGED','CTX_SESSION_DELETED','CTX_ARCHIVE_IDENTITY_CHANGED'].includes(e.code)||key(session)!==sid||state(db,sid)?.birth!==session.header?.createdAt)throw e
        opts.signal?.throwIfAborted();failure=reason(e)
      }
      assertActive(db,sid)
      const limit=cap(opts.limit,20,200),records=opts.beforeId!=null
        ?sql(db,'SELECT id,event FROM audit WHERE sid=? AND id<? ORDER BY id DESC LIMIT ?').all(sid,opts.beforeId,limit+1)
        :sql(db,'SELECT id,event FROM audit WHERE sid=? ORDER BY id DESC LIMIT ?').all(sid,limit+1)
      const hasMore=records.length>limit,rows=records.slice(0,limit).map(r=>({...JSON.parse(r.event),auditId:r.id}))
      for(const row of rows)if((row.phase==='success'||row.phase==='recovered')&&
        (failure||row.hostCompactionId&&!committed(db,sid,row.hostCompactionId)||row.phase==='recovered'&&!row.hostCompactionId)){
        // Only the returned view changes. Keep the original estimates, reason
        // and durability attribution explicitly historical, never authoritative.
        row.previousPhase=row.phase;row.phase=row.phase==='success'?'unverified-success':'unverified-recovery'
        if(row.reason)row.previousReason=row.reason
        row.reason='历史结果缺少当前已校验的宿主提交证据；原记录保留以供诊断'
        row.previousAfter=row.after;row.after=null
        if(row.projectedAfter!=null){row.previousProjectedAfter=row.projectedAfter;row.projectedAfter=null}
        if(row.durability!=null){row.previousDurability=row.durability;row.durability='unverified'}
      }
      const integrityNotice=failure?{phase:/分叉|日志短|冲突|替代|会话头/.test(failure)?'archive-conflict':'archive-unavailable',trigger:'integrity',timestamp:Date.now(),reason:failure,before:null,after:null}:null
      assertActive(db,sid);opts.signal?.throwIfAborted()
      return {rows,nextBeforeId:hasMore?rows.at(-1).auditId:null,hasMore,integrityNotice}
    })},
  }
  return api
}
export const runtime=createRuntime()
