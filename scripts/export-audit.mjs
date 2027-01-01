#!/usr/bin/env node
/** Local read-only diagnostics. No credentials, network, history bodies or ledger entries are accessed. */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { defaultRoot, assertActive } from '../src/store.js'
const [sid,...extra]=process.argv.slice(2)
if(!sid||sid==='--help'||extra.length){
  console.error('用法: node scripts/export-audit.mjs <DSH-session-id> > audit.jsonl')
  process.exitCode=sid==='--help'?0:2
} else {
  let db
  try{
    db=new DatabaseSync(join(defaultRoot(),'state.sqlite'),{readOnly:true})
    assertActive(db,sid)
    const rows=db.prepare('SELECT event FROM audit WHERE sid=? ORDER BY id').iterate(sid)
    let n=0;for(const r of rows){process.stdout.write(r.event+'\n');n++}
    if(!n)console.error('本机档案中该会话尚无压缩日志。')
  }catch(e){console.error('无法只读导出：'+e.message);process.exitCode=1}
  finally{db?.close()}
}
