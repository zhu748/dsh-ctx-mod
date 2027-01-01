#!/usr/bin/env node
/** Read-only raw diagnostic export. No credentials, network, history bodies or ledger entries are accessed. */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { once } from 'node:events'
import { defaultRoot, assertActive } from '../src/store.js'
import { fileIdentity } from '../src/performance/dispatch.js'
const [sid,...extra]=process.argv.slice(2)
if(!sid||sid==='--help'||extra.length){
  console.error('用法: node scripts/export-audit.mjs <DSH-session-id> > audit.jsonl')
  console.error('导出原始压缩审计，不代表当前宿主已验证成功；核实状态请用 DSH 内 /ctx-mod logs 或 Web 面板。')
  process.exitCode=sid==='--help'?0:2
} else {
  let db,n=0,outputError
  // A slow pipe may hold output for arbitrarily long. Never enqueue the entire
  // archive or skip a deletion/identity fence while waiting for its consumer.
  process.stdout.on('error',error=>{outputError=error;process.exitCode=1})
  try{
    const p=join(defaultRoot(),'state.sqlite'),identity=fileIdentity(p)
    db=new DatabaseSync(p,{readOnly:true})
    const check=()=>{
      if(fileIdentity(p)!==identity)throw Error('归档文件身份发生变化；已停止导出')
      assertActive(db,sid)
    }
    check()
    // Bounded, newest-independent snapshot. No long-held read transaction;
    // check pending deletion and identity before every page and its output.
    const last=db.prepare('SELECT max(id) AS id FROM audit WHERE sid=?').get(sid)?.id??0
    const page=db.prepare('SELECT id,event FROM audit WHERE sid=? AND id>? AND id<=? ORDER BY id LIMIT 64')
    let cursor=0
    while(cursor<last){
      check()
      const rows=page.all(sid,cursor,last)
      check()
      if(!rows.length)break
      for(const r of rows){
        const event=JSON.parse(r.event)
        if(!event||typeof event!=='object'||Array.isArray(event))throw Error('审计记录格式无效')
        if(outputError)throw outputError
        const ready=process.stdout.write(JSON.stringify({...event,auditId:r.id})+'\n')
        n++;cursor=r.id
        if(!ready){
          await once(process.stdout,'drain')
          if(outputError)throw outputError
          check()
        }
      }
    }
    check()
    if(outputError)throw outputError
    if(!n)console.error('本机档案中该会话尚无压缩日志。')
    else console.error('已只读导出原始压缩审计；请勿把未经宿主重新核实的 success 当作当前成功，分享前检查错误细节。')
  }catch(e){
    console.error('无法完成只读导出：'+e.message+(n?'；请丢弃这次不完整的输出。':''))
    process.exitCode=1
  } finally {db?.close()}
}
