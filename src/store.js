// Session IDs are SQL values, never path fragments. Version 2 adds an event
// identity journal; migration is additive, and the v1 archive is never replaced.
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, lstatSync, fstatSync, openSync, closeSync, writeFileSync, readFileSync, readdirSync, renameSync, unlinkSync, fsyncSync, constants } from 'node:fs'
import { join, isAbsolute, resolve, dirname, basename } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { fileIdentity } from './performance/dispatch.js'
import { isMainThread } from 'node:worker_threads'
import { estimateEvent, HOST_BATCH, ROUTE_BYTES, CHUNK } from './performance/event-budget.js'
import { hostRead } from './performance/host-read.js'
import { rowSignature, mightContain, literalPosition, pathContains } from './search-index.js'
import {notStartedProof,notStartedCandidate} from './recovery-proof.js'
import { IMAGE_SCHEMA, IMAGE_FORWARD_SCHEMA, eventImages, imageMeta, reliableImageRow } from './image-index.js'
// An open SQLite handle keeps its original inode even if a backup restore or
// rename places a different archive at the pathname. Never read/write an old
// detached handle: it may predate a newer deletion tombstone.
const storeIdentities=new WeakMap()
export function bindStoreIdentity(db,expected){
  const file=db.location(),old=storeIdentities.get(db)
  const drift=cause=>Object.assign(Error('插件数据库文件身份已改变；请关闭宿主并核实归档，拒绝读取旧副本',{cause}),{code:'CTX_ARCHIVE_IDENTITY_CHANGED'})
  let identity
  try{identity=fileIdentity(file)}catch(e){if(old||expected!==undefined)throw drift(e);throw e}
  if((expected!==undefined&&identity!==expected)||(old&&old!==identity))throw drift()
  storeIdentities.set(db,identity);return identity
}
export function assertStoreIdentity(db){return bindStoreIdentity(db,storeIdentities.get(db))}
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
CREATE TABLE IF NOT EXISTS field_sizes (sid TEXT NOT NULL,seq INTEGER NOT NULL,meta TEXT NOT NULL,sig BLOB,PRIMARY KEY(sid,seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS field_utf16 (sid TEXT NOT NULL,seq INTEGER NOT NULL,field TEXT NOT NULL,bytes BLOB NOT NULL,PRIMARY KEY(sid,seq,field)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS field_index_cursor (sid TEXT PRIMARY KEY,cursor INTEGER NOT NULL DEFAULT 0,fold2 INTEGER NOT NULL DEFAULT 0,long_field INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS fallback_epoch (sid TEXT PRIMARY KEY,epoch INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS native_occurrence (sid TEXT NOT NULL,startseq INTEGER NOT NULL,callid TEXT NOT NULL,step INTEGER NOT NULL,resultseq INTEGER,PRIMARY KEY(sid,startseq));
CREATE INDEX IF NOT EXISTS native_occurrence_result ON native_occurrence(sid,resultseq);
CREATE TABLE IF NOT EXISTS ptc_occurrence (sid TEXT NOT NULL,startseq INTEGER NOT NULL,rootstart INTEGER NOT NULL,rootcall TEXT NOT NULL,parentcall TEXT NOT NULL,subcall TEXT NOT NULL,name TEXT NOT NULL,settledseq INTEGER,closedseq INTEGER,PRIMARY KEY(sid,startseq));
CREATE INDEX IF NOT EXISTS ptc_occurrence_root ON ptc_occurrence(sid,rootstart,settledseq,closedseq);
CREATE INDEX IF NOT EXISTS ptc_occurrence_result ON ptc_occurrence(sid,settledseq);
CREATE TABLE IF NOT EXISTS retry_backoff (sid TEXT NOT NULL,key TEXT NOT NULL,count INTEGER NOT NULL,until INTEGER NOT NULL,stamp INTEGER NOT NULL,PRIMARY KEY(sid,key));
`
function privateDir(dir,create=false){
  if(create)mkdirSync(dir,{recursive:true,mode:0o700})
  const st=lstatSync(dir)
  if(!st.isDirectory()||st.isSymbolicLink()||(process.platform!=='win32'&&(st.mode&0o077)))throw Error('插件数据目录必须为非符号链接的私有目录（POSIX 0700）')
}
// SQLite binds JS strings as UTF-8. An ill-formed key would alias
// U+FFFD in both SQL and the pending marker digest. Refuse it everywhere.
const MAX_ID=4096,MAX_MARKER=(6*MAX_ID)+128
const validSid=s=>typeof s==='string'&&s.length>0&&s.length<=MAX_ID&&s.isWellFormed()
const pendingDir=root=>join(root,'pending-deletions')
const markerName=sid=>createHash('sha256').update(sid).digest('hex')+'.json'
function durableDir(dir){
  if(process.platform==='win32')return // Windows directory fsync is not supported by Node on all volumes.
  const fd=openSync(dir,constants.O_RDONLY|(constants.O_DIRECTORY??0));try{fsyncSync(fd)}finally{closeSync(fd)}
}
function readMarker(file){
  const st=lstatSync(file)
  if(!st.isFile()||st.nlink!==1||st.size>MAX_MARKER||(process.platform!=='win32'&&(st.mode&0o077)))throw Error('待删除标记无效，未删除任何其他会话')
  const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0))
  try{
    const f=fstatSync(fd);if(f.dev!==st.dev||f.ino!==st.ino||!f.isFile()||f.size>MAX_MARKER)throw Error('待删除标记身份改变')
    const marker=JSON.parse(readFileSync(fd,'utf8'))
    if(marker.v!==1||!validSid(marker.sid)||markerName(marker.sid)!==basename(file))throw Error('待删除标记内容与名称不匹配')
    return marker.sid
  }finally{closeSync(fd)}
}
export function markPendingDeletion(root,sid){
  if(!validSid(sid))throw Error('缺少有效会话 ID')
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
  if(!validSid(sid))throw Error('缺少有效会话 ID')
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
export function registerSearchFunctions(db){
    db.function('ctx_might_contain',{deterministic:true,directOnly:true},mightContain)
    db.function('ctx_literal_pos',{deterministic:true,directOnly:true},literalPosition)
    db.function('ctx_path_contains',{deterministic:true,directOnly:true},pathContains)
}
export function openStore(root) {
  privateDir(root,true)
  const file=join(root,'state.sqlite')
  const fd=openSync(file,constants.O_CREAT|constants.O_RDWR|(constants.O_NOFOLLOW??0),0o600);closeSync(fd)
  const fs=lstatSync(file)
  if(!fs.isFile()||fs.nlink!==1||(process.platform!=='win32' && (fs.mode&0o077))) throw Error('插件数据库必须为私有普通文件（POSIX 0600）')
  const identity=fileIdentity(file),db=new DatabaseSync(file)
  try {
    bindStoreIdentity(db,identity)
    db.exec('PRAGMA busy_timeout=100; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;')
    const {user_version:v}=sql(db,'PRAGMA user_version').get()
    registerSearchFunctions(db)
    if(![0,1,2,3,4].includes(v)) throw Error('不支持的插件数据库版本：'+v)
    if(v!==4) tx(db,()=>{
      if(v<3){
      db.exec(schema)
      // Keep old audit rows for forensic continuity; select one terminal as the
      // idempotency witness, never delete or rewrite old records.
      db.exec(`INSERT OR IGNORE INTO audit_final
        SELECT sid,json_extract(event,'$.attempt'),MIN(id) FROM audit
        WHERE json_extract(event,'$.phase') IN ('success','failure','interrupted','recovered','no-change','skipped','error')
        AND json_type(event,'$.attempt')='text' GROUP BY sid,json_extract(event,'$.attempt');
        INSERT OR IGNORE INTO ptc_occurrence
        SELECT p.sid,p.startseq,COALESCE(n.seq,-p.startseq-2),p.rootcall,p.parentcall,p.subcall,p.name,p.settledseq,c.rootend
        FROM ptc p LEFT JOIN native_call n ON n.sid=p.sid AND n.callid=p.rootcall
        LEFT JOIN ptc_closed c ON c.sid=p.sid AND c.subcall=p.subcall;
        `)
      }
      db.exec(IMAGE_SCHEMA+IMAGE_FORWARD_SCHEMA+'PRAGMA user_version=4;')
    })
    if(v===4&&!sql(db,"SELECT 1 FROM sqlite_master WHERE type='table' AND name='image_forward_cursor'").get())tx(db,()=>db.exec(IMAGE_FORWARD_SCHEMA))
    // The already-distributed 0.0.2 schema-v4 archive has neither cursor
    // extension. Old writers name their columns and continue to work; their
    // untagged signatures are never allowed to reject new Unicode matches.
    const hasFold=()=>sql(db,'PRAGMA table_info(field_index_cursor)').all().some(c=>c.name==='fold2')
    if(!hasFold())tx(db,()=>{if(!hasFold())db.exec('ALTER TABLE field_index_cursor ADD COLUMN fold2 INTEGER NOT NULL DEFAULT 0; ALTER TABLE field_index_cursor ADD COLUMN long_field INTEGER NOT NULL DEFAULT 0')})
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
  if(!validSid(session?.id))throw Error('缺少有效的 DSH 会话')
  return session.id
}
export function state(db,sid){return sql(db,'SELECT * FROM sessions WHERE id=?').get(sid)}
export const deletedSessionError=()=>Object.assign(Error('宿主会话已永久删除或待删除；不会重建副本'),{code:'CTX_SESSION_DELETED'})
export const sessionIdentityError=()=>Object.assign(Error('同一会话编号对应不同或无效的会话头；保留档案，不覆盖'),{code:'CTX_SESSION_IDENTITY_CHANGED'})
// create=true is used only in a write transaction. Legacy v3 allowed an
// unbound fallback setting before the first sync. Without a recorded birth
// that permission cannot be safely attributed; require a fresh opt-in.
export function sessionBinding(db,sid,birth,create=false){
  active(db,sid)
  if(!Number.isSafeInteger(birth)||birth<0)throw sessionIdentityError()
  const row=state(db,sid)
  if(row&&row.birth!==birth)throw sessionIdentityError()
  if(!row&&create){
    sql(db,'INSERT INTO sessions(id,birth) VALUES (?,?)').run(sid,birth)
    sql(db,'UPDATE session_fallback SET enabled=0 WHERE sid=? AND enabled=1').run(sid)
  }
  return !!row||create
}
function active(db,sid){if(!validSid(sid))throw Error('缺少有效会话 ID');assertStoreIdentity(db);if(pending(db,sid)||sql(db,'SELECT 1 FROM tombstone WHERE sid=?').get(sid))throw deletedSessionError()}
export function eraseSession(db,sid) {
  if(!validSid(sid))throw Error('缺少有效会话 ID')
  assertStoreIdentity(db)
  tx(db,()=>{
    assertStoreIdentity(db);sql(db,'INSERT OR IGNORE INTO tombstone VALUES(?,?)').run(sid,Date.now())
    for(const t of ['sessions','v2_state','event_hash','calls','native_call','history','ledger','revocations','audit','host_tx','ptc','ptc_closed','details','host_summary','replacement_sources','audit_final','session_fallback','decision_revoked','field_len','field_mark','field_sizes','field_utf16','field_index_cursor','fallback_epoch','retry_backoff','native_occurrence','ptc_occurrence','image_history','image_index_cursor','image_replay','image_forward_cursor','image_forward_sources','image_forwarded']){
      sql(db,'DELETE FROM '+t+' WHERE '+(t==='sessions'?'id':'sid')+'=?').run(sid)
    }
  })
  // Keep the durable pending marker if a restore replaced the archive while
  // SQLite was locked/committing. A detached inode is not a deletion receipt.
  assertStoreIdentity(db)
}
export function assertActive(db,sid){active(db,sid)}
function texts(blocks) {return blocks.map(b=>b.type==='text'?b.text:b.type==='tool-call'?'[tool-call '+b.name+']':'['+b.type+']').join('\n')}
function publicBlocks(content){return content.filter(b=>b&&typeof b==='object'&&b.type!=='reasoning'&&b.type!=='thinking'&&b.type!=='redacted-thinking')
  .map(b=>b.type==='image'?{type:'image',mediaType:b.mediaType??b.mimeType??'image'}:b)}
function errorText(error){return error && typeof error==='object'?JSON.stringify(Object.fromEntries(['name','code','reason','message'].filter(k=>typeof error[k]==='string').map(k=>[k,error[k]]))):''}
function argPath(args) {if(!args.includes('\\')&&!/"(?:path|file_path|filePath|target_file)"\s*:/.test(args))return '';try {const a=JSON.parse(args);return [a?.path,a?.file_path,a?.filePath,a?.target_file].find(x=>typeof x==='string')??''}catch{return ''}}
function jsonHash(event){
  // Stable key order across memory/JSONL replay. Full event content is hashed
  // but hidden model/credentials/meta are never copied to an index field.
  const canonical=JSON.stringify(event,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
  return createHash('sha256').update(canonical).digest()
}
// Native and PTC ids are opaque, never parsed. SQL TEXT must be injective
// for correlation: two malformed provider keys must never share evidence.
function exactIds(e){
  const d=e.data
  const bad=x=>typeof x==='string'&&!x.isWellFormed()
  let invalid
  switch(e.type){
    case 'tool/call':invalid=bad(d?.callId);break
    case 'tool/result':{
      const m=d?.message
      if(m?.toolCallId!==undefined&&m?.source?.callId!==undefined&&m.toolCallId!==m.source.callId)
        throw Error('宿主结果编号与来源调用编号不一致 #'+e.seq+'；拒绝混用调用证据')
      invalid=bad(m?.toolCallId)||bad(m?.source?.callId);break
    }
    case 'tool/ptc-dispatch-start':case 'tool/ptc-dispatch':
      invalid=bad(d?.rootCallId)||bad(d?.parentCallId)||bad(d?.subCallId);break
    case 'compaction/start':case 'compaction/summary':case 'compaction/end':invalid=bad(d?.compactionId);break
    case 'user/message':invalid=bad(d?.source?.compactionId);break
  }
  if(invalid)throw Error('编号含不能精确区分的 UTF-16 码元 #'+e.seq+'；保留原档案，拒绝混用调用证据')
}
export function verifyHash(db,sid,e) {
  exactIds(e)
  const found=sql(db,'SELECT hash FROM event_hash WHERE sid=? AND seq=?').get(sid,e.seq)
  if(!found || !Buffer.from(found.hash).equals(jsonHash(e)))throw Error('宿主历史前缀分叉 #'+e.seq+'；保留原档案，拒绝恢复旧账本')
  return found.hash
}
function fieldMarks(db,sid,seq,field,v){
  if(typeof v!=='string')return
  // Only long non-ASCII fields need anchors. ASCII uses one-to-one offsets.
  if(v.length<=8192 || !/[\uD800-\uDBFF]/.test(v))return
  const add=sql(db,'INSERT OR IGNORE INTO field_mark VALUES(?,?,?,?,?)')
  let cp=0,off=0,last=0
  for(const ch of v){if(off-last>=4096){add.run(sid,seq,field,off,cp);last=off}off+=ch.length;cp++}
}
export function fieldMeta(db,sid,seq,field){
  const packed=sql(db,'SELECT meta FROM field_sizes WHERE sid=? AND seq=?').get(sid,seq)
  if(packed){
    const m=JSON.parse(packed.meta)[field];return Array.isArray(m)?{n16:m[0],nul:m[1],unpaired:m[2]??0,alias:m[3]??0,binary:m[4]??0}:undefined
  }
  // Old v2 metadata stays available while the additive index is rebuilt.
  return sql(db,'SELECT * FROM field_len WHERE sid=? AND seq=? AND field=?').get(sid,seq,field)
}
function putFieldSizes(db,sid,seq,fields,{existingMarks=false,rawAlias=false}={}){
  const meta={}
  for(const [field,v] of Object.entries(fields)){
    const unusual=v.isWellFormed()?0:1
    const nul=v.includes('\0')?1:0,binary=nul&&v.length>8192
    meta[field]=[v.length,nul,unusual,field==='raw'&&rawAlias?1:0]
    if(binary)meta[field].push(1)
    if(unusual||binary)sql(db,'INSERT OR REPLACE INTO field_utf16 VALUES(?,?,?,?)').run(sid,seq,field,Buffer.from(v,'utf16le'))
    if(!existingMarks&&!(field==='raw'&&rawAlias))fieldMarks(db,sid,seq,field,unusual?v.toWellFormed():v)
  }
  const searchable=[fields.text,fields.input,fields.path,fields.error]
  if(searchable.some(v=>v.length>=131072))sql(db,'UPDATE field_index_cursor SET long_field=1 WHERE sid=? AND long_field=0').run(sid)
  sql(db,'INSERT OR REPLACE INTO field_sizes VALUES(?,?,?,?)').run(sid,seq,JSON.stringify(meta),rowSignature(searchable))
}
export const RAW_TEXT_ALIAS='!ctx-raw-single-text-v3'
function simpleText(blocks){const b=blocks[0];return blocks.length===1&&b?.type==='text'&&typeof b.text==='string'&&b.text.length<=65536&&b.text.isWellFormed()&&Object.keys(b).join(',')==='type,text'}
function existingFields(row,db,sid){
  // V2 body was bound as SQLite TEXT, which may normalize an isolated
  // surrogate. The user-visible content blocks retained their JSON escape;
  // recover exact UTF-16 when the projection agrees after normalization.
  let body=row.body
  try{const v=texts(JSON.parse(row.raw));if(v.toWellFormed()===row.body&&v!==row.body)body=v}catch{}
  const exact=(v,field)=>{if(!db||!v.includes('\uFFFD'))return v;const bytes=utf16Slot(db,sid,row.seq,field);return bytes?Buffer.from(bytes).toString('utf16le'):v}
  return {text:body,input:exact(row.args,'input'),raw:row.raw===RAW_TEXT_ALIAS?JSON.stringify([{type:'text',text:body}]):row.raw,path:exact(row.path,'path'),error:row.error??''}
}
function refreshFields(db,sid,seq){
  const row=sql(db,"SELECT h.body,h.args,h.raw,h.path,COALESCE(d.error,'') error FROM history h LEFT JOIN details d ON d.sid=h.sid AND d.seq=h.seq WHERE h.sid=? AND h.seq=?").get(sid,seq)
  if(!row)throw Error('归档字段更新缺少原历史 #'+seq)
  putFieldSizes(db,sid,seq,existingFields(row),{rawAlias:row.raw===RAW_TEXT_ALIAS})
}
const cols=['sid','seq','win','ts','role','person','origin','door','tool','path','args','err','body','raw','callid']
function putHistory(db,s,row,detail={}) {
  // For v1 backfill, leave old rows untouched and compare original v1 columns.
  const prev=s.legacyCursor>row[1]?sql(db,'SELECT * FROM history WHERE sid=? AND seq=?').get(s.id,row[1]):null
  if(prev && cols.some((name,i)=>prev[name]!==row[i]&&(typeof row[i]!=='string'||prev[name]!==row[i].toWellFormed())))throw Error('v1 归档与宿主事件冲突 #'+row[1]+'；保留原档案')
  const alias=!prev&&detail.simpleText===true
  if(!prev){const stored=alias?row.map((v,i)=>i===13?RAW_TEXT_ALIAS:v):row;sql(db,'INSERT INTO history VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...stored)}
  sql(db,'INSERT OR IGNORE INTO details VALUES(?,?,?,?,?,?,?)').run(s.id,row[1],detail.error??'',detail.transport??'',detail.root??'',detail.parent??'',detail.sub??'')
  putFieldSizes(db,s.id,row[1],{text:row[12],input:row[10],raw:row[13],path:row[9],error:detail.error??''},{rawAlias:alias})
}
// SQLite TEXT normalizes unpaired UTF-16 code units on binding. Retain the
// exceptional exact native arguments across durable batches, even while no
// result exists yet. Reuse v3's binary field table; no schema bump required.
const utf16Slot=(db,sid,seq,field)=>sql(db,'SELECT bytes FROM field_utf16 WHERE sid=? AND seq=? AND field=?').get(sid,seq,field)?.bytes
function saveExceptionalArgs(db,sid,seq,args){
  sql(db,'INSERT OR IGNORE INTO field_utf16 VALUES(?,?,?,?)').run(sid,seq,'native-input',Buffer.from(args,'utf16le'))
}
// Older v2/v3 can have a verified result with U+FFFD instead of a lone
// surrogate if the process/batch changed between call and result. Repair
// only derived exact fields proven by the immutable host event fingerprint.
// All original history rows, fingerprints and ledger rows stay untouched.
function repairCallArgs(db,sid,e){
  const args=e.data.arguments
  saveExceptionalArgs(db,sid,e.seq,args)
  const n=sql(db,'SELECT resultseq FROM native_occurrence WHERE sid=? AND startseq=?').get(sid,e.seq)
  const result=n?n.resultseq:sql(db,"SELECT min(h.seq) seq FROM history h LEFT JOIN details d ON d.sid=h.sid AND d.seq=h.seq WHERE h.sid=? AND h.callid=? AND h.seq>? AND h.role='tool' AND COALESCE(d.transport,'native')='native'").get(sid,e.data.callId,e.seq)?.seq
  if(result==null)return
  const rec=sql(db,'SELECT h.args,h.path,f.meta FROM history h LEFT JOIN field_sizes f ON f.sid=h.sid AND f.seq=h.seq WHERE h.sid=? AND h.seq=?').get(sid,result)
  if(!rec||rec.args!==args.toWellFormed())throw Error('历史工具输入与已核验调用不符 #'+result+'；保留原档案')
  const meta=rec.meta?JSON.parse(rec.meta):null
  for(const [field,v] of [['input',args],['path',argPath(args)]]){
    if(v.isWellFormed())continue
    if(field==='path'&&rec.path!==v.toWellFormed())throw Error('历史工具路径与核验调用不符 #'+result)
    sql(db,'INSERT OR IGNORE INTO field_utf16 VALUES(?,?,?,?)').run(sid,result,field,Buffer.from(v,'utf16le'))
    if(meta?.[field])meta[field][2]=1
  }
  if(meta)sql(db,'UPDATE field_sizes SET meta=? WHERE sid=? AND seq=?').run(JSON.stringify(meta),sid,result)
}
function currentNative(db,s,id){
  const cached=s.nativeCalls?.get(id);if(cached)return cached
  const c=sql(db,'SELECT n.seq startseq,c.name,c.args FROM native_call n JOIN calls c ON c.sid=n.sid AND c.callid=n.callid WHERE n.sid=? AND n.callid=?').get(s.id,id)
  if(!c)return null
  let occurrence=sql(db,'SELECT resultseq FROM native_occurrence WHERE sid=? AND startseq=?').get(s.id,c.startseq)
  if(!occurrence){
    // V2 map entries were globally unique. Recover its actual settled result
    // before permitting a new invocation with that opaque provider id.
    const old=sql(db,"SELECT min(h.seq) seq FROM history h LEFT JOIN details d ON d.sid=h.sid AND d.seq=h.seq WHERE h.sid=? AND h.callid=? AND h.seq>? AND h.role='tool' AND COALESCE(d.transport,'native')='native'").get(s.id,id,c.startseq)
    occurrence={resultseq:old?.seq??null}
    sql(db,'INSERT INTO native_occurrence VALUES(?,?,?,?,?)').run(s.id,c.startseq,id,-1,occurrence.resultseq)
  }
  if(c.args.includes('\uFFFD')){
    const bytes=utf16Slot(db,s.id,c.startseq,'native-input')
    if(bytes)c.args=Buffer.from(bytes).toString('utf16le')
  }
  const value={...c,resultseq:occurrence.resultseq}
  s.nativeCalls?.set(id,value);return value
}
function rootStart(db,s,id){
  const root=currentNative(db,s,id)
  // Test-only/synthetic standalone dispatch logs have no native root; DSH
  // real dispatches use the exact native invocation start seq.
  return root?.startseq??-(s.step+2)
}
function localProject(db, s, e) {
  exactIds(e)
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
    const prior=currentNative(db,s,d.callId)
    if(prior&&prior.resultseq===null)throw Error('宿主在未结算调用中复用工具编号 #'+seq)
    // The maps contain the latest active invocation only. Historical result
    // rows retain their exact original args, and the occurrence journal binds
    // every invocation to its unique host event seq.
    sql(db,'INSERT INTO calls VALUES(?,?,?,?) ON CONFLICT(sid,callid) DO UPDATE SET name=excluded.name,args=excluded.args').run(sid,d.callId,d.name,d.arguments)
    sql(db,'INSERT INTO native_call VALUES(?,?,?) ON CONFLICT(sid,callid) DO UPDATE SET seq=excluded.seq').run(sid,d.callId,seq)
    sql(db,'INSERT INTO native_occurrence VALUES(?,?,?,?,NULL)').run(sid,seq,d.callId,s.step)
    if(!d.arguments.isWellFormed())saveExceptionalArgs(db,sid,seq,d.arguments)
    s.nativeCalls?.set(d.callId,{name:d.name,args:d.arguments,startseq:seq,resultseq:null})
    return
  }
  if(t==='tool/ptc-dispatch-start'||t==='tool/ptc-dispatch'){
    const {rootCallId:root,parentCallId:parent,subCallId:sub,name}=d
    if(![root,parent,sub,name].every(x=>typeof x==='string')||!Object.hasOwn(d,'arguments'))throw Error('PTC 调度字段缺失 #'+seq)
    const args=JSON.stringify(d.arguments)
    if(t.endsWith('-start')){
      const prior=sql(db,'SELECT p.startseq,o.settledseq,o.closedseq FROM ptc p LEFT JOIN ptc_occurrence o ON o.sid=p.sid AND o.startseq=p.startseq WHERE p.sid=? AND p.subcall=?').get(sid,sub)
      if(prior&&prior.settledseq==null&&prior.closedseq==null)throw Error('PTC 未结算子调用编号复用 #'+seq)
      const rs=rootStart(db,s,root)
      sql(db,'INSERT INTO ptc(sid,subcall,rootcall,parentcall,startseq,name,args) VALUES(?,?,?,?,?,?,?) ON CONFLICT(sid,subcall) DO UPDATE SET rootcall=excluded.rootcall,parentcall=excluded.parentcall,startseq=excluded.startseq,settledseq=NULL,name=excluded.name,args=excluded.args').run(sid,sub,root,parent,seq,name,args)
      sql(db,'INSERT INTO ptc_occurrence VALUES(?,?,?,?,?,?,?,NULL,NULL)').run(sid,seq,rs,root,parent,sub,name)
      putHistory(db,s,[sid,seq,s.win,time,'tool',0,'ptc-start','ptc-pending',name,argPath(args),args,0,'[PTC 调度开始；此事件不是完成证据]','[]',sub],{transport:'ptc-start',root,parent,sub})
    } else {
      const start=sql(db,'SELECT * FROM ptc WHERE sid=? AND subcall=?').get(sid,sub)
      const occurrence=start?sql(db,'SELECT * FROM ptc_occurrence WHERE sid=? AND startseq=?').get(sid,start.startseq):null
      if(!occurrence||occurrence.closedseq!==null||occurrence.rootstart!==rootStart(db,s,root))throw Error('PTC 调度根调用已关闭或改变 #'+seq)
      if(!start||start.rootcall!==root||start.parentcall!==parent||start.name!==name||start.args!==args||start.settledseq!==null)throw Error('PTC 调度没有唯一匹配的开始事件 #'+seq)
      if(!Array.isArray(d.content)||typeof d.isError!=='boolean')throw Error('PTC 结算内容不完整 #'+seq)
      sql(db,'UPDATE ptc SET settledseq=? WHERE sid=? AND subcall=?').run(seq,sid,sub)
      sql(db,'UPDATE ptc_occurrence SET settledseq=? WHERE sid=? AND startseq=?').run(seq,sid,start.startseq)
      const blocks=publicBlocks(d.content)
      putHistory(db,s,[sid,seq,s.win,time,'tool',0,'ptc','',name,argPath(args),args,d.isError?1:0,texts(blocks),JSON.stringify(blocks),sub],{transport:'ptc',root,parent,sub,error:errorText(d.error),simpleText:simpleText(blocks)})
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
  const notStarted=role==='tool'&&s.notStarted?.has(seq)
  let c=role==='tool'&&!notStarted?currentNative(db,s,toolCallId):null
  if(c&&!notStarted&&notStartedCandidate(e))throw Error('宿主未启动结果与本步骤中的请求/调用不一致 #'+seq+'；保留档案')
  if(replacement){
    // Legacy v1 recorded pruned derivative results. Match the original event
    // lineage instead of an opaque id that may have since been reused.
    for(const source of e.sourceEventSeqs??[]){
      const old=sql(db,"SELECT tool name,args,callid FROM history WHERE sid=? AND seq=? AND role='tool'").get(sid,source)
      if(old&&old.callid===toolCallId){c=old;break}
    }
  }else if(role==='tool'&&c){
    if(c.resultseq!==null)throw Error('宿主重复结算同一工具调用 #'+seq)
    sql(db,'UPDATE native_occurrence SET resultseq=? WHERE sid=? AND startseq=?').run(seq,sid,c.startseq)
    c.resultseq=seq
  }
  if(role==='tool'&&!replacement&&c?.name==='run_code'){
    const unknown=sql(db,'SELECT subcall,startseq FROM ptc_occurrence WHERE sid=? AND rootstart=? AND settledseq IS NULL AND closedseq IS NULL').all(sid,c.startseq)
    if(unknown.length&&!m.isError)s.issue='PTC 根工具成功结束却缺少子调度结算 #'+seq+'；拒绝换窗'
    if(m.isError)for(const pending of unknown){
      // Official host may synthesize a failed root result after interruption.
      // This closes the running obligation, NOT the unknown child outcome.
      sql(db,'UPDATE ptc_occurrence SET closedseq=? WHERE sid=? AND startseq=?').run(seq,sid,pending.startseq)
      const uncertainty='宿主根调度 #'+seq+' 已失败关闭；子调用未结算，可能已修改文件。先重读确认，不能作完成证据。'
      sql(db,"UPDATE details SET transport='ptc-unsettled',error=? WHERE sid=? AND seq=?").run(uncertainty,sid,pending.startseq)
      refreshFields(db,sid,pending.startseq)
    }
  }
  if(role==='tool' && c?.name==='ctx_ledger_append' && m.isError)sql(db,'UPDATE sessions SET barrier=? WHERE id=?').run(s.step,sid)
  if(role==='tool'&&!c&&!notStarted)s.issue='工具结果 #'+seq+' 缺少原调用，拒绝零摘要换窗'
  const args=c?.args??''
  putHistory(db,s,[sid,seq,s.win,time,role,person,origin,role==='user'&&!person?origin:'',c?.name??'',argPath(args),args,m.isError?1:0,texts(blocks),JSON.stringify(blocks),toolCallId],
    {transport:replacement?'derived':notStarted?'native-not-started':'native',error:errorText(d.error),root:toolCallId,simpleText:simpleText(blocks)})
}
export function imageCursor(db,sid){return sql(db,'SELECT min(i.cursor,f.cursor) cursor FROM image_index_cursor i JOIN image_forward_cursor f USING(sid) WHERE i.sid=?').get(sid)?.cursor??0}
export function imageSourceRow(db,sid,seq){
  return sql(db,'SELECT h.role,h.win,h.tool,d.transport FROM history h JOIN details d ON d.sid=h.sid AND d.seq=h.seq WHERE h.sid=? AND h.seq=?').get(sid,seq)
}
function indexImages(db,sid,e){
  const imgs=eventImages(e)
  if(!imgs.length)return
  const row=imageSourceRow(db,sid,e.seq)
  // Compare complete verified references, not just a filename or byte
  // digest (different coordinate spaces are meaningful to an image caller).
  const digest=({ref:r})=>createHash('sha256').update(JSON.stringify([r.attachmentId,r.mediaType,r.bytes,r.width,r.height,r.name,
    r.coordinateSpace?.width,r.coordinateSpace?.height,r.originalDimensions?.width,r.originalDimensions?.height])).digest('hex')
  const remember=sql(db,'INSERT OR IGNORE INTO image_forward_sources VALUES (?,?,?)')
  const known=sql(db,'SELECT 1 FROM image_forward_sources WHERE sid=? AND rootstart=? AND digest=?')
  if(row?.tool==='ctx_image'){
    if(row.transport==='ptc'||row.transport==='native')for(const img of imgs){
      // Keep v4 open connections compatible; the revised scan has its own
      // ordered marker set (old v4 markers can be from a later event).
      sql(db,'INSERT OR IGNORE INTO image_replay VALUES (?,?)').run(sid,createHash('sha256').update(img.ref.attachmentId).digest('hex'))
      remember.run(sid,-1,digest(img))
    }
    return
  }
  const nested=e.type==='tool/ptc-dispatch'&&row?.transport==='ptc'
  const outer=e.type==='tool/result'&&row?.tool==='run_code'
  const invocation=nested?sql(db,'SELECT rootstart n FROM ptc_occurrence WHERE sid=? AND settledseq=?').get(sid,e.seq)?.n:
    outer?sql(db,'SELECT startseq n FROM native_occurrence WHERE sid=? AND resultseq=?').get(sid,e.seq)?.n:null
  for(const img of imgs)if(reliableImageRow(row,img)){
    const hash=nested||outer?digest(img):null
    if(outer&&known.get(sid,-1,hash))continue // a previous ctx_image read, including a retained REPL value
    if(nested&&Number.isSafeInteger(invocation)&&invocation>=0)remember.run(sid,invocation,hash)
    if(outer&&Number.isSafeInteger(invocation)&&known.get(sid,invocation,hash)){
      // Keep the public v4 tuple readable; hide only the redundant root
      // occurrence from discovery/counts. Nested originals remain distinct.
      sql(db,'INSERT OR IGNORE INTO image_forwarded VALUES (?,?,?)').run(sid,e.seq,img.index)
    }
    sql(db,'INSERT OR IGNORE INTO image_history VALUES (?,?,?,?,?,?)').run(sid,e.seq,img.index,row.role,row.win,JSON.stringify(imageMeta(img.ref)))
  }
}
// One transaction guards every cursor advance. Verified batch callers may
// overlap: the prefix already indexed by a concurrent maintainer is skipped.
function indexVerifiedImages(db,sid,start,events){
  const at=imageCursor(db,sid),stop=start+events.length
  if(at<start||at>=stop)return
  for(let i=at-start;i<events.length;i++)indexImages(db,sid,events[i])
  for(const table of ['image_index_cursor','image_forward_cursor'])sql(db,'UPDATE '+table+' SET cursor=? WHERE sid=? AND cursor<?').run(stop,sid,stop)
}
const seen=new WeakMap()
export async function projectInline(db, session, maxSeq, trust, opts={}){
  const sid=key(session),birth=session.header?.createdAt
  if(!Number.isSafeInteger(birth)||!Number.isSafeInteger(session.seq)||typeof session.readEvents!=='function')throw Error('不支持的 DSH 日志接口/会话头')
  active(db,sid);opts.check?.()
  // Runtime's host reader may return only an explicitly bounded prefix
  // via readChunk. Other Session reads must cover their entire range.
  const read=async(a,b)=>{
    opts.check?.()
    const rows=await (opts.readChunk?opts.readChunk(a,b):opts.readEvents?opts.readEvents(a,b):session.readEvents(a,b))
    opts.check?.()
    if(!Array.isArray(rows)||!rows.length||rows.length>b-a||(!opts.readChunk&&rows.length!==b-a))throw Error('宿主日志有缺口；保留档案')
    return rows
  }
  const write=async fn=>{for(let i=0;;i++){opts.check?.();try{return tx(db,()=>{const value=fn();opts.check?.();return value})}catch(e){if(e.code!=='CTX_DB_BUSY'||i>=3)throw e;await new Promise(r=>setTimeout(r,30*(i+1)))}}}
  if(!state(db,sid)||!sql(db,'SELECT 1 FROM v2_state WHERE sid=?').get(sid)||!sql(db,'SELECT 1 FROM field_index_cursor WHERE sid=?').get(sid)||!sql(db,'SELECT 1 FROM image_index_cursor i JOIN image_forward_cursor f USING(sid) WHERE i.sid=?').get(sid)) await write(()=>{sessionBinding(db,sid,birth,true);sql(db,'INSERT OR IGNORE INTO v2_state(sid) VALUES (?)').run(sid);sql(db,'INSERT OR IGNORE INTO field_index_cursor(sid) VALUES(?)').run(sid);sql(db,'INSERT OR IGNORE INTO image_index_cursor(sid) VALUES(?)').run(sid);sql(db,'INSERT OR IGNORE INTO image_forward_cursor(sid) VALUES(?)').run(sid)})
  if(maxSeq!==undefined&&(!Number.isSafeInteger(maxSeq)||maxSeq<0||maxSeq>session.seq))throw Error('无效宿主持久化边界')
  const end=maxSeq??session.seq,initial=state(db,sid)
  if(initial.birth!==birth)throw sessionIdentityError()
  if(initial.cursor>session.seq)throw Error('宿主日志短于已归档游标；保留原档案，拒绝压缩')
  const vstate=()=>sql(db,'SELECT * FROM v2_state WHERE sid=?').get(sid)
  // On a new Session object (reopen/another process), revalidate every
  // fingerprint in the committed prefix. The same host Session guarantees
  // previously returned events are immutable; additionally verify its boundary.
  let tick=performance.now(); const yieldIfNeeded=async()=>{if(performance.now()-tick>=12){await new Promise(r=>setImmediate(r));tick=performance.now()}}
  const previous=seen.get(session),verified=vstate().cursor
  const tailAt=cursor=>cursor?sql(db,'SELECT hex(hash) tail FROM event_hash WHERE sid=? AND seq=?').get(sid,cursor-1)?.tail:null
  const staleBoundary=()=>Error('已归档游标超过本次宿主持久化边界；请重新 flush 后重试，原档案保留')
  if(initial.cursor>end||verified>end)throw staleBoundary()
  if(verified>session.seq)throw Error('宿主日志短于已校验游标；保留原档案')
  const oldOrphanIssue=issue=>typeof issue==='string'&&/^工具结果 #\d+ 缺少原调用，拒绝零摘要换窗$/.test(issue)
  const confirmUnstarted=events=>notStartedProof(events,async(a,b)=>{
    const chunk=await read(a,b)
    for(let i=0;i<chunk.length;i++){if(chunk[i].seq!==a+i)throw Error('宿主日志编号不连续');verifyHash(db,sid,chunk[i])}
    return chunk
  })
  const verifyRange=async(first,last)=>{
    for(let start=first;start<last;){
      const events=await read(start,Math.min(last,start+HOST_BATCH)),indexAt=imageCursor(db,sid)
      const indexBatch=indexAt>=start&&indexAt<start+events.length
      // Commit the first repair chunk promptly. For a long migration only,
      // combine subsequent small transport chunks in the worker before the
      // write lock. Never hold the lock across a host read or gather beyond
      // four bounded chunks; a large event travels alone or ends the group.
      if(!isMainThread&&indexBatch&&start>first&&events.length===HOST_BATCH&&start+events.length<last){
        let weight=0
        for(const e of events)weight+=estimateEvent(e,CHUNK)
        for(let n=1;n<4&&weight<CHUNK&&start+events.length<last;n++){
          const begin=start+events.length,batch=await read(begin,Math.min(last,begin+HOST_BATCH))
          for(const e of batch){events.push(e);weight+=estimateEvent(e,CHUNK)}
          if(batch.length<HOST_BATCH)break
        }
      }
      for(let i=0;i<events.length;i++)if(events[i].seq!==start+i)throw Error('宿主日志编号不连续')
      // Legacy repair is rare; already-normal rows and current-format
      // calls do not need a write transaction on reopen.
      const exceptional=events.filter(e=>e.type==='tool/call'&&typeof e.data?.arguments==='string'&&
        !e.data.arguments.isWellFormed()&&!utf16Slot(db,sid,e.seq,'native-input'))
      const oldProof=oldOrphanIssue(initial.issue)?await confirmUnstarted(events):null
      if(exceptional.length||indexBatch||oldProof?.size)await write(()=>{
        active(db,sid);for(const e of events)verifyHash(db,sid,e)
        for(const e of exceptional)repairCallArgs(db,sid,e)
        if(oldProof?.size)for(const seq of oldProof)
          sql(db,"UPDATE details SET transport='native-not-started' WHERE sid=? AND seq=? AND transport='native' AND EXISTS(SELECT 1 FROM history WHERE sid=? AND seq=? AND role='tool' AND tool='' AND args='' AND err=1)").run(sid,seq,sid,seq)
        // The same fingerprinted events used to verify the immutable
        // prefix supply missing image metadata; old SQLite raw only had
        // [image] placeholders and is never used as evidence of a ref.
        if(indexBatch)indexVerifiedImages(db,sid,start,events)
      });else for(const e of events)verifyHash(db,sid,e)
      start+=events.length;await yieldIfNeeded()
    }
  }
  if(trust&&Number.isSafeInteger(trust.cursor)&&trust.cursor>0&&trust.cursor<=verified&&
     typeof trust.tail==='string'&&sql(db,'SELECT hex(hash) tail FROM event_hash WHERE sid=? AND seq=?').get(sid,trust.cursor-1)?.tail===trust.tail){
    // A previously validated immutable prefix from the same live Session may
    // be transferred by the private worker dispatcher. Re-read its boundary,
    // and always verify any subsequently committed prefix before accepting it.
    await verifyRange(trust.cursor-1,trust.cursor)
    if(verified>trust.cursor)await verifyRange(trust.cursor,verified)
  } else if(verified && (!previous || previous.db!==db || previous.cursor!==verified||previous.tail!==tailAt(verified)))await verifyRange(0,verified)
  else if(verified){
    const [e]=await read(verified-1,verified);if(e?.seq!==verified-1)throw Error('宿主日志尾缺口');verifyHash(db,sid,e)
  }
  let verifiedThrough=verified
  for(;;){
    opts.check?.();active(db,sid)
    const st=vstate()
    if(st.cursor>end)throw staleBoundary()
    if(st.cursor>session.seq||st.cursor<verifiedThrough)throw Error('宿主日志与已归档游标不一致；保留原档案')
    // If another writer won a batch race, cursor advancement alone is not
    // proof that its events agree with THIS session instance.
    if(st.cursor>verifiedThrough){await verifyRange(verifiedThrough,st.cursor);verifiedThrough=st.cursor;continue}
    if(st.cursor>=end){
      // A previous release may have refused a genuine interrupted/forked
      // proposal as an orphan. Repair only derived state. Never clear a
      // different orphan, an uncertain successful PTC root, or an unknown
      // issue that the old last-issue string might have masked.
      const orphanId=oldOrphanIssue(st.issue)?Number(st.issue.match(/#(\d+)/)[1]):null
      if(orphanId!==null&&sql(db,"SELECT 1 FROM details WHERE sid=? AND seq=? AND transport='native-not-started'").get(sid,orphanId))await write(()=>{
        active(db,sid)
        const now=vstate();if(now.cursor!==end||now.issue!==st.issue)return
        if(sql(db,"SELECT 1 FROM history h LEFT JOIN details d ON d.sid=h.sid AND d.seq=h.seq WHERE h.sid=? AND h.role='tool' AND h.tool='' AND coalesce(d.transport,'')<>'native-not-started' LIMIT 1").get(sid))return
        if(sql(db,"SELECT 1 FROM ptc_occurrence p JOIN native_occurrence n ON n.sid=p.sid AND n.startseq=p.rootstart JOIN history h ON h.sid=p.sid AND h.seq=n.resultseq WHERE p.sid=? AND h.tool='run_code' AND h.err=0 AND (p.settledseq IS NULL OR p.settledseq>n.resultseq) LIMIT 1").get(sid))return
        sql(db,'UPDATE v2_state SET issue=NULL WHERE sid=?').run(sid)
        sql(db,'UPDATE sessions SET issue=NULL WHERE id=?').run(sid)
      })
      // Additive v2 migration: derive the compact search index from the
      // already verified original fields. Resume a partially built index.
      for(;;){
        const mark=sql(db,'SELECT cursor,fold2 FROM field_index_cursor WHERE sid=?').get(sid)
        const at=Math.min(mark.cursor,mark.fold2)
        if(at>=verifiedThrough)break
        const stop=Math.min(verifiedThrough,at+128)
        await write(()=>{
          active(db,sid)
          const current=sql(db,'SELECT cursor,fold2 FROM field_index_cursor WHERE sid=?').get(sid)
          if(current.cursor!==mark.cursor||current.fold2!==mark.fold2)return
          if(mark.cursor<stop){
            const rows=sql(db,"SELECT h.seq,h.body,h.args,h.raw,h.path,COALESCE(d.error,'') error FROM history h LEFT JOIN details d ON d.sid=h.sid AND d.seq=h.seq LEFT JOIN field_sizes f ON f.sid=h.sid AND f.seq=h.seq WHERE h.sid=? AND h.seq>=? AND h.seq<? AND f.seq IS NULL").all(sid,mark.cursor,stop)
            for(const row of rows)putFieldSizes(db,sid,row.seq,existingFields(row,db,sid),{existingMarks:true,rawAlias:row.raw===RAW_TEXT_ALIAS})
          }
          if(mark.fold2<stop){
            // Rebuild compact derived signatures only AFTER verifying the
            // original host prefix. Read at most one large text row at once;
            // raw blocks and ledger data are neither read nor rewritten.
            const ids=sql(db,'SELECT seq FROM field_sizes WHERE sid=? AND seq>=? AND seq<? AND (sig IS NULL OR length(sig)=128) ORDER BY seq').all(sid,mark.fold2,stop)
            const get=sql(db,"SELECT h.body,h.args,h.path,coalesce(d.error,'') error FROM history h LEFT JOIN details d ON d.sid=h.sid AND d.seq=h.seq WHERE h.sid=? AND h.seq=?")
            let long=false
            for(const {seq} of ids){
              const row=get.get(sid,seq)
              if(!row)throw Error('搜索索引缺少已核验的原字段 #'+seq)
              const fields=[row.body,row.args,row.path,row.error];long ||= fields.some(v=>v.length>=131072)
              sql(db,'UPDATE field_sizes SET sig=? WHERE sid=? AND seq=?').run(rowSignature(fields),sid,seq)
            }
            if(long)sql(db,'UPDATE field_index_cursor SET long_field=1 WHERE sid=?').run(sid)
          }
          sql(db,'UPDATE field_index_cursor SET cursor=max(cursor,?),fold2=max(fold2,?) WHERE sid=?').run(stop,stop,sid)
        });await yieldIfNeeded()
      }
      // A retained trusted prefix can be newer than the image index
      // (e.g. a crash during upgrade). Independently finish that gap.
      const imageAt=imageCursor(db,sid)
      if(imageAt<verifiedThrough){await verifyRange(imageAt,verifiedThrough);continue}
      active(db,sid)
      const current=state(db,sid),tail=vstate()
      // Migration backfill yields between committed batches. Another process
      // can advance the projection in that interval; never credit its cursor
      // as verified for this Session object before checking the new prefix.
      if(tail.cursor>verifiedThrough||current.cursor>verifiedThrough)continue
      if(tail.cursor!==verifiedThrough||current.cursor!==verifiedThrough||current.birth!==birth||imageCursor(db,sid)!==verifiedThrough)throw Error('归档游标在索引期间改变；保留原档案')
      opts.check?.();seen.set(session,{db,cursor:verifiedThrough,tail:tailAt(verifiedThrough)});return current
    }
    const begin=st.cursor,evs=[]
    // In a projection worker, combine up to four small transport batches
    // into one durable transaction. This reduces FULL-sync journal churn.
    // Never accumulate further after a large single event/aggregate.
    let stop=begin,weight=0
    const target=Math.min(end,begin+(isMainThread?128:512))
    while(stop<target){
      const next=Math.min(target,stop+128),batch=await read(stop,next)
      for(const e of batch){evs.push(e);weight+=estimateEvent(e,4*1024*1024)}
      stop+=batch.length
      if(weight>=2*1024*1024)break
    }
    const notStarted=await confirmUnstarted(evs)
    const wrote=await write(()=>{
      active(db,sid);const v=vstate();if(v.cursor!==begin)return false
      const s={...v,id:sid,legacyCursor:initial.cursor,nativeCalls:new Map(),notStarted}
      for(let i=0;i<evs.length;i++){
        if(evs[i].seq!==begin+i)throw Error('宿主日志编号不连续，回滚本批索引')
        localProject(db,s,evs[i]);sql(db,'INSERT INTO event_hash VALUES (?,?,?)').run(sid,evs[i].seq,jsonHash(evs[i]))
      }
      indexVerifiedImages(db,sid,begin,evs)
      sql(db,'UPDATE v2_state SET cursor=?,win=?,step=?,issue=? WHERE sid=?').run(stop,s.win,s.step,s.issue,sid)
      sql(db,'UPDATE field_index_cursor SET cursor=?,fold2=CASE WHEN fold2=? THEN ? ELSE fold2 END WHERE sid=? AND cursor=?').run(stop,begin,stop,sid,begin)
      if(stop>=initial.cursor)sql(db,'UPDATE sessions SET cursor=?,win=?,step=?,issue=? WHERE id=?').run(stop,s.win,s.step,s.issue,sid)
      return true
    });if(wrote)verifiedThrough=stop;await yieldIfNeeded()
  }
}
export async function project(db,session,maxSeq,opts={}){
  const sid=key(session),birth=session.header?.createdAt,hostSeq=session.seq,end=maxSeq??hostSeq
  if(!Number.isSafeInteger(birth)||!Number.isSafeInteger(hostSeq)||!Number.isSafeInteger(end)||end<0||end>hostSeq||typeof session.readEvents!=='function')
    throw Error('不支持的 DSH 日志接口/宿主持久化边界')
  function check(){
    opts.signal?.throwIfAborted()
    if(session.id!==sid||session.header?.createdAt!==birth||!Number.isSafeInteger(session.seq)||session.seq<hostSeq)
      throw Object.assign(Error('宿主历史或会话身份在索引期间改变，未采用旧游标'),{code:'CTX_SESSION_IDENTITY_CHANGED'})
  }
  check();active(db,sid)
  const prior=seen.get(session),old=state(db,sid),verified=sql(db,'SELECT cursor FROM v2_state WHERE sid=?').get(sid)?.cursor??0
  if(old&&old.birth!==birth)throw Object.assign(Error('同一会话编号对应不同的会话头；保留档案，不覆盖'),{code:'CTX_SESSION_IDENTITY_CHANGED'})
  if((old?.cursor??0)>hostSeq||verified>hostSeq)throw Error('宿主日志短于已归档游标；保留原档案')
  if((old?.cursor??0)>end||verified>end)throw Error('归档已超过本次宿主持久化边界；请重试，不使用超界数据')
  const saved=prior?.db===db&&prior.cursor<=verified?prior:null
  const trusted=saved?.cursor&&saved.tail&&sql(db,'SELECT hex(hash) tail FROM event_hash WHERE sid=? AND seq=?').get(sid,saved.cursor-1)?.tail===saved.tail?saved.cursor:0
  const start=trusted?Math.min(trusted-1,imageCursor(db,sid)):0
  const host=(a,b)=>session.readEvents(a,b)
  function validate(a,b,rows){
    check()
    if(!Array.isArray(rows)||rows.length!==b-a)throw Error('宿主日志有缺口；保留原档案')
    for(let i=0;i<rows.length;i++)if(!rows[i]||rows[i].seq!==a+i)throw Error('宿主日志编号不连续；保留原档案')
    return rows
  }
  let buffered,offload=end-start>HOST_BATCH
  if(!offload&&end>start){
    // Resolve a small probe only once. The same immutable host rows are
    // fingerprinted during projection; do not request them twice from DSH.
    buffered=validate(start,end,await hostRead(host,start,end,opts.signal))
    let bytes=0
    for(const e of buffered){if((bytes+=estimateEvent(e,ROUTE_BYTES))>=ROUTE_BYTES){offload=true;break}}
    // Never retain a potentially huge aggregate while a worker is queued.
    if(offload)buffered=undefined
  }
  const read=async(a,b,inWorker)=>{
    check()
    if(a<0||b>end||b<=a||b-a>HOST_BATCH)throw Error('索引请求超出宿主可靠日志边界')
    if(buffered&&a>=start&&b<=end)return buffered.slice(a-start,b-start)
    // Worker dispatcher owns its own host-read slot and abort controller.
    if(inWorker)active(db,sid)
    const rows=validate(a,b,await (inWorker?host(a,b):hostRead(host,a,b,opts.signal)))
    if(inWorker)active(db,sid)
    return rows
  }
  // With a known live Session, verify its boundary and the entire newly
  // committed gap, not the already verified prefix again on the main thread.
  const trust=trusted?{cursor:trusted,tail:saved.tail}:undefined
  if(!offload)return projectInline(db,session,end,trust,{readEvents:(a,b)=>read(a,b,false),check})
  const identity=fileIdentity(db.location())
  const {runProjectionWorker}=await import('./performance/projection-dispatch.js')
  const result=await runProjectionWorker({file:db.location(),sid,birth,hostSeq,end,trust,readEvents:(a,b)=>read(a,b,true),signal:opts.signal})
  check();active(db,sid)
  const current=state(db,sid),cursor=sql(db,'SELECT cursor FROM v2_state WHERE sid=?').get(sid)?.cursor
  const tail=result.cursor?sql(db,'SELECT hex(hash) tail FROM event_hash WHERE sid=? AND seq=?').get(sid,result.cursor-1)?.tail:null
  if(fileIdentity(db.location())!==identity||!current||current.birth!==birth||current.cursor!==result.cursor||cursor!==result.cursor||tail!==result.tail||result.cursor!==end||imageCursor(db,sid)!==result.cursor)
      throw Error('线程索引完成后归档或宿主历史发生变化；请重试，未采用旧游标')
  seen.set(session,{db,cursor:result.cursor,tail:result.tail});return current
}
export function committed(db,sid,id) {
  const h=sql(db,'SELECT h.*,v.seq summary FROM host_tx h JOIN host_summary v ON h.sid=v.sid AND h.hostid=v.hostid WHERE h.sid=? AND h.hostid=?').get(sid,id)
  return h&&Number.isSafeInteger(h.startseq)&&h.startseq<h.summary&&h.summary+1===h.checkpoint&&h.checkpoint<h.endseq&&!h.err?h:null
}
