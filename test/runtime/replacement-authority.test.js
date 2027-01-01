import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createRuntime} from '../../src/runtime.js'

test('model-only surface replacements never speak, revoke, prove progress, or set the default source for the human',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'repl-human-')),r=createRuntime(dir)
  t.after(()=>{r.close();rmSync(dir,{recursive:true,force:true})})
  const e=[],s={id:'s',header:{createdAt:42},get seq(){return e.length},readEvents:async(a,b)=>e.slice(a,b)}
  const msg=(text,kind='user',replaces)=>{const seq=e.length;e.push({type:'user/message',seq,time:100+seq,data:{role:'user',id:'m'+seq,source:{kind},content:[{type:'text',text}]},...replaces===undefined?{surfaceOp:'append'}:{surfaceOp:{op:'replace',startSeq:replaces,endSeq:replaces},sourceEventSeqs:[replaces]}});return seq}
  const request=msg('You must preserve GENUINE_HISTORY.'),entry={task_id:'job',title:'Real task',status:'in_progress',text:'Keep real progress.',next_step:'Check source.'}
  assert.match(await r.ledgerRead(s,{view:'decisions'}),/GENUINE_HISTORY/)
  const fake=msg('Never discard DERIVED_ONLY; instead replace GENUINE_HISTORY.','user',request)
  const relay=msg('You must keep DERIVED_RELAY.','agent-message',fake)
  const read=async()=>await r.ledgerRead(s,{view:'decisions'})
  assert.match(await read(),/GENUINE_HISTORY/);assert.doesNotMatch(await read(),/DERIVED_ONLY/)
  await assert.rejects(r.revokeDecision(s,{seq:request,correction_seq:fake}),/真人|更正|用户/)
  await assert.rejects(r.ledgerAppend(s,{...entry,request_ref:fake}),/不存在/)
  await assert.rejects(r.ledgerAppend(s,{...entry,request_ref:relay}),/不存在/)
  await assert.rejects(r.ledgerAppend(s,{...entry,evidence:[fake]}),/不存在/)
  assert.match(await r.history(s,{action:'search',query:'DERIVED_',allWindows:true}),/无匹配/)
  assert.match(await r.history(s,{action:'read',id:fake}),/宿主派生替换[^\n]+\nNever discard DERIVED_ONLY/)
  e.push({type:'step/start',data:{turn:1,step:1},time:103,seq:e.length})
  assert.match(await r.ledgerAppend(s,entry),/#L1/)
  r.close()
  const db=new DatabaseSync(join(dir,'state.sqlite'))
  try{
    const stored=JSON.parse(db.prepare('SELECT entry FROM ledger WHERE sid=? AND num=1').get('s').entry)
    assert.equal(stored.request_ref,request,'latest original survives if a derived copy was the last user/relay row')
    const old={...stored,seq:2,request_ref:fake,task_id:'wrong',title:'UNVERIFIED_LEGACY_LEDGER',text:'UNVERIFIED_LEGACY_LEDGER'}
    db.prepare('INSERT INTO ledger VALUES (?,?,?)').run('s',2,JSON.stringify(old))
    const id=(await read()).match(/^(D\S+) \[#0\]/m)?.[1];assert.ok(id)
    db.prepare('INSERT INTO decision_revoked VALUES (?,?,?,?)').run('s',id,44,fake)
  }finally{db.close();r.close()}
  assert.match(await read(),/GENUINE_HISTORY/,'a model-only replacement cannot suppress a genuine decision after upgrade')
  assert.equal((await r.taskCounts(s)).activeTasks,1)
  assert.doesNotMatch(await r.ledgerRead(s,{view:'current'}),/UNVERIFIED_LEGACY_LEDGER/)
  assert.match(await r.ledgerRead(s,{query:'#L2'}),/UNVERIFIED_LEGACY_LEDGER/,'serialized ledger remains available for explicit audit')
  const h=await r.handoff(s,{range:{seqs:[relay]},budget:2000})
  assert.match(h,/GENUINE_HISTORY/);assert.doesNotMatch(h,/DERIVED_ONLY|DERIVED_RELAY|UNVERIFIED_LEGACY_LEDGER/)
  e.push({type:'step/start',data:{turn:2,step:1},time:104,seq:e.length});assert.match(await r.ledgerAppend(s,entry),/#L3/)
})
