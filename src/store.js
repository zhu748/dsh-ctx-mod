// Session IDs are SQL values, never path fragments. Version 2 adds an event
// identity journal; migration is additive, and the v1 archive is never replaced.
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, lstatSync, fstatSync, openSync, closeSync, writeFileSync, readFileSync, readdirSync, renameSync, unlinkSync, fsyncSync, constants } from 'node:fs'
import { join, isAbsolute, resolve, dirname, basename } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
// Reuse hot prepared statements per connection. Cap dynamic search shapes.
const statementCache=new WeakMap()
export function sql(db,query){
  let c=statementCache.get(db);if(!c){c=new Map();statementCache.set(db,c)}
  let st=c.get(query)
  if(!st){st=db.prepare(query);if(c.size>=256)c.delete(c.keys().next().value);c.set(query,st)}
  return st
}
export function defaultRoot(env = process.env) {
  // Match @deepseek-ai/dsh-home-paths 0.4.1-alpha.2 resolveDshHome:
  // a nonblank value retains literal spaces; both tilde separators expand.
  const expand = p => p === '~' ? homedir() : p?.startsWith('~/') || p?.startsWith('~\\') ? join(homedir(), p.slice(2)) : p
  if (env.DSH_CTX_MOD_HOME?.trim()) {
    const root = expand(env.DSH_CTX_MOD_HOME)
    if (!isAbsolute(root)) throw Error('DSH_CTX_MOD_HOME 须为绝对路径')
    return root
  }
  return join(resolve(expand(env.DSH_HOME?.trim()?env.DSH_HOME:join(homedir(), '.dsh'))), 'data', 'ctx-mod')
}
const schema = `
CREATE TABLE IF NOT EXISTS prefs (singleton INTEGER PRIMARY KEY CHECK(singleton=1),ratio REAL NOT NULL CHECK(ratio BETWEEN 0.05 AND 0.95));
CREATE TABLE IF NOT EXISTS fallback_policy (singleton INTEGER PRIMARY KEY CHECK(singleton=1),enabled INTEGER NOT NULL CHECK(enabled IN (0,1)));
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY,birth INTEGER NOT NULL,cursor INTEGER NOT NULL DEFAULT 0,win INTEGER NOT NULL DEFAULT 1,step INTEGER NOT NULL DEFAULT -1,barrier INTEGER,issue TEXT);
CREATE TABLE IF NOT EXISTS calls (sid TEXT NOT NULL,callid TEXT NOT NULL,name TEXT NOT NULL,args TEXT NOT NULL,PRIMARY KEY(sid,callid));
CREATE TABLE IF NOT EXISTS history (sid TEXT NOT NULL,seq INTEGER NOT NULL,win INTEGER NOT NULL,ts INTEGER NOT NULL,role TEXT NOT NULL,person INTEGER NOT NULL,origin TEXT NOT NULL,door TEXT NOT NULL,tool TEXT NOT NULL,path TEXT NOT NULL,args TEXT NOT NULL,err INTEGER NOT NULL,body TEXT NOT NULL,raw TEXT NOT NULL,callid TEXT NOT NULL,PRIMARY KEY(sid,seq));
CREATE INDEX IF NOT EXISTS history_window ON history(sid,win,seq);
CREATE INDEX IF NOT EXISTS history_role ON history(sid,role,seq);
CREATE INDEX IF NOT EXISTS history_tool ON history(sid,tool,seq);
CREATE TABLE IF NOT EXISTS ledger (sid TEXT NOT NULL,num INTEGER NOT NULL,entry TEXT NOT NULL,PRIMARY KEY(sid,num));
CREATE TABLE IF NOT EXISTS revocations (sid TEXT NOT NULL,seq INTEGER NOT NULL,stamp INTEGER NOT NULL,PRIMARY KEY(sid,seq));
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY,sid TEXT NOT NULL,stamp INTEGER NOT NULL,event TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_session ON audit(sid,id);
CREATE TABLE IF NOT EXISTS host_tx (sid TEXT NOT NULL,hostid TEXT NOT NULL,startseq INTEGER,endseq INTEGER,checkpoint INTEGER,err TEXT,PRIMARY KEY(sid,hostid));
CREATE TABLE IF NOT EXISTS v2_state (sid TEXT PRIMARY KEY,cursor INTEGER NOT NULL DEFAULT 0,win INTEGER NOT NULL DEFAULT 1,step INTEGER NOT NULL DEFAULT -1,issue TEXT);
CREATE TABLE IF NOT EXISTS native_call (sid TEXT NOT NULL,callid TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(sid,callid));
CREATE TABLE IF NOT EXISTS event_hash (sid TEXT NOT NULL,seq INTEGER NOT NULL,hash BLOB NOT NULL,PRIMARY KEY(sid,seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS ptc (sid TEXT NOT NULL,subcall TEXT NOT NULL,rootcall TEXT NOT NULL,parentcall TEXT NOT NULL,startseq INTEGER NOT NULL,settledseq INTEGER,name TEXT NOT NULL,args TEXT NOT NULL,PRIMARY KEY(sid,subcall));
CREATE INDEX IF NOT EXISTS ptc_root ON ptc(sid,rootcall,settledseq);
CREATE TABLE IF NOT EXISTS ptc_closed (sid TEXT NOT NULL,subcall TEXT NOT NULL,rootend INTEGER NOT NULL,PRIMARY KEY(sid,subcall));
CREATE TABLE IF NOT EXISTS details (sid TEXT NOT NULL,seq INTEGER NOT NULL,error TEXT NOT NULL DEFAULT '',transport TEXT NOT NULL DEFAULT '',rootcall TEXT NOT NULL DEFAULT '',parentcall TEXT NOT NULL DEFAULT '',subcall TEXT NOT NULL DEFAULT '',PRIMARY KEY(sid,seq));
CREATE TABLE IF NOT EXISTS replacement_sources (sid TEXT NOT NULL,seq INTEGER NOT NULL,sources TEXT NOT NULL,PRIMARY KEY(sid,seq));
CREATE TABLE IF NOT EXISTS host_summary (sid TEXT NOT NULL,hostid TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(sid,hostid));
CREATE TABLE IF NOT EXISTS audit_final (sid TEXT NOT NULL,attempt TEXT NOT NULL,id INTEGER NOT NULL,PRIMARY KEY(sid,attempt));
CREATE TABLE IF NOT EXISTS session_fallback (sid TEXT PRIMARY KEY,enabled INTEGER NOT NULL CHECK(enabled IN (0,1)));
CREATE TABLE IF NOT EXISTS decision_revoked (sid TEXT NOT NULL,id TEXT NOT NULL,stamp INTEGER NOT NULL,correction INTEGER NOT NULL,PRIMARY KEY(sid,id));
CREATE TABLE IF NOT EXISTS tombstone (sid TEXT PRIMARY KEY,stamp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS field_len (sid TEXT NOT NULL,seq INTEGER NOT NULL,field TEXT NOT NULL,n16 INTEGER NOT NULL,nul INTEGER NOT NULL,PRIMARY KEY(sid,seq,field));
CREATE TABLE IF NOT EXISTS field_mark (sid TEXT NOT NULL,seq INTEGER NOT NULL,field TEXT NOT NULL,pos16 INTEGER NOT NULL,cp INTEGER NOT NULL,PRIMARY KEY(sid,seq,field,pos16)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS field_mark_cp ON field_mark(sid,seq,field,cp);
`
function privateDir(dir,create=false){
  if(create)mkdirSync(dir,{recursive:true,mode:0o700})
  const st=lstatSync(dir)
  if(!st.isDirectory()||st.isSymbolicLink()||(process.platform!=='win32'&&(st.mode&0o077)))throw Error('插件数据目录必须为非符号链接的私有目录（POSIX 0700）')
}
const pendingDir=root=>join(root,'pending-deletions')
const markerName=sid=>createHash('sha256').update(sid).digest('hex')+'.json'
function durableDir(dir){
  if(process.platform==='win32')return // Windows directory fsync is not supported by Node on all volumes.
  const fd=openSync(dir,constants.O_RDONLY|(constants.O_DIRECTORY??0));try{fsyncSync(fd)}finally{closeSync(fd)}
}
function readMarker(file){
  const st=lstatSync(file)
  if(!st.isFile()||st.nlink!==1||st.size>16384||(process.platform!=='win32'&&(st.mode&0o077)))throw Error('待删除标记无效，未删除任何其他会话')
  const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0))
  try{
    const f=fstatSync(fd);if(f.dev!==st.dev||f.ino!==st.ino||!f.isFile()||f.size>16384)throw Error('待删除标记身份改变')
    const marker=JSON.parse(readFileSync(fd,'utf8'))
    if(marker.v!==1||typeof marker.sid!=='string'||!marker.sid||marker.sid.length>4096||markerName(marker.sid)!==basename(file))throw Error('待删除标记内容与名称不匹配')
    return marker.sid
  }finally{closeSync(fd)}
}
export function markPendingDeletion(root,sid){
  if(typeof sid!=='string'||!sid||sid.length>4096)throw Error('缺少有效会话 ID')
  privateDir(root,true);const dir=pendingDir(root);privateDir(dir,true)
  const file=join(dir,markerName(sid)),temp=join(dir,'.pending-'+randomUUID())
  try{if(readMarker(file)===sid)return}catch(e){if(e.code!=='ENOENT')throw e}
  let fd
  try{
    fd=openSync(temp,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|(constants.O_NOFOLLOW??0),0o600)
    writeFileSync(fd,JSON.stringify({v:1,sid}));fsyncSync(fd);closeSync(fd);fd=undefined
    renameSync(temp,file);durableDir(dir);durableDir(root)
  }finally{if(fd!==undefined)closeSync(fd);try{unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
}
export function clearPendingDeletion(root,sid){
  const dir=pendingDir(root),file=join(dir,markerName(sid))
  try{privateDir(dir);if(readMarker(file)!==sid)throw Error('待删除标记不匹配');unlinkSync(file);durableDir(dir)}
  catch(e){if(e.code!=='ENOENT')throw e}
}
function replayPending(db,root){
  const dir=pendingDir(root)
  try{privateDir(dir)}catch(e){if(e.code==='ENOENT')return;throw e}
  // Only recognized marker names, validated against their own exact session id.
  for(const f of readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f))){
    let sid;try{sid=readMarker(join(dir,f))}catch(e){if(e.code==='ENOENT')continue;throw e}
    eraseSession(db,sid);clearPendingDeletion(root,sid)
  }
}
function pending(db,sid){
  const dir=pendingDir(dirname(db.location()))
  try{privateDir(dir);lstatSync(join(dir,markerName(sid)));return true}
  catch(e){if(e.code==='ENOENT')return false;throw e}
}
export function openStore(root) {
  privateDir(root,true)
  const file=join(root,'state.sqlite')
  const fd=openSync(file,constants.O_CREAT|constants.O_RDWR|(constants.O_NOFOLLOW??0),0o600);closeSync(fd)
  const fs=lstatSync(file)
  if(!fs.isFile()||fs.nlink!==1||(process.platform!=='win32' && (fs.mode&0o077))) throw Error('插件数据库必须为私有普通文件（POSIX 0600）')
  const db=new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=100; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;')
    const {user_version:v}=sql(db,'PRAGMA user_version').get()
    if(![0,1,2].includes(v)) throw Error('不支持的插件数据库版本：'+v)
    if(v!==2) tx(db,()=>{
      db.exec(schema)
      // Keep old audit rows for forensic continuity; select one terminal as the
      // idempotency witness, never delete or rewrite old records.
      db.exec(`INSERT OR IGNORE INTO audit_final
        SELECT sid,json_extract(event,'$.attempt'),MIN(id) FROM audit
        WHERE json_extract(event,'$.phase') IN ('success','failure','interrupted','recovered','no-change','skipped','error')
        AND json_type(event,'$.attempt')='text' GROUP BY sid,json_extract(event,'$.attempt');
        PRAGMA user_version=2;`)
    })
    replayPending(db,root);return db
  } catch(e) {db.close();throw e}
}
function busyError(e){return e.errcode===5||/database is locked|SQLITE_BUSY/i.test(e.message)?Object.assign(Error('插件数据库正被另一会话占用，请重试'),{code:'CTX_DB_BUSY',cause:e}):e}
export function tx(db,fn){
  try{db.exec('BEGIN IMMEDIATE')}catch(e){throw busyError(e)}
  try {const v=fn();db.exec('COMMIT');return v}
  catch(e) {try{db.exec('ROLLBACK')}catch{};throw busyError(e)}
}
export function key(session){
  if(!session || typeof session.id!=='string' || !session.id)throw Error('缺少有效的 DSH 会话')
  return session.id
}
export function state(db,sid){return sql(db,'SELECT * FROM sessions WHERE id=?').get(sid)}
function active(db,sid){if(pending(db,sid)||sql(db,'SELECT 1 FROM tombstone WHERE sid=?').get(sid))throw Error('宿主会话已永久删除或待删除；不会重建副本')}
export function eraseSession(db,sid) {
  if(typeof sid!=='string'||!sid)throw Error('缺少有效会话 ID')
  return tx(db,()=>{
    sql(db,'INSERT OR IGNORE INTO tombstone VALUES(?,?)').run(sid,Date.now())
    for(const t of ['sessions','v2_state','event_hash','calls','native_call','history','ledger','revocations','audit','host_tx','ptc','ptc_closed','details','host_summary','replacement_sources','audit_final','session_fallback','decision_revoked','field_len','field_mark']){
      sql(db,'DELETE FROM '+t+' WHERE '+(t==='sessions'?'id':'sid')+'=?').run(sid)
    }
  })
}
export function assertActive(db,sid){active(db,sid)}
function texts(blocks) {return blocks.map(b=>b.type==='text'?b.text:b.type==='tool-call'?'[tool-call '+b.name+']':'['+b.type+']').join('\n')}
function publicBlocks(content){return content.filter(b=>b&&typeof b==='object'&&b.type!=='reasoning'&&b.type!=='thinking'&&b.type!=='redacted-thinking')
  .map(b=>b.type==='image'?{type:'image',mediaType:b.mediaType??b.mimeType??'image'}:b)}
function errorText(error){return error && typeof error==='object'?JSON.stringify(Object.fromEntries(['name','code','reason','message'].filter(k=>typeof error[k]==='string').map(k=>[k,error[k]]))):''}
function argPath(args) {try {const a=JSON.parse(args);return [a?.path,a?.file_path,a?.filePath,a?.target_file].find(x=>typeof x==='string')??''}catch{return ''}}
function jsonHash(event){
  // Stable key order across memory/JSONL replay. Full event content is hashed
  // but hidden model/credentials/meta are never copied to an index field.
  const canonical=JSON.stringify(event,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
  return createHash('sha256').update(canonical).digest()
}
function verifyHash(db,sid,e) {
  const found=sql(db,'SELECT hash FROM event_hash WHERE sid=? AND seq=?').get(sid,e.seq)
  if(!found || !Buffer.from(found.hash).equals(jsonHash(e)))throw Error('宿主历史前缀分叉 #'+e.seq+'；保留原档案，拒绝恢复旧账本')
}
function fieldMarks(db,sid,seq,field,v){
  if(typeof v!=='string')return
  sql(db,'INSERT OR IGNORE INTO field_len VALUES(?,?,?,?,?)').run(sid,seq,field,v.length,v.includes('\0')?1:0)
  // Only long non-ASCII fields need anchors. ASCII uses one-to-one offsets.
  if(v.length<=8192 || !/[\uD800-\uDBFF]/.test(v))return
  const add=sql(db,'INSERT OR IGNORE INTO field_mark VALUES(?,?,?,?,?)')
  let cp=0,off=0,last=0
  for(const ch of v){if(off-last>=4096){add.run(sid,seq,field,off,cp);last=off}off+=ch.length;cp++}
}
const cols=['sid','seq','win','ts','role','person','origin','door','tool','path','args','err','body','raw','callid']
function putHistory(db,s,row,detail={}) {
  // For v1 backfill, leave old rows untouched and compare original v1 columns.
  const prev=sql(db,'SELECT * FROM history WHERE sid=? AND seq=?').get(s.id,row[1])
  if(prev && cols.some((name,i)=>prev[name]!==row[i]))throw Error('v1 归档与宿主事件冲突 #'+row[1]+'；保留原档案')
  if(!prev)sql(db,'INSERT INTO history VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...row)
  sql(db,'INSERT OR IGNORE INTO details VALUES(?,?,?,?,?,?,?)').run(s.id,row[1],detail.error??'',detail.transport??'',detail.root??'',detail.parent??'',detail.sub??'')
  for(const [field,i] of Object.entries({text:12,input:10,raw:13,path:9}))fieldMarks(db,s.id,row[1],field,row[i])
  fieldMarks(db,s.id,row[1],'error',detail.error??'')
}
function localProject(db, s, e) {
  const {type:t,data:d,seq,time}=e,sid=s.id
  if(!d || !Number.isSafeInteger(seq)||!Number.isFinite(time))throw Error('宿主日志记录不完整 #'+seq)
  // During v1 backfill, a prior visible row must still be a corresponding
  // visible event. A rollback can reuse its seq for a non-message event.
  if(s.legacyCursor>seq&&sql(db,'SELECT 1 FROM history WHERE sid=? AND seq=?').get(sid,seq)&&
     (!['user/message','assistant/message','tool/result','tool/ptc-dispatch-start','tool/ptc-dispatch','assistant/attempt'].includes(t)||
       t==='user/message'&&d.source?.kind==='compact-checkpoint'))
    throw Error('v1 原始消息在宿主历史中被其他事件替代 #'+seq+'；保留旧档案')
  if(e.surfaceOp?.op==='replace'){
    if(!Array.isArray(e.sourceEventSeqs)||!e.sourceEventSeqs.length||!e.sourceEventSeqs.every(n=>Number.isSafeInteger(n)&&n>=0&&n<seq))throw Error('宿主替换节点的来源缺失 #'+seq)
    sql(db,'INSERT OR IGNORE INTO replacement_sources VALUES(?,?,?)').run(sid,seq,JSON.stringify(e.sourceEventSeqs))
  }
  if(t==='step/start'){s.step=seq;return}
  if(t==='tool/call'){
    if(typeof d.callId!=='string'||typeof d.arguments!=='string'||typeof d.name!=='string')throw Error('宿主工具调用字段不全 #'+seq)
    const c=sql(db,'SELECT name,args FROM calls WHERE sid=? AND callid=?').get(sid,d.callId)
    if(c && (c.name!==d.name||c.args!==d.arguments))throw Error('宿主工具调用冲突 #'+seq)
    sql(db,'INSERT OR IGNORE INTO calls VALUES (?,?,?,?)').run(sid,d.callId,d.name,d.arguments)
    sql(db,'INSERT INTO native_call VALUES(?,?,?)').run(sid,d.callId,seq);return
  }
  if(t==='tool/ptc-dispatch-start'||t==='tool/ptc-dispatch'){
    const {rootCallId:root,parentCallId:parent,subCallId:sub,name}=d
    if(![root,parent,sub,name].every(x=>typeof x==='string')||!Object.hasOwn(d,'arguments'))throw Error('PTC 调度字段缺失 #'+seq)
    const args=JSON.stringify(d.arguments)
    if(t.endsWith('-start')){
      sql(db,'INSERT OR IGNORE INTO ptc(sid,subcall,rootcall,parentcall,startseq,name,args) VALUES(?,?,?,?,?,?,?)').run(sid,sub,root,parent,seq,name,args)
      putHistory(db,s,[sid,seq,s.win,time,'tool',0,'ptc-start','ptc-pending',name,argPath(args),args,0,'[PTC 调度开始；此事件不是完成证据]','[]',sub],{transport:'ptc-start',root,parent,sub})
    } else {
      const start=sql(db,'SELECT * FROM ptc WHERE sid=? AND subcall=?').get(sid,sub)
      if(sql(db,'SELECT 1 FROM ptc_closed WHERE sid=? AND subcall=?').get(sid,sub))throw Error('PTC 在宿主已关闭的根调度后出现结算 #'+seq)
      if(!start||start.rootcall!==root||start.parentcall!==parent||start.name!==name||start.args!==args||start.settledseq!==null)throw Error('PTC 调度没有唯一匹配的开始事件 #'+seq)
      if(!Array.isArray(d.content)||typeof d.isError!=='boolean')throw Error('PTC 结算内容不完整 #'+seq)
      sql(db,'UPDATE ptc SET settledseq=? WHERE sid=? AND subcall=?').run(seq,sid,sub)
      const blocks=publicBlocks(d.content)
      putHistory(db,s,[sid,seq,s.win,time,'tool',0,'ptc','',name,argPath(args),args,d.isError?1:0,texts(blocks),JSON.stringify(blocks),sub],{transport:'ptc',root,parent,sub,error:errorText(d.error)})
      if(name==='ctx_ledger_append'&&d.isError)sql(db,'UPDATE sessions SET barrier=? WHERE id=?').run(s.step,sid)
    }
    return
  }
  if(t==='compaction/start'){
    sql(db,'INSERT INTO host_tx(sid,hostid,startseq) VALUES(?,?,?) ON CONFLICT(sid,hostid) DO UPDATE SET startseq=excluded.startseq,endseq=NULL,checkpoint=NULL,err=NULL').run(sid,d.compactionId,seq);return
  }
  if(t==='compaction/summary'){sql(db,'INSERT OR IGNORE INTO host_summary VALUES (?,?,?)').run(sid,d.compactionId,seq);return}
  if(t==='compaction/end'){
    sql(db,'INSERT INTO host_tx(sid,hostid,endseq,err) VALUES(?,?,?,?) ON CONFLICT(sid,hostid) DO UPDATE SET endseq=excluded.endseq,err=excluded.err').run(sid,d.compactionId,seq,d.error??null);return
  }
  if(t==='assistant/attempt'){
    // Only the explicit public terminal failure, no partial hidden stream.
    const errors=(d.stream??[]).filter(r=>r.type==='chunk'&&r.chunk?.type==='finish').map(r=>r.chunk.reason?.failure??r.chunk.finish?.failure).filter(Boolean)
    const body=errors.map(errorText).join('\n')
    if(!body&&s.legacyCursor>seq&&sql(db,'SELECT 1 FROM history WHERE sid=? AND seq=?').get(sid,seq))throw Error('v1 原始消息被无正文尝试替代 #'+seq)
    if(body)putHistory(db,s,[sid,seq,s.win,time,'assistant',0,'assistant-attempt','assistant-attempt','', '', '',1,body,'[]',''],{error:body})
    return
  }
  let m
  if(t==='user/message')m=d
  else if(t==='assistant/message'||t==='tool/result')m=d.message
  else return
  if(!m || !Array.isArray(m.content))throw Error('宿主消息缺少 content #'+seq)
  const origin=m.source?.kind??'unknown'
  if(t==='user/message'&&origin==='compact-checkpoint'){
    sql(db,'INSERT INTO host_tx(sid,hostid,checkpoint) VALUES(?,?,?) ON CONFLICT(sid,hostid) DO UPDATE SET checkpoint=excluded.checkpoint').run(sid,m.source.compactionId,seq)
    s.win++;return
  }
  // Pruner creates a tool/result replacement, not a new execution.
  // v1 already indexed such a node, so retain but mark it derived (door).
  const replacement=t==='tool/result'&&e.surfaceOp?.op==='replace'
  if(replacement && !sql(db,'SELECT 1 FROM history WHERE sid=? AND seq=?').get(sid,seq))return
  const role=t==='tool/result'?'tool':t.split('/')[0],person=role==='user'&&origin==='user'?1:0
  const blocks=publicBlocks(m.content),toolCallId=m.toolCallId??m.source?.callId??''
  const c=role==='tool'?sql(db,'SELECT c.name,c.args FROM native_call n JOIN calls c ON c.sid=n.sid AND c.callid=n.callid WHERE n.sid=? AND n.callid=?').get(sid,toolCallId):null
  if(role==='tool'&&!replacement&&c?.name==='run_code'){
    const unknown=sql(db,'SELECT subcall,startseq FROM ptc WHERE sid=? AND rootcall=? AND settledseq IS NULL').all(sid,toolCallId)
    if(unknown.length&&!m.isError)s.issue='PTC 根工具成功结束却缺少子调度结算 #'+seq+'；拒绝换窗'
    if(m.isError)for(const pending of unknown){
      // Official host may synthesize a failed root result after interruption.
      // This closes the running obligation, NOT the unknown child outcome.
      sql(db,'INSERT OR IGNORE INTO ptc_closed VALUES(?,?,?)').run(sid,pending.subcall,seq)
      const uncertainty='宿主根调度 #'+seq+' 已失败关闭；子调用未结算，可能已修改文件。先重读确认，不能作完成证据。'
      sql(db,"UPDATE details SET transport='ptc-unsettled',error=? WHERE sid=? AND seq=?").run(uncertainty,sid,pending.startseq)
      sql(db,"DELETE FROM field_len WHERE sid=? AND seq=? AND field='error'").run(sid,pending.startseq)
      fieldMarks(db,sid,pending.startseq,'error',uncertainty)
    }
  }
  if(role==='tool' && c?.name==='ctx_ledger_append' && m.isError)sql(db,'UPDATE sessions SET barrier=? WHERE id=?').run(s.step,sid)
  if(role==='tool'&&!c)s.issue='工具结果 #'+seq+' 缺少原调用，拒绝零摘要换窗'
  const args=c?.args??''
  putHistory(db,s,[sid,seq,s.win,time,role,person,origin,role==='user'&&!person?origin:'',c?.name??'',argPath(args),args,m.isError?1:0,texts(blocks),JSON.stringify(blocks),toolCallId],
    {transport:replacement?'derived':'native',error:errorText(d.error),root:toolCallId})
}
const seen=new WeakMap()
export async function project(db, session, maxSeq){
  const sid=key(session),birth=session.header?.createdAt
  if(!Number.isSafeInteger(birth)||!Number.isSafeInteger(session.seq)||typeof session.readEvents!=='function')throw Error('不支持的 DSH 日志接口/会话头')
  active(db,sid)
  const write=async fn=>{for(let i=0;;i++){try{return tx(db,fn)}catch(e){if(e.code!=='CTX_DB_BUSY'||i>=3)throw e;await new Promise(r=>setTimeout(r,30*(i+1)))}}}
  if(!state(db,sid)||!sql(db,'SELECT 1 FROM v2_state WHERE sid=?').get(sid)) await write(()=>{active(db,sid);sql(db,'INSERT OR IGNORE INTO sessions(id,birth) VALUES (?,?)').run(sid,birth);sql(db,'INSERT OR IGNORE INTO v2_state(sid) VALUES (?)').run(sid)})
  if(maxSeq!==undefined&&(!Number.isSafeInteger(maxSeq)||maxSeq<0||maxSeq>session.seq))throw Error('无效宿主持久化边界')
  const end=maxSeq??session.seq,initial=state(db,sid)
  if(initial.birth!==birth)throw Error('同一会话编号对应不同的会话头；保留档案，不覆盖')
  if(initial.cursor>session.seq)throw Error('宿主日志短于已归档游标；保留原档案，拒绝压缩')
  const vstate=()=>sql(db,'SELECT * FROM v2_state WHERE sid=?').get(sid)
  // On a new Session object (reopen/another process), revalidate every
  // fingerprint in the committed prefix. The same host Session guarantees
  // previously returned events are immutable; additionally verify its boundary.
  let tick=performance.now(); const yieldIfNeeded=async()=>{if(performance.now()-tick>=12){await new Promise(r=>setImmediate(r));tick=performance.now()}}
  const previous=seen.get(session),verified=vstate().cursor
  if(initial.cursor>end&&verified<initial.cursor)throw Error('旧归档尚未完成校验，宿主持久化边界不足；稍后重试')
  if(verified>session.seq)throw Error('宿主日志短于已校验游标；保留原档案')
  const verifyRange=async(first,last)=>{
    for(let start=first;start<last;start+=128){
      const stop=Math.min(last,start+128),events=await session.readEvents(start,stop)
      if(events.length!==stop-start)throw Error('宿主日志有缺口；保留档案')
      for(let i=0;i<events.length;i++){if(events[i].seq!==start+i)throw Error('宿主日志编号不连续');verifyHash(db,sid,events[i])}
      await yieldIfNeeded()
    }
  }
  if(verified && (!previous || previous.db!==db || previous.cursor!==verified))await verifyRange(0,verified)
  else if(verified){
    const [e]=await session.readEvents(verified-1,verified);if(e?.seq!==verified-1)throw Error('宿主日志尾缺口');verifyHash(db,sid,e)
  }
  let verifiedThrough=verified
  for(;;){
    active(db,sid)
    const st=vstate()
    if(st.cursor>session.seq||st.cursor<verifiedThrough)throw Error('宿主日志与已归档游标不一致；保留原档案')
    // If another writer won a batch race, cursor advancement alone is not
    // proof that its events agree with THIS session instance.
    if(st.cursor>verifiedThrough){await verifyRange(verifiedThrough,st.cursor);verifiedThrough=st.cursor;continue}
    if(st.cursor>=end){
      seen.set(session,{db,cursor:verifiedThrough});return state(db,sid)
    }
    const begin=st.cursor,stop=Math.min(end,begin+128),evs=await session.readEvents(begin,stop)
    if(!Array.isArray(evs)||evs.length!==stop-begin)throw Error('宿主日志有缺口，尚未推进游标')
    const wrote=await write(()=>{
      active(db,sid);const v=vstate();if(v.cursor!==begin)return false
      const s={...v,id:sid,legacyCursor:initial.cursor}
      for(let i=0;i<evs.length;i++){
        if(evs[i].seq!==begin+i)throw Error('宿主日志编号不连续，回滚本批索引')
        localProject(db,s,evs[i]);sql(db,'INSERT INTO event_hash VALUES (?,?,?)').run(sid,evs[i].seq,jsonHash(evs[i]))
      }
      sql(db,'UPDATE v2_state SET cursor=?,win=?,step=?,issue=? WHERE sid=?').run(stop,s.win,s.step,s.issue,sid)
      if(stop>=initial.cursor)sql(db,'UPDATE sessions SET cursor=?,win=?,step=?,issue=? WHERE id=?').run(stop,s.win,s.step,s.issue,sid)
      return true
    });if(wrote)verifiedThrough=stop;await yieldIfNeeded()
  }
}
export function committed(db,sid,id) {
  const h=sql(db,'SELECT h.*,v.seq summary FROM host_tx h JOIN host_summary v ON h.sid=v.sid AND h.hostid=v.hostid WHERE h.sid=? AND h.hostid=?').get(sid,id)
  return h&&Number.isSafeInteger(h.startseq)&&h.startseq<h.summary&&h.summary+1===h.checkpoint&&h.checkpoint<h.endseq&&!h.err?h:null
}
