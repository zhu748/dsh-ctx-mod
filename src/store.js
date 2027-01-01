// Session IDs are SQL values, never path fragments. No network; no destructive migration.
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, lstatSync, openSync, closeSync, constants } from 'node:fs'
import { join, isAbsolute, resolve } from 'node:path'
import { homedir } from 'node:os'
export function defaultRoot(env = process.env) {
  const expand = p => p === '~' ? homedir() : p?.startsWith('~/') ? join(homedir(), p.slice(2)) : p
  if (env.DSH_CTX_MOD_HOME?.trim()) {
    const root = expand(env.DSH_CTX_MOD_HOME.trim())
    if (!isAbsolute(root)) throw Error('DSH_CTX_MOD_HOME 须为绝对路径')
    return root
  }
  return join(resolve(expand(env.DSH_HOME?.trim()) || join(homedir(), '.dsh')), 'data', 'ctx-mod')
}
const schema = `
CREATE TABLE IF NOT EXISTS prefs (singleton INTEGER PRIMARY KEY CHECK(singleton=1),ratio REAL NOT NULL CHECK(ratio BETWEEN 0.05 AND 0.95));
CREATE TABLE IF NOT EXISTS fallback_policy (singleton INTEGER PRIMARY KEY CHECK(singleton=1),enabled INTEGER NOT NULL CHECK(enabled IN (0,1)));
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY,birth INTEGER NOT NULL,cursor INTEGER NOT NULL DEFAULT 0,win INTEGER NOT NULL DEFAULT 1,step INTEGER NOT NULL DEFAULT -1,barrier INTEGER,issue TEXT);
CREATE TABLE IF NOT EXISTS calls (sid TEXT NOT NULL,callid TEXT NOT NULL,name TEXT NOT NULL,args TEXT NOT NULL,PRIMARY KEY(sid,callid));
CREATE TABLE IF NOT EXISTS history (sid TEXT NOT NULL,seq INTEGER NOT NULL,win INTEGER NOT NULL,ts INTEGER NOT NULL,role TEXT NOT NULL,person INTEGER NOT NULL,origin TEXT NOT NULL,door TEXT NOT NULL,tool TEXT NOT NULL,path TEXT NOT NULL,args TEXT NOT NULL,err INTEGER NOT NULL,body TEXT NOT NULL,raw TEXT NOT NULL,callid TEXT NOT NULL,PRIMARY KEY(sid,seq));
CREATE INDEX IF NOT EXISTS history_window ON history(sid,win,seq);
CREATE TABLE IF NOT EXISTS ledger (sid TEXT NOT NULL,num INTEGER NOT NULL,entry TEXT NOT NULL,PRIMARY KEY(sid,num));
CREATE TABLE IF NOT EXISTS revocations (sid TEXT NOT NULL,seq INTEGER NOT NULL,stamp INTEGER NOT NULL,PRIMARY KEY(sid,seq));
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, sid TEXT NOT NULL,stamp INTEGER NOT NULL,event TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_session ON audit(sid,id);
CREATE TABLE IF NOT EXISTS host_tx (sid TEXT NOT NULL,hostid TEXT NOT NULL,startseq INTEGER,endseq INTEGER,checkpoint INTEGER,err TEXT,PRIMARY KEY(sid,hostid));
`
export function openStore(root) {
  mkdirSync(root,{recursive:true,mode:0o700})
  const st=lstatSync(root)
  if(!st.isDirectory() || st.isSymbolicLink() || (process.platform!=='win32' && (st.mode&0o077))) throw Error('插件数据目录必须为非符号链接的私有目录（POSIX 0700）')
  const file=join(root,'state.sqlite')
  const fd=openSync(file,constants.O_CREAT|constants.O_RDWR|(constants.O_NOFOLLOW??0),0o600)
  closeSync(fd)
  const fs=lstatSync(file)
  if(!fs.isFile()||fs.nlink!==1||(process.platform!=='win32' && (fs.mode&0o077))) throw Error('插件数据库必须为私有普通文件（POSIX 0600）')
  const db=new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;')
    const {user_version:v}=db.prepare('PRAGMA user_version').get()
    if(v!==0 && v!==1) throw Error('不支持的插件数据库版本：'+v)
    db.exec('BEGIN IMMEDIATE;'+schema+'PRAGMA user_version=1; COMMIT;')
    return db
  } catch(e) {db.close();throw e}
}
export function tx(db,fn){
  db.exec('BEGIN IMMEDIATE')
  try {const v=fn();db.exec('COMMIT');return v}
  catch(e) {try{db.exec('ROLLBACK')}catch{};throw e}
}
export function key(session){
  if(!session || typeof session.id!=='string' || !session.id)throw Error('缺少有效的 DSH 会话')
  return session.id
}
export function state(db,sid){return db.prepare('SELECT * FROM sessions WHERE id=?').get(sid)}
function texts(blocks) {
  return blocks.map(b=>b.type==='text'?b.text: b.type==='tool-call'?'[tool-call '+b.name+']': '['+b.type+']').join('\n')
}
function argPath(args) {try {const a=JSON.parse(args);return [a?.path,a?.file_path,a?.filePath,a?.target_file].find(x=>typeof x==='string')??''}catch{return ''}}
function localProject(db, s, e) {
  const {type:t,data:d,seq,time}=e, sid=s.id
  if(!d || !Number.isSafeInteger(seq)||!Number.isFinite(time))throw Error('宿主日志记录不完整 #'+seq)
  if(t==='step/start'){s.step=seq;return}
  if(t==='tool/call'){
    if(typeof d.callId!=='string'||typeof d.arguments!=='string'||typeof d.name!=='string')throw Error('宿主工具调用字段不全 #'+seq)
    db.prepare('INSERT INTO calls VALUES (?,?,?,?) ON CONFLICT(sid,callid) DO UPDATE SET name=excluded.name,args=excluded.args').run(sid,d.callId,d.name,d.arguments);return
  }
  if(t==='compaction/start'){
    db.prepare('INSERT INTO host_tx(sid,hostid,startseq) VALUES(?,?,?) ON CONFLICT(sid,hostid) DO UPDATE SET startseq=excluded.startseq').run(sid,d.compactionId,seq);return
  }
  if(t==='compaction/end'){
    db.prepare('INSERT INTO host_tx(sid,hostid,endseq,err) VALUES(?,?,?,?) ON CONFLICT(sid,hostid) DO UPDATE SET endseq=excluded.endseq,err=excluded.err').run(sid,d.compactionId,seq,d.error??null);return
  }
  let m
  if(t==='user/message')m=d
  else if(t==='assistant/message'||t==='tool/result')m=d.message
  else return
  if(!m || !Array.isArray(m.content))throw Error('宿主消息缺少 content #'+seq)
  const origin=m.source?.kind??'unknown'
  if(t==='user/message'&&origin==='compact-checkpoint'){
    db.prepare('INSERT INTO host_tx(sid,hostid,checkpoint) VALUES(?,?,?) ON CONFLICT(sid,hostid) DO UPDATE SET checkpoint=excluded.checkpoint').run(sid,m.source.compactionId,seq)
    s.win++
    return // checkpoints are derived material, never user decisions or a second copy of history
  }
  const role=t==='tool/result'?'tool':t.split('/')[0]
  const person=role==='user'&&origin==='user'?1:0
  const blocks=m.content.filter(b=>b&&typeof b==='object'&&b.type!=='reasoning'&&b.type!=='thinking'&&b.type!=='redacted-thinking')
    .map(b=>b.type==='image'?{type:'image',mediaType:b.mediaType??b.mimeType??'image'}:b)
  const toolCallId=m.toolCallId??m.source?.callId??''
  const c=role==='tool'?db.prepare('SELECT name,args FROM calls WHERE sid=? AND callid=?').get(sid,toolCallId):null
  if(role==='tool' && c?.name==='ctx_ledger_append' && m.isError)db.prepare('UPDATE sessions SET barrier=? WHERE id=?').run(s.step,sid)
  if(role==='tool'&&!c)s.issue='工具结果 #'+seq+' 缺少原调用，拒绝零摘要换窗'
  const args=c?.args??''
  const body=texts(blocks)
  // Keep text, command arguments and model-facing structured blocks. Never index private tool meta or model reasoning streams.
  db.prepare('INSERT INTO history VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(sid,seq,s.win,time,role,person,origin,role==='user'&&!person?origin:'',c?.name??'',argPath(args),args,m.isError?1:0,body,JSON.stringify(blocks),toolCallId)
}
export async function project(db, session){
  const sid=key(session), birth=session.header?.createdAt
  if(!Number.isSafeInteger(birth)||!Number.isSafeInteger(session.seq)||typeof session.readEvents!=='function')throw Error('不支持的 DSH 日志接口/会话头')
  db.prepare('INSERT OR IGNORE INTO sessions(id,birth) VALUES (?,?)').run(sid,birth)
  const end=session.seq
  for(;;){
    const st=state(db,sid)
    if(st.birth!==birth)throw Error('同一会话编号对应不同的会话头；保留档案，不覆盖')
    if(st.cursor>end) {
      if(st.cursor<=session.seq) return st // another caller synced a later snapshot
      throw Error('宿主日志短于已归档游标；保留原档案，拒绝压缩')
    }
    if(st.cursor===end)return st
    const begin=st.cursor,stop=Math.min(end,begin+128)
    const evs=await session.readEvents(begin,stop)
    if(!Array.isArray(evs)||evs.length!==stop-begin)throw Error('宿主日志有缺口，尚未推进游标')
    tx(db,()=>{
      const s=state(db,sid)
      if(s.cursor!==begin)return
      for(let i=0;i<evs.length;i++){
        if(evs[i].seq!==begin+i)throw Error('宿主日志编号不连续，回滚本批索引')
        localProject(db,s,evs[i])
      }
      db.prepare('UPDATE sessions SET cursor=?,win=?,step=?,issue=? WHERE id=?').run(stop,s.win,s.step,s.issue,sid)
    })
  }
}
