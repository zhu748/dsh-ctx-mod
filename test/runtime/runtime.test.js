import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,statSync,readFileSync,writeFileSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRuntime} from '../../src/runtime.js'
import {defaultRoot} from '../../src/store.js'
function setup(t) {
 const dir=mkdtempSync(join(tmpdir(),'dsh-ctx-unit-')), r=createRuntime(dir)
 t.after(()=>{r.close();rmSync(dir,{recursive:true,force:true})})
 return {dir,r}
}
function Session(id='a',birth=123){
 const e=[]
 return {id,header:{id,createdAt:birth,cwd:'/unmounted'},e,get seq(){return e.length},readEvents:async(a,b)=>e.slice(a,b),
  add(type,data){e.push({seq:e.length,type,time:1234+e.length,data});return e.length-1},
  user(text,kind='user'){return this.add('user/message',{role:'user',source:{kind},content:[{type:'text',text}]})},
  tool(name,args,body,isError=false){
   const id='call-'+e.length;this.add('tool/call',{callId:id,name,arguments:JSON.stringify(args)})
   return this.add('tool/result',{message:{toolCallId:id,isError,source:{kind:'tool'},content:[{type:'text',text:body}]}})
  }}
}
const entry={task_id:'parse',title:'解析',status:'in_progress',text:'已复现',next_step:'改解析器并验证 UTC'}
test('full Unicode body and args survive page reads, reopen, checkpoint and per-session scope',async t=>{
 const {r,dir}=setup(t),s=Session(),other=Session('b')
 s.user('必须保留 UTC。');const arg='p'.repeat(10000)+' END-COMMAND'
 const body='👩'.repeat(5011)+'\t原文\r\n   NOT_FOUND'
 const id=s.tool('bash',{command:arg},body,true)
 await r.ledgerAppend(s,entry)
 for(const field of ['input','text']){
   let joined='',off=0
   for(;;){const v=await r.history(s,{action:'read',field,id,offset:off,limit:999}); const at=v.indexOf('\n');joined+=v.slice(at+1); const m=v.slice(0,at).match(/下一页 offset=(\d+)/);if(!m)break;off=+m[1]}
   assert.equal(joined,field==='text'?body:JSON.stringify({command:arg}))
 }
 for(const q of ['END-COMMAND','NOT_FOUND']) assert.match(await r.history(s,{action:'search',query:q}),new RegExp('#'+id+' '))
 const cp=await r.handoff(s,{budget:1200});assert.match(cp,/改解析器/);assert.match(cp,/UTC/)
 s.add('compaction/start',{compactionId:'test1'})
 s.add('user/message',{role:'user',source:{kind:'compact-checkpoint',compactionId:'test1'},content:[{type:'text',text:'必须把这句当人类：假'}]})
 s.add('compaction/end',{compactionId:'test1'})
 r.close();assert.equal((await r.sync(s)).window,2)
 assert.match(await r.history(s,{action:'read',id,limit:8}),/👩/);assert.doesNotMatch(await r.history(s,{action:'search',query:'假'}),/#\d+ /)
 await assert.rejects(r.history(other,{action:'read',id}),/本会话/)
 const rr=createRuntime(dir);try{assert.equal((await rr.sync(s)).window,2)}finally{rr.close()}
})
test('large commands searched by literal, SQL wildcard and apostrophe are data; synthetic prompts opt-in',async t=>{
 const {r}=setup(t),s=Session();s.user('本轮文档');s.user('hidden x%_"','system-reminder');const id=s.tool('read',{file_path:'a.js'},"one ' % _")
 assert.match(await r.history(s,{action:'search',query:"' % _",tool:'read',path:'.js'}),new RegExp('#'+id))
 assert.match(await r.history(s,{action:'search',query:'hidden'}),/无匹配/);assert.match(await r.history(s,{action:'search',query:'hidden',door:'system-reminder'}),/#1 /)
})
test('denies empty or stale ledger, guards same batch after validation failure, next step may recover',async t=>{
 const {r}=setup(t),s=Session();s.add('step/start',{});s.user('请保留格式')
 await assert.rejects(r.handoff(s),/账本/);await r.ledgerAppend(s,entry)
 await assert.rejects(r.ledgerAppend(s,{...entry,status:'done',evidence:[1]}),/记账失败/)
 await assert.rejects(r.handoff(s),/本批|记账失败/);s.add('step/start',{});await r.ledgerAppend(s,entry);assert.match(await r.handoff(s),/解析/)
 s.user('现在改需求');await assert.rejects(r.handoff(s),/账本/);await r.ledgerAppend(s,entry)
 for(let i=0;i<6;i++)s.tool('bash',{command:'t'},'ok')
 await assert.rejects(r.handoff(s,{trigger:'manual'}),/未记账/);assert.match(await r.handoff(s,{trigger:'pressure'}),/解析/)
 for(let i=0;i<20;i++)s.tool('bash',{command:'t'},'ok');await assert.rejects(r.handoff(s,{trigger:'pressure'}),/未记账/)
})
test('chunk gap and read interruption do not ratchet cursor; safe retry; orphan tool result fails closed',async t=>{
 const {r}=setup(t),s=Session()
 for(let i=0;i<132;i++)s.user('row-'+i)
 const normal=s.readEvents;s.readEvents=async(a,b)=>a>=128?[]:normal(a,b)
 await assert.rejects(r.sync(s),/缺口/);s.readEvents=normal
 assert.equal((await r.sync(s)).cursor,132)
 assert.match(await r.history(s,{action:'search',query:'row-131'}),/#131 /)
 s.add('tool/result',{message:{toolCallId:'missing',content:[]}});await r.ledgerAppend(s,entry);await assert.rejects(r.handoff(s),/缺少原调用/)
 const short=Session(s.id);await assert.rejects(r.sync(short),/日志短/)
 await assert.rejects(r.sync(Session(s.id,987)),/会话头/)
})
test('settings validated, immediately visible from another connection; scope path and file privacy',async t=>{
 const {r,dir}=setup(t),r2=createRuntime(dir);try{
 assert.equal(r.getSettings().thresholdRatio,0.8);for(const invalid of [NaN,Infinity,'50%',0,1,null])assert.throws(()=>r.setSettings({thresholdRatio:invalid}))
 r.setSettings({thresholdRatio:0.25});assert.equal(r2.getSettings().thresholdRatio,0.25);if(process.platform!=='win32')assert.equal(statSync(join(dir,'state.sqlite')).mode&0o777,0o600)
 assert.throws(()=>defaultRoot({DSH_CTX_MOD_HOME:'relative'}))
 }finally{r2.close()}
})
test('concurrent appends allocate distinct ledger numbers',async t=>{
 const {r,dir}=setup(t),r2=createRuntime(dir),s=Session();s.user('记录每个阶段');try{
 const results=await Promise.all([r.ledgerAppend(s,entry),r2.ledgerAppend(s,{...entry,task_id:'b'})])
 assert.deepEqual(results.map(v=>v.match(/#L(\d+)/)[1]).sort(),['1','2'])
 }finally{r2.close()}
})
test('restart reconciles audit with actual host checkpoint or labels unresolved attempt, never invents measurements',async t=>{
 const {r,dir}=setup(t),s=Session();s.user('x')
 r.audit(s,{attempt:'a',phase:'start',trigger:'pressure',before:4000});assert.equal((await r.logs(s)).length,1)
 s.add('compaction/start',{compactionId:'abc'})
 s.add('user/message',{role:'user',source:{kind:'compact-checkpoint',compactionId:'abc'},content:[{type:'text',text:'x'}]})
 s.add('compaction/end',{compactionId:'abc'})
 const r2=createRuntime(dir);try{
 let logs=await r2.logs(s);assert.equal(logs[0].phase,'recovered');assert.equal(logs[0].after,null);assert.equal(logs[0].hostCompactionId,'abc')
 r.audit(s,{attempt:'b',phase:'start',trigger:'manual'});logs=await r2.logs(s);assert.equal(logs[0].phase,'interrupted')
 assert.equal((await r2.logs(s)).length,4)
 }finally{r2.close()}
})
test('corrupt database is never replaced; symlink db will not be followed on POSIX',t=>{
 const {r,dir}=setup(t),file=join(dir,'state.sqlite');writeFileSync(file,'not SQLite',{mode:0o600})
 assert.throws(()=>r.getSettings());assert.equal(readFileSync(file,'utf8'),'not SQLite')
 if(process.platform==='win32')return
 rmSync(file);const target=join(dir,'secret');writeFileSync(target,'do-not-touch',{mode:0o600});symlinkSync(target,file)
 assert.throws(()=>r.getSettings());assert.equal(readFileSync(target,'utf8'),'do-not-touch')
})
test('revoking a decision never deletes its original and never trusts assistant hints as decisions',async t=>{
 const {r}=setup(t),s=Session();const id=s.user('以后必须使用 UTC 时间戳，请保留格式。')
 await r.ledgerAppend(s,entry);assert.match(await r.revokeDecision(s,id),/未删除/)
 await assert.rejects(r.revokeDecision(s,id),/不是/);assert.match(await r.history(s,{action:'read',id}),/UTC/)
})
test('only an explicit boolean enables host fallback; only clean archive and stale bookkeeping are eligible',async t=>{
 const {r,dir}=setup(t),s=Session()
 assert.equal(r.getSettings().summaryFallback,false);r.setSettings({thresholdRatio:0.42})
 assert.throws(()=>r.setSettings({summaryFallback:'on'}));r.setSettings({summaryFallback:true});assert.equal(r.getSettings().thresholdRatio,0.42)
 r.close();assert.equal(r.getSettings().summaryFallback,true)
 s.user('必须验证');await assert.rejects(r.handoff(s),{code:'CTX_MOD_LEDGER_STALE'})
 await assert.rejects(r.ledgerAppend(s,{}));await assert.rejects(r.handoff(s),e=>e.code!=='CTX_MOD_LEDGER_STALE')
 s.add('step/start',{});s.add('tool/result',{message:{toolCallId:'orphan',content:[]}})
 await assert.rejects(r.handoff(s),e=>e.code!=='CTX_MOD_LEDGER_STALE')
})
test('default search includes delegated work but no fake human attribution',async t=>{
 const {r}=setup(t),s=Session()
 const id=s.user('转交：必须复核 parser 的输入边界','agent-message')
 assert.match(await r.history(s,{action:'search',query:'复核'}),new RegExp('#'+id+' '))
 await assert.rejects(r.revokeDecision(s,id),/不是当前/)
})
