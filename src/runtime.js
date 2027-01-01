// Local durability, host-log projection and policy gates. Only the host engine replaces messages.
import { defaultRoot, openStore, tx, project, key, state } from './store.js'
import { prepareEntry, buildHandoff, readLedger, coverage, decisions } from './core/index.js'
const cap = (n,def,max) => Number.isInteger(n)? Math.max(1,Math.min(max,n)):def
const guid = (s,i) => s+'\0'+i
const reason = e => (e instanceof Error?e.message:String(e)).slice(0,500)
const fieldMap = {text:'body',input:'args',raw:'raw'}
const int = n => Number.isSafeInteger(n)&&n>=0
const rowShape = r => ({seq:r.seq,ts:r.ts,window:r.win,role:r.role,text:r.body,isPerson:r.person===1,origin:r.origin,
  tool:r.tool||undefined,input:r.input||undefined,args:r.args||undefined,path:r.path||undefined,isError:r.err===1,
  callId:r.callid||undefined,door:r.door||undefined})
function snapshot(db,sid,extra={}) {
  const s=state(db,sid)
  // Keep the original results in SQLite. Feed the renderer bounded previews, not gigabytes of output.
  const h=db.prepare(`SELECT seq,ts,win,role,person,origin,door,tool,path,err,callid,
    CASE WHEN role='tool' THEN substr(body,1,2400) ELSE body END body,
    substr(args,1,32768) args, substr(args,1,300) input FROM history WHERE sid=? ORDER BY seq`).all(sid).map(rowShape)
  const l=db.prepare('SELECT entry FROM ledger WHERE sid=? ORDER BY num').all(sid).map(r=>JSON.parse(r.entry))
  const revoked=db.prepare('SELECT seq FROM revocations WHERE sid=?').all(sid).map(r=>r.seq)
  return {...extra,ledger:l,history:h,window:s.win,revoked}
}
export function createRuntime(root) {
  let db
  const locked=new Map(), bad=new Map(), live=new Set()
  const store=()=>db??=openStore(root??defaultRoot())
  async function serial(s,f) {
    const k=key(s), old=locked.get(k)??Promise.resolve()
    const job=old.catch(()=>{}).then(()=>f(store(),k))
    locked.set(k,job)
    try{return await job}finally{if(locked.get(k)===job)locked.delete(k)}
  }
  function writeAudit(sid,e){
    if(typeof e.attempt!=='string'||!e.attempt||!e.phase)throw Error('日志缺少 attempt/phase')
    const at=Date.now(), rec={...e,timestamp:at}
    store().prepare('INSERT INTO audit(sid,stamp,event) VALUES(?,?,?)').run(sid,at,JSON.stringify(rec))
    return rec
  }
  function recover(db,sid) {
    // Never re-apply a checkpoint. The host owns replay; the sidecar only explains an open audit.
    const opened=db.prepare(`SELECT event FROM audit a WHERE sid=? AND json_extract(event,'$.phase')='start'
      AND NOT EXISTS(SELECT 1 FROM audit b WHERE b.sid=a.sid AND b.id>a.id
      AND json_extract(b.event,'$.attempt')=json_extract(a.event,'$.attempt') AND json_extract(b.event,'$.phase') IN ('success','failure','interrupted','recovered','no-change','skipped','error')) ORDER BY id DESC LIMIT 32`).all(sid)
    for(const row of opened) {
      const o=JSON.parse(row.event)
      if(live.has(guid(sid,o.attempt))) continue
      // Another DSH process may still own this attempt. For a live pid, only the owner's normal end closes it.
      if(o.pid&&o.pid!==process.pid){try{process.kill(o.pid,0);continue}catch(e){if(e.code!=='ESRCH')continue}}
      const boundary=o.startCursor
      const h=typeof o.hostCompactionId==='string' ? db.prepare('SELECT * FROM host_tx WHERE sid=? AND hostid=?').get(sid,o.hostCompactionId)
        : int(boundary)?db.prepare('SELECT * FROM host_tx WHERE sid=? AND startseq>=? ORDER BY startseq LIMIT 1').get(sid,boundary):null
      // Without an exact correlation, do not turn a later compaction into a success for a prior crash.
      const confirmed=h && (o.hostCompactionId===h.hostid || h.startseq===boundary) && int(h.checkpoint)&&int(h.endseq)&&!h.err
      writeAudit(sid,{attempt:o.attempt,phase:confirmed?'recovered':'interrupted',trigger:o.trigger,
        before:o.before??null,after:null,hostCompactionId:confirmed?h.hostid:undefined,
        reason:confirmed?'宿主日志证实上次检查点已提交；没有伪造压缩后的占用测量。':'上次执行缺少终态；未确认宿主提交，不重放或覆盖任何消息。'})
    }
  }
  const api={
    close(){db?.close();db=undefined},
    sync(session){return serial(session,async(db,sid)=>{const s=await project(db,session);recover(db,sid);return {window:s.win,cursor:s.cursor}})},
    getSettings(){return {thresholdRatio:store().prepare('SELECT ratio FROM prefs WHERE singleton=1').get()?.ratio??0.8,summaryFallback:store().prepare('SELECT enabled FROM fallback_policy WHERE singleton=1').get()?.enabled===1}},
    setSettings(patch={}) {
      const {thresholdRatio:r,summaryFallback:f}=patch
      if(!Object.hasOwn(patch,'thresholdRatio')&&!Object.hasOwn(patch,'summaryFallback'))throw Error('没有可保存的设置')
      if(Object.hasOwn(patch,'thresholdRatio')&&(!Number.isFinite(r)||r<0.05||r>0.95))throw Error('阈值比例须为 0.05 至 0.95（含）')
      if(Object.hasOwn(patch,'summaryFallback')&&typeof f!=='boolean') throw Error('summaryFallback 须明确设为布尔值')
      const db=store()
      return tx(db,()=>{
        if(r!==undefined)db.prepare('INSERT INTO prefs VALUES (1,?) ON CONFLICT(singleton) DO UPDATE SET ratio=excluded.ratio').run(r)
        if(f!==undefined)db.prepare('INSERT INTO fallback_policy VALUES (1,?) ON CONFLICT(singleton) DO UPDATE SET enabled=excluded.enabled').run(f?1:0)
        return api.getSettings()
      })
    },
    ledgerAppend(session,input,opts={}){return serial(session,async(db,sid)=>{
      const s=await project(db,session)
      try {
        // Cross-process optimistic check: do not hold a SQLite write lock over I/O.
        for(let retry=0;retry<3;retry++){
          const snap=snapshot(db,sid,{cwd:opts.cwd??session.header?.cwd,readWorkspaceText:opts.readWorkspaceText,localFiles:false})
          const entry=await prepareEntry(input,snap)
          const wrote=tx(db,()=>{
            const last=db.prepare('SELECT MAX(num) n FROM ledger WHERE sid=?').get(sid).n??0
            if(last!==snap.ledger.length || state(db,sid).win!==snap.window)return false
            db.prepare('INSERT INTO ledger VALUES (?,?,?)').run(sid,entry.seq,JSON.stringify(entry));return true
          })
          if(wrote)return '已记账 #L'+entry.seq+' · '+entry.task_id+' · '+entry.status+'（窗口 '+entry.window+'）'
        }
        throw Error('并发记账冲突，请重试')
      }catch(e){
        bad.set(sid,s.step)
        db.prepare('UPDATE sessions SET barrier=? WHERE id=?').run(s.step,sid)
        throw Error('记账失败，本批压缩已暂停：'+reason(e),{cause:e})
      }
    })},
    revokeDecision(session,seq){return serial(session,async(db,sid)=>{
      if(!int(seq))throw Error('需提供有效用户决定编号')
      await project(db,session)
      const snap=snapshot(db,sid)
      if(!decisions(snap.history,snap.revoked).some(d=>d.seq===seq))throw Error('该编号不是当前仍生效的用户决定')
      db.prepare('INSERT INTO revocations VALUES(?,?,?)').run(sid,seq,Date.now())
      return '决定 #'+seq+' 已从后续交接撤下；原文未删除。'
    })},
    ledgerRead(session,input={}) {return serial(session,async(db,sid)=>{await project(db,session);return readLedger(snapshot(db,sid),input)})},
    history(session,input={}) {return serial(session,async(db,sid)=>{
      const s=await project(db,session)
      if(input.action==='read'){
        const col=Object.hasOwn(fieldMap,input.field??'text')?fieldMap[input.field??'text']:null
        if(!col||!int(input.id))throw Error('read 需要 id 和有效 field: text/input/raw')
        const r=db.prepare('SELECT '+col+' AS val FROM history WHERE sid=? AND seq=?').get(sid,input.id)
        if(!r)throw Error('本会话没有可读的历史 #'+input.id)
        const start=input.offset??0
        if(!int(start)||start>r.val.length)throw Error('offset 超出本条字段的范围')
        let end=Math.min(r.val.length,start+cap(input.limit,4000,8192))
        if(end>start&&end<r.val.length && /[\uD800-\uDBFF]/.test(r.val[end-1]))end=end===start+1?end+1:end-1
        return '#'+input.id+' '+(input.field??'text')+' ['+start+','+end+')/'+r.val.length+(end<r.val.length?'；下一页 offset='+end:'；完')+'\n'+r.val.slice(start,end)
      }
      if(input.action!=='search')throw Error('action 必须为 search 或 read')
      const clauses=['sid=?'],args=[sid]
      if(input.query){clauses.push("(instr(lower(body),lower(?))>0 OR instr(lower(args),lower(?))>0 OR instr(lower(path),lower(?))>0)");args.push(input.query,input.query,input.query)}
      for(const k of ['role','tool','door']) if(input[k]){clauses.push(k+'=?');args.push(input[k])}
      if(!input.door)clauses.push("door IN ('','agent-message','team-message')")
      if(!input.tool)clauses.push("tool NOT IN ('ctx_history','ctx_context','ctx_ledger_read','ctx_ledger_append')")
      if(input.path){clauses.push('instr(path,?)>0');args.push(input.path)}
      const limit=cap(input.limit,20,100)
      const lookup=(range,vs)=>db.prepare("SELECT seq,win,role,tool,path,err,substr(body,1,180) preview FROM history WHERE "+clauses.join(' AND ')+' AND '+range+' ORDER BY seq DESC LIMIT ?').all(...args,...vs,limit)
      let rows,scope
      if(input.window!==undefined){if(!int(input.window)||input.window<1)throw Error('无效窗口编号');rows=lookup('win=?',[input.window]);scope='窗口 '+input.window}
      else {
        const lo=Math.max(1,s.win-2);rows=lookup('win>=?',[lo]);scope='窗口 '+lo+'–'+s.win
        if(!rows.length && lo>1){rows=lookup('win<?',[lo]);scope='全部窗口 1–'+s.win}
      }
      return scope+'：'+(rows.length?'\n'+rows.map(r=>'#'+r.seq+' w'+r.win+' '+r.role+(r.tool?' '+r.tool:'')+(r.err?' [错误]':'')+' '+r.path+' '+r.preview.replace(/\s+/g,' ')).join('\n'):'无匹配')
    })},
    handoff(session,options={}) {return serial(session,async(db,sid)=>{
      options.signal?.throwIfAborted()
      const s=await project(db,session); recover(db,sid)
      if(s.issue)throw Error(s.issue)
      if(s.barrier===s.step || bad.get(sid)===s.step)throw Error('最近一批记账失败；等下一次模型请求并补记后重试')
      const snap=snapshot(db,sid,{cwd:options.cwd??session.header?.cwd,readWorkspaceText:options.readWorkspaceText,localFiles:false,
        budget:options.budget,agents:options.agents,isMidTurn:options.isMidTurn})
      const c=coverage(snap)
      const strict=['model','model-request','manual','user'].includes(options.trigger)
      if(!c.fresh||c.steps>(strict?5:25)||(strict&&c.unbookedWrites.length))throw Object.assign(Error('账本未覆盖当前工作：当前窗口最近用户请求之后须有效记账；未记账工具 '+c.steps+' 条，未记账写操作 '+c.unbookedWrites.length+' 项。未批准无摘要换窗。'),{code:'CTX_MOD_LEDGER_STALE'})
      const out=await buildHandoff(snap)
      options.signal?.throwIfAborted()
      return out
    })},
    audit(session,e){const sid=key(session),k=guid(sid,e.attempt)
      const r=writeAudit(sid,e.phase==='start'?{...e,startCursor:session.seq,pid:process.pid}:e)
      if(e.phase==='start')live.add(k)
      else if(['success','failure','interrupted','recovered','no-change','error','skipped'].includes(e.phase))live.delete(k)
      return r
    },
    logs(session,limit=20){return serial(session,async(db,sid)=>{await project(db,session);recover(db,sid)
      return db.prepare('SELECT event FROM audit WHERE sid=? ORDER BY id DESC LIMIT ?').all(sid,cap(limit,20,200)).map(r=>JSON.parse(r.event))
    })},
  }
  return api
}
export const runtime=createRuntime()
