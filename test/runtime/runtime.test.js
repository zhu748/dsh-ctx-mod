import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,statSync,readFileSync,writeFileSync,symlinkSync,readdirSync,mkdirSync,renameSync,copyFileSync} from 'node:fs'
import {tmpdir,homedir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {createRuntime} from '../../src/runtime.js'
import {defaultRoot,markPendingDeletion} from '../../src/store.js'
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
 assert.equal(r.getSettings().thresholdRatio,0.4);for(const invalid of [NaN,Infinity,'50%',0,1,null])assert.throws(()=>r.setSettings({thresholdRatio:invalid}))
 r.setSettings({thresholdRatio:0.25});assert.equal(r2.getSettings().thresholdRatio,0.25);if(process.platform!=='win32')assert.equal(statSync(join(dir,'state.sqlite')).mode&0o777,0o600)
 assert.throws(()=>defaultRoot({DSH_CTX_MOD_HOME:'relative'}))
 }finally{r2.close()}
})
test('missing threshold stays unset across restarts; explicit old default survives reopen and stale CAS',t=>{
 const {r,dir}=setup(t),s=Session()
 r.setSettings({summaryFallback:true},s);r.close()
 const stored=()=>{
   const db=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true})
   try{return db.prepare('SELECT ratio FROM prefs WHERE singleton=1').get()?.ratio}finally{db.close()}
 }
 assert.equal(stored(),undefined)
 assert.deepEqual(r.getSettings(s),{thresholdRatio:.4,summaryFallback:true})
 assert.throws(()=>r.setSettings({thresholdRatio:.63,expectedThresholdRatio:.8},s),/另一客户端/)
 r.close();assert.equal(stored(),undefined)
 r.setSettings({thresholdRatio:.8,expectedThresholdRatio:.4},s);r.close()
 assert.equal(stored(),.8);assert.equal(r.getSettings(Session('other')).thresholdRatio,.8)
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
 s.add('compaction/start',{compactionId:'abc'});r.audit(s,{attempt:'a',phase:'host-start',hostCompactionId:'abc'})
 s.add('compaction/summary',{compactionId:'abc',shadowedSeqs:[0]})
 s.add('user/message',{role:'user',source:{kind:'compact-checkpoint',compactionId:'abc'},content:[{type:'text',text:'x'}]})
 s.add('compaction/end',{compactionId:'abc'})
 r.close();const r2=createRuntime(dir);try{
 let logs=await r2.logs(s);assert.equal(logs[0].phase,'recovered');assert.equal(logs[0].after,null);assert.equal(logs[0].hostCompactionId,'abc')
 r.audit(s,{attempt:'b',phase:'start',trigger:'manual'});r.close();logs=await r2.logs(s);assert.equal(logs[0].phase,'interrupted')
 assert.equal((await r2.logs(s)).length,5)
 // Reopening a same-birth, diverged Session invalidates a recovery assertion
 // too; the raw recovery evidence remains untouched in the audit journal.
 const diverged=Session();diverged.e.push(...structuredClone(s.e));diverged.e[0].data.content[0].text='not the same source'
 const stale=(await r2.logs(diverged)).find(row=>row.attempt==='a'&&row.previousPhase==='recovered')
 assert.ok(stale);assert.equal(stale.phase,'unverified-recovery');assert.equal(stale.after,null)
 assert.match(stale.previousReason,/宿主日志证实/)
 assert.ok((await r2.logs(s)).some(row=>row.phase==='recovered'&&row.hostCompactionId==='abc'))

 }finally{r2.close()}
})
test('corrupt database is never replaced; symlink db will not be followed on POSIX',t=>{
 const {r,dir}=setup(t),file=join(dir,'state.sqlite');writeFileSync(file,'not SQLite',{mode:0o600})
 assert.throws(()=>r.getSettings());assert.equal(readFileSync(file,'utf8'),'not SQLite')
 if(process.platform==='win32')return
 rmSync(file);const target=join(dir,'secret');writeFileSync(target,'do-not-touch',{mode:0o600});symlinkSync(target,file)
 assert.throws(()=>r.getSettings());assert.equal(readFileSync(target,'utf8'),'do-not-touch')
})
test('revoking a decision requires later human evidence and keeps original',async t=>{
 const {r}=setup(t),s=Session();const id=s.user('以后必须使用 UTC 时间戳，请保留格式。')
 await r.ledgerAppend(s,entry)
 await assert.rejects(r.revokeDecision(s,{seq:id,correctionSeq:id}),/更正|撤销|决定/)
 const correction=s.user('撤销之前必须使用 UTC 时间戳的要求。')
 // Exact correction mapping/ID validation exercised by the core suite.
 await assert.rejects(r.revokeDecision(s,{id:'unknown-decision-id',correctionSeq:correction}),/更正|撤销|决定/)
 assert.match(await r.history(s,{action:'read',id}),/UTC/)
})
test('only an explicit boolean enables host fallback; only clean archive and stale bookkeeping are eligible',async t=>{
 const {r,dir}=setup(t),s=Session()
 assert.equal(r.getSettings().summaryFallback,false);r.setSettings({thresholdRatio:0.42})
 assert.throws(()=>r.setSettings({summaryFallback:'on'},s));r.setSettings({summaryFallback:true},s);assert.equal(r.getSettings().thresholdRatio,0.42);assert.equal(r.getSettings(Session('other')).summaryFallback,false)
 r.close();assert.equal(r.getSettings(s).summaryFallback,true);assert.equal(r.getSettings().summaryFallback,false)
 s.user('必须验证');await assert.rejects(r.handoff(s),{code:'CTX_MOD_LEDGER_STALE'})
 await assert.rejects(r.ledgerAppend(s,{}));await assert.rejects(r.handoff(s),e=>e.code!=='CTX_MOD_LEDGER_STALE')
 s.add('step/start',{});s.add('tool/result',{message:{toolCallId:'orphan',content:[]}})
 await assert.rejects(r.handoff(s),e=>e.code!=='CTX_MOD_LEDGER_STALE')
})
test('default search includes delegated work but no fake human attribution',async t=>{
 const {r}=setup(t),s=Session()
 const id=s.user('转交：必须复核 parser 的输入边界','agent-message')
 assert.match(await r.history(s,{action:'search',query:'复核'}),new RegExp('#'+id+' '))
 await assert.rejects(r.revokeDecision(s,{seq:id,correctionSeq:id}),/决定|更正|撤销/)
})
function ptcStart(s,sub,name,args,root='root'){return s.add('tool/ptc-dispatch-start',{rootCallId:root,parentCallId:root,subCallId:sub,name,arguments:args})}
function ptcSettle(s,sub,name,args,text,root='root',isError=false){return s.add('tool/ptc-dispatch',{rootCallId:root,parentCallId:root,subCallId:sub,name,arguments:args,content:[{type:'text',text}],isError})}
test('PTC settled IDs provide exact evidence, pending nested write cannot be compressed, later write requires rebooking',async t=>{
 const {r}=setup(t),s=Session();s.add('step/start',{});s.user('继续开发')
 const root=s.add('tool/call',{callId:'root',name:'run_code',arguments:'{}'})
 const body='原文👩 '+('line '.repeat(1200))+' END_MARKER'
 ptcStart(s,'sub1','read',{path:'/unmounted/a.js'});const res=ptcSettle(s,'sub1','read',{path:'/unmounted/a.js'},body)
 assert.match(await r.history(s,{action:'search',tool:'read',query:'END_MARKER'}),new RegExp('#'+res+' .*offset='))
 assert.match(await r.history(s,{action:'read',id:res,field:'input'}),/unmounted/)
 assert.match(await r.history(s,{action:'read',id:res,offset:body.length-12}),/END_MARKER/)
 await r.ledgerAppend(s,entry)
 ptcStart(s,'sub2','write',{path:'/unmounted/a.js',content:'new'})
 await assert.rejects(r.handoff(s,{trigger:'manual'}),/未结算/)
 ptcSettle(s,'sub2','write',{path:'/unmounted/a.js',content:'new'},'ok')
 s.add('tool/result',{message:{toolCallId:'root',source:{kind:'tool'},content:[{type:'text',text:'wrapper'}]}})
 await assert.rejects(r.handoff(s,{trigger:'manual'}),/未记账/)
 await r.ledgerAppend(s,entry);assert.match(await r.handoff(s,{trigger:'manual'}),/解析/)
 assert.ok(root<res)
})
test('long anchor is fetched from exact PTC read after async settlement; not from bounded preview',async t=>{
 const {r}=setup(t),s=Session();s.add('step/start',{});s.user('修改测试文件')
 const args={path:'/unmounted/a.js'},body='<path>/unmounted/a.js</path>\n<type>file</type>\n<content>\n'+Array.from({length:100},(_,i)=>(i+1)+': '+('a'.repeat(50))+(i===89?' EXACT_ANCHOR':'' )).join('\n')+'\n</content>'
 ptcStart(s,'r','read',args);ptcStart(s,'ledger','ctx_ledger_append',{})
 setTimeout(()=>ptcSettle(s,'r','read',args,body),50)
 await r.ledgerAppend(s,{...entry,anchors:[{path:'/unmounted/a.js',match:'EXACT_ANCHOR',note:'修改这里'}]})
 const cp=await r.handoff(s,{budget:2200});assert.match(cp,/EXACT_ANCHOR/)
})
test('same length replacement after reopen is blocked and former success invalidated',async t=>{
 const {r,dir}=setup(t),s=Session();s.user('要求必须 UTC');await r.ledgerAppend(s,entry)
 r.audit(s,{attempt:'a',phase:'start',trigger:'manual'})
 s.add('compaction/start',{compactionId:'c'});r.audit(s,{attempt:'a',phase:'host-start',hostCompactionId:'c'})
 s.add('compaction/summary',{compactionId:'c'});s.user('checkpoint','compact-checkpoint');s.e.at(-1).data.source.compactionId='c'
 s.add('compaction/end',{compactionId:'c'})
 await r.confirm(s,'c');r.audit(s,{attempt:'a',phase:'success',hostCompactionId:'c',after:100,projectedAfter:120,durability:'confirmed',reason:'original success reason'})
 r.close()
 const repl=Session();for(const e of structuredClone(s.e))repl.e.push(e);repl.e[0].data.content[0].text='changed same seq'
 await assert.rejects(r.sync(repl),/前缀分叉/)
 const logs=await r.logs(repl);assert.equal(logs[0].phase,'archive-conflict');const stale=logs.find(x=>x.phase==='unverified-success')
 assert.deepEqual([stale.after,stale.projectedAfter,stale.durability,stale.previousAfter,stale.previousProjectedAfter,stale.previousDurability,stale.previousReason],[null,null,'unverified',100,120,'confirmed','original success reason'])
 const other=createRuntime(dir);try{assert.match(await other.history(s,{action:'read',id:0}),/UTC/)}finally{other.close()}
})
test('selected prefix ignores newly retained user prompt; later stale ledger cannot grant coverage',async t=>{
 const {r}=setup(t),s=Session();s.user('旧需求');const id=s.tool('bash',{command:'ok'},'ok');await r.ledgerAppend(s,entry)
 const newest=s.user('新的要求必须保留 CSV 格式。')
 assert.match(await r.handoff(s,{trigger:'manual',range:{seqs:[0,id]}}),/旧需求/)
 await assert.rejects(r.handoff(s,{trigger:'manual'}),/账本/)
 assert.ok(newest>id)
})
test('all-window search cursor, exact UTF16 offsets after surrogate pair and long read paging',async t=>{
 const {r}=setup(t),s=Session(); const body='👩'.repeat(9100)+'XYZ_UNIQUE👨\tEND'
 const first=s.tool('bash',{command:'x'},body), second=s.tool('bash',{command:'x'},body)
 const hit=await r.history(s,{action:'search',query:'XYZ_UNIQUE',limit:1,allWindows:true})
 assert.match(hit,new RegExp('#'+second+' .*offset=18200'));assert.match(hit,/XYZ_UNIQUE/);assert.match(hit,/beforeId=/)
 assert.match(await r.history(s,{action:'search',query:'XYZ_UNIQUE',beforeId:second,allWindows:true}),new RegExp('#'+first+' '))
 let joined='',off=0
 for(;;){const v=await r.history(s,{action:'read',id:first,offset:off,limit:3033});const index=v.indexOf('\n');joined+=v.slice(index+1);const next=v.slice(0,index).match(/下一页 offset=(\d+)/);if(!next)break;off=+next[1]}
 assert.equal(joined,body)
})
test('delete is idempotent, removes all indexed state and prevents stale session reopening',async t=>{
 const {r,dir}=setup(t),s=Session(),b=Session('b')
 s.user('A-PRIVATE');b.user('B-PRIVATE');await r.ledgerAppend(s,entry);await r.sync(b)
 r.setSettings({summaryFallback:true},s);r.audit(s,{attempt:'a',phase:'start'})
 await r.removeSessions([s.id]);await r.removeSessions([s.id])
 await assert.rejects(r.sync(s),/永久删除/)
 const db=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true});try{
 for(const table of ['history','ledger','audit','event_hash','session_fallback'])assert.equal(db.prepare('SELECT count(*) n FROM '+table+' WHERE sid=?').get(s.id).n,0)
 }finally{db.close()}
 assert.match(await r.history(b,{action:'read',id:0}),/B-PRIVATE/)
 assert.throws(()=>r.getSettings(s),{code:'CTX_SESSION_DELETED'})
})
test('DSH path tilde separators match host normalization',()=>{
 assert.equal(defaultRoot({DSH_HOME:'~\\test-home'}),join(homedir(),'test-home','data','ctx-mod'))
})
test('v1 migration preserves existing ratio/ledger, backfills missing PTC and fingerprints without re-enabling old fallback',async t=>{
 const {r,dir}=setup(t),s=Session();const old=s.user('旧任务')
 await r.ledgerAppend(s,entry);r.setSettings({thresholdRatio:.63,summaryFallback:true},s);r.close()
 // Emulate v1 schema contents: old tables retained, v2-only projection removed.
 // SQLite user_version=1 and legacy global fallback are exactly the legacy contract.
 const db=new DatabaseSync(join(dir,'state.sqlite'))
 db.exec("UPDATE history SET raw=json_array(json_object('type','text','text',body)) WHERE raw='!ctx-raw-single-text-v3'; DROP TABLE v2_state; DROP TABLE event_hash; DROP TABLE native_call; DROP TABLE native_occurrence; DROP TABLE ptc_occurrence; DROP TABLE ptc; DROP TABLE ptc_closed; DROP TABLE details; DROP TABLE host_summary; DROP TABLE replacement_sources; DROP TABLE audit_final; DROP TABLE session_fallback; DROP TABLE decision_revoked; DROP TABLE tombstone; DROP TABLE field_len; DROP TABLE field_mark; DROP TABLE field_sizes; DROP TABLE field_utf16; DROP TABLE field_index_cursor; INSERT INTO fallback_policy VALUES(1,1); DROP TRIGGER IF EXISTS image_delete_on_tombstone; DROP TRIGGER IF EXISTS image_delete_on_session; DROP TABLE image_history; DROP TABLE image_index_cursor; DROP TABLE image_replay; PRAGMA user_version=1;")
 db.close()
 ptcStart(s,'late','read',{path:'a.js'});const res=ptcSettle(s,'late','read',{path:'a.js'},'ORIGINAL_PTC')
 assert.match(await r.ledgerRead(s,{query:'#L1'}),/解析/)
 assert.equal(r.getSettings(s).thresholdRatio,.63);assert.equal(r.getSettings(s).summaryFallback,false)
 assert.match(await r.history(s,{action:'read',id:old}),/旧任务/)
 assert.match(await r.history(s,{action:'read',id:res}),/ORIGINAL_PTC/)
})
test('settings CAS never overwrites a concurrently updated threshold or fallback',t=>{
 const {r}=setup(t),s=Session()
 r.setSettings({thresholdRatio:.63},s)
 assert.throws(()=>r.setSettings({thresholdRatio:.72,expectedThresholdRatio:.8},s),/另一客户端/)
 assert.equal(r.getSettings(s).thresholdRatio,.63)
 r.setSettings({summaryFallback:true,expectedSummaryFallback:false},s)
 assert.throws(()=>r.setSettings({summaryFallback:false,expectedSummaryFallback:false},s),/另一客户端/)
 assert.equal(r.getSettings(s).summaryFallback,true)
})
test('projection honors flush snapshot cutoff rather than indexing live tail',async t=>{
 const {r}=setup(t),s=Session();s.user('DURABLE');s.user('LIVE_TAIL')
 assert.equal((await r.sync(s,{maxSeq:1})).cursor,1)
 assert.doesNotMatch(await r.history(s,{action:'search',query:'LIVE_TAIL'},{maxSeq:1}),/#1 /)
 assert.match(await r.history(s,{action:'search',query:'LIVE_TAIL'},{flush:async()=>2}),/#1 /)
})
test('late checkpoint lineage never includes earlier-seq unread prompt',async t=>{
 const {r}=setup(t),s=Session()
 s.user('旧需求');const work=s.tool('bash',{command:'ok'},'ok');await r.ledgerAppend(s,entry)
 const unread=s.user('尚未阅读的新用户需求 MUST_NOT_IN_HANDOFF')
 s.add('compaction/start',{compactionId:'c'})
 const summary=s.add('compaction/summary',{compactionId:'c',shadowedSeqs:[0,work]})
 const cp=s.user('previous checkpoint','compact-checkpoint')
 s.e[cp].data.source.compactionId='c';s.e[cp].surfaceOp={op:'replace',startSeq:0,endSeq:work};s.e[cp].sourceEventSeqs=[summary,0,work]
 s.add('compaction/end',{compactionId:'c'})
 // Explicit emergency permits no new window record but still cannot summarize unread input.
 const out=await r.handoff(s,{trigger:'emergency',emergency:true,budget:1500,range:{seqs:[cp]}})
 assert.doesNotMatch(out,/MUST_NOT_IN_HANDOFF/);assert.ok(unread<cp)
})
test('host failed root closure marks unobserved PTC writes uncertain; fresh verification record can resume',async t=>{
 const {r}=setup(t),s=Session();s.add('step/start',{});s.user('继续修改')
 s.add('tool/call',{callId:'root',name:'run_code',arguments:'{}'})
 await r.ledgerAppend(s,entry)
 const pending=ptcStart(s,'pending','write',{path:'/unmounted/a.js',content:'unknown'})
 s.add('tool/result',{message:{toolCallId:'root',source:{kind:'tool'},isError:true,content:[{type:'text',text:'host aborted'}]}})
 assert.match(await r.history(s,{action:'read',id:pending,field:'error'}),/未结算/)
 assert.match(await r.history(s,{action:'search',query:'可能已修改',tool:'write'}),new RegExp('#'+pending+' '))
 await assert.rejects(r.handoff(s,{trigger:'manual'}),/未记账/)
 s.add('step/start',{});s.tool('read',{path:'/unmounted/a.js'},'checked actual file after interruption')
 await r.ledgerAppend(s,{...entry,text:'已再次读取确认宿主中断后的实际文件内容'})
 assert.match(await r.handoff(s,{trigger:'manual'}),/中断/)
})
test('legacy backfill rejects old message seq reused for non-message event',async t=>{
 const {r,dir}=setup(t),s=Session();s.user('PRIVATE ORIGINAL');await r.ledgerAppend(s,entry);r.close()
 const db=new DatabaseSync(join(dir,'state.sqlite'));db.exec('DROP TABLE v2_state;DROP TABLE event_hash;DROP TABLE native_call;DROP TABLE native_occurrence;DROP TABLE ptc_occurrence;DROP TABLE field_sizes;DROP TABLE field_utf16;DROP TABLE field_index_cursor;DROP TRIGGER IF EXISTS image_delete_on_tombstone; DROP TRIGGER IF EXISTS image_delete_on_session; DROP TABLE image_history; DROP TABLE image_index_cursor; DROP TABLE image_replay; PRAGMA user_version=1');db.close()
 const replacement=Session();replacement.add('step/start',{})
 await assert.rejects(r.sync(replacement),/旧档案|冲突/)
 const inspect=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true});try{
 assert.equal(inspect.prepare('SELECT body FROM history WHERE sid=? AND seq=0').get(s.id).body,'PRIVATE ORIGINAL')
 }finally{inspect.close()}
})
test('long stale worker error is fenced after concurrent ledger mutation (no fallback authorization)',async t=>{
 const {r,dir}=setup(t),s=Session();s.user('需要完成任务')
 // Log-only events force the worker path without materializing a huge string.
 for(let i=1;i<8200;i++)s.add('step/start',{})
 await r.sync(s)
 const cross=new DatabaseSync(join(dir,'state.sqlite'))
 // Worker creation is after the handoff captured its revision. A plain
 // setImmediate can instead run DURING projection on a loaded CI machine,
 // when accepting the *new* ledger is correct and no worker race occurred.
 let mutationError,mutated=false
 const mutate=()=>{
   try{
     cross.prepare('INSERT INTO ledger VALUES (?,?,?)').run(s.id,1,JSON.stringify({...entry,seq:1,ts:Date.now(),window:1,request_ref:0,through:0}))
     mutated=true
   }catch(e){mutationError=e}
 }
 process.once('worker',mutate)
 try{
   await assert.rejects(r.handoff(s,{trigger:'pressure',budget:1200}),e=>e.code!=='CTX_MOD_LEDGER_STALE'&&/改变|更改|变更/.test(e.message))
   if(mutationError)throw mutationError
   assert.equal(mutated,true);assert.match(await r.ledgerRead(s,{query:'#L1'}),/解析/)
 }finally{
   process.off('worker',mutate);cross.close()
 }
})
test('concurrent writer cannot advance an unrelated same-length host prefix without verification',async t=>{
 const {r,dir}=setup(t),a=Session(),b=Session()
 a.user('A_ONLY_REQUIREMENT');b.user('B_ONLY_REQUIREMENT');a.user('shared tail');b.user('shared tail')
 let resume,entered
 const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>resume=resolve),reader=a.readEvents
 a.readEvents=async(...args)=>{entered();await gate;return reader(...args)}
 const pending=r.sync(a);await waiting
 const other=createRuntime(dir)
 try{
   await other.sync(b);resume()
   await assert.rejects(pending,/前缀分叉/)
   await assert.rejects(r.history(a,{action:'read',id:0}),/前缀分叉/)
   assert.match(await other.history(b,{action:'read',id:0}),/B_ONLY_REQUIREMENT/)
 }finally{resume();other.close()}
})
test('session erase retries a blocked COMMIT, not just BEGIN lock contention',async t=>{
 const {r,dir}=setup(t),s=Session();s.user('erase me');await r.sync(s)
 const reader=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true});reader.exec('BEGIN');reader.prepare('SELECT body FROM history').all()
 const release=new Promise(resolve=>setTimeout(()=>{reader.exec('COMMIT');reader.close();resolve()},250))
 try{await r.removeSessions([s.id]);await release;await assert.rejects(r.sync(s),/永久删除/)}finally{await release}
})
test('handoff witness detects metadata append occurring during optional model fallback',async t=>{
 const {r,dir}=setup(t),s=Session();s.user('进行任务')
 const {text,witness}=await r.handoff(s,{emergency:true,budget:1500,returnWitness:true})
 assert.match(text,/账本|LEDGER INCOMPLETE/)
 assert.equal(await r.validateWitness(s,witness),true)
 const other=createRuntime(dir)
 try{await other.ledgerAppend(s,entry);await assert.rejects(r.validateWitness(s,witness),/改变/)}finally{other.close()}
})
test('durable deletion marker replays after process restart and never erases another sid',async t=>{
 const {r,dir}=setup(t),s=Session(),b=Session('b');s.user('PRIVATE A');b.user('PRIVATE B')
 await r.sync(s);await r.sync(b);r.close()
 markPendingDeletion(dir,s.id) // equivalent to interruption after marker fsync, before DB cleanup
 const restarted=createRuntime(dir)
 try{
  await assert.rejects(restarted.sync(s),/永久删除/)
  assert.match(await restarted.history(b,{action:'read',id:0}),/PRIVATE B/)
 }finally{restarted.close()}
 const check=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true});try{assert.equal(check.prepare('SELECT count(*) n FROM history WHERE sid=?').get(s.id).n,0)}finally{check.close()}
})
test('mismatched pending marker cannot delete another session; symlink directory is rejected',async t=>{
 const {r,dir}=setup(t),a=Session(),b=Session('b');a.user('A SIDE');b.user('B SIDE')
 await r.sync(a);await r.sync(b);r.close()
 markPendingDeletion(dir,a.id)
 const pending=join(dir,'pending-deletions'),file=join(pending,readdirSync(pending).find(x=>x.endsWith('.json')))
 writeFileSync(file,JSON.stringify({v:1,sid:b.id}))
 assert.throws(()=>r.getSettings(),/待删除标记内容与名称不匹配/)
 const db=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true});try{
 assert.equal(db.prepare('SELECT body FROM history WHERE sid=?').get(b.id).body,'B SIDE')
 assert.equal(db.prepare('SELECT body FROM history WHERE sid=?').get(a.id).body,'A SIDE')
 }finally{db.close()}
 if(process.platform!=='win32'){
   rmSync(pending,{recursive:true});const target=join(dir,'target');mkdirSync(target,{mode:0o700});symlinkSync(target,pending)
   assert.throws(()=>markPendingDeletion(dir,a.id),/私有目录/)
   assert.equal(readdirSync(target).length,0)
 }
})
test('pending deletion refuses audit read before database cleanup',async t=>{
 const {r,dir}=setup(t),s=Session();s.user('private data');await r.sync(s)
 r.audit(s,{attempt:'private',phase:'start',reason:'PRIVATE AUDIT'})
 markPendingDeletion(dir,s.id)
 await assert.rejects(r.logs(s),/待删除/)
 await r.removeSessions([s.id])
})
test('a newly fresh ledger blocks paid fallback preparation but not explicit emergency',async t=>{
 const {r}=setup(t),s=Session();s.user('继续任务')
 await assert.rejects(r.handoff(s,{trigger:'pressure'}),{code:'CTX_MOD_LEDGER_STALE'})
 await r.ledgerAppend(s,entry)
 await assert.rejects(r.handoff(s,{trigger:'pressure',emergency:true,requireStale:true}),e=>e.code!=='CTX_MOD_LEDGER_STALE'&&/不需要调用摘要模型/.test(e.message))
 assert.ok(await r.handoff(s,{trigger:'emergency',budget:1500,emergency:true}))
})
test('v3 Bloom candidate cannot hide exact NUL, Unicode, punctuation or short search; lone surrogate text round trips',async t=>{
 const {r}=setup(t),s=Session()
 const strings=['École café-ABC','prefix\0NUL_after_XYZ','test %_\\ apostrophe \' quoted','mixed 😃中𠮷字 é','lone X\uD800Y and \uDC00 end','lower İΣßＡ unicode']
 for(const v of strings)s.tool('bash',{command:'echo '+v},v)
 for(const [i,v] of strings.entries()){
   const id=2*i+1
   const exact=await r.history(s,{action:'read',id,field:'text',limit:8192})
   assert.equal(exact.slice(exact.indexOf('\n')+1),v)
   const raw=await r.history(s,{action:'read',id,field:'raw',limit:8192})
   assert.equal(JSON.parse(raw.slice(raw.indexOf('\n')+1))[0].text,v)
   for(let lo=0;lo<v.length;lo++){
     const q=v.slice(lo,lo+Math.min(4,v.length-lo))
     if(!q||q.includes('\0')||!q.isWellFormed())continue
     assert.match(await r.history(s,{action:'search',query:q,tool:'bash',allWindows:true,limit:100}),new RegExp('#'+id+' '),'substring '+JSON.stringify(q)+' was lost')
   }
 }
})
test('v2 compact index backfills only after source proof, retains precise pages and old settings',async t=>{
 const {r,dir}=setup(t),s=Session()
 const body='😃'.repeat(6000)+'OLD_V2_EXACT'
 const id=s.tool('bash',{command:'echo old-v2'},body)
 r.setSettings({thresholdRatio:.61});await r.ledgerAppend(s,entry);r.close()
 const db=new DatabaseSync(join(dir,'state.sqlite'))
 // Existing v2 length rows and field marks are retained. This emulates a v2
 // archive lacking the additive metadata/index, not a new source history.
 db.exec("UPDATE history SET raw=json_array(json_object('type','text','text',body)) WHERE raw='!ctx-raw-single-text-v3'");db.exec('DROP TABLE field_sizes; DROP TABLE field_utf16; DROP TABLE field_index_cursor; DROP TABLE native_occurrence; DROP TABLE ptc_occurrence; DROP TRIGGER IF EXISTS image_delete_on_tombstone; DROP TRIGGER IF EXISTS image_delete_on_session; DROP TABLE image_history; DROP TABLE image_index_cursor; DROP TABLE image_replay; PRAGMA user_version=2;')
 db.prepare('INSERT OR REPLACE INTO field_len VALUES(?,?,?,?,?)').run(s.id,id,'text',body.length,0);db.close()
 assert.equal(r.getSettings().thresholdRatio,.61)
 assert.match(await r.ledgerRead(s,{query:'#L1'}),/解析/)
 assert.match(await r.history(s,{action:'search',query:'OLD_V2_EXACT'}),new RegExp('#'+id+' .*offset=12000'))
 assert.match(await r.history(s,{action:'read',id,offset:12000,field:'text'}),/OLD_V2_EXACT/)
 const check=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true});try{
 assert.equal(check.prepare('PRAGMA user_version').get().user_version,4)
 assert.equal(check.prepare('SELECT cursor FROM field_index_cursor WHERE sid=?').get(s.id).cursor,s.seq)
 }finally{check.close()}
})
test('audit pages use immutable id cursor, not timestamps or offset; same-ms writes do not duplicate',async t=>{
 const {r}=setup(t),s=Session();s.user('任务');await r.sync(s)
 for(let i=0;i<5;i++)r.audit(s,{attempt:'a'+i,phase:'no-change',before:i,after:i})
 const a=await r.logsPage(s,{limit:2});assert.equal(a.hasMore,true);assert.equal(a.rows.length,2)
 r.audit(s,{attempt:'new',phase:'no-change'})
 const b=await r.logsPage(s,{limit:2,beforeId:a.nextBeforeId});assert.equal(b.hasMore,true)
 const c=await r.logsPage(s,{limit:2,beforeId:b.nextBeforeId});assert.equal(c.hasMore,false)
 assert.deepEqual([...a.rows,...b.rows,...c.rows].map(x=>x.attempt),['a4','a3','a2','a1','a0'])
 assert.equal(c.integrityNotice,null)
})
test('canceled PTC settlement wait cannot commit a ledger entry or poison next legitimate entry',async t=>{
 const {r}=setup(t),s=Session();s.add('step/start',{});s.user('执行后确认')
 const args={path:'/unmounted/a.js'}
 ptcStart(s,'pending','read',args)
 const controller=new AbortController()
 const attempt=r.ledgerAppend(s,entry,{signal:controller.signal})
 setTimeout(()=>controller.abort(),25)
 await assert.rejects(attempt,e=>e.name==='AbortError')
 ptcSettle(s,'pending','read',args,'confirmed')
 assert.match(await r.ledgerRead(s,{query:'#L1'}),/没有/)
 assert.match(await r.ledgerAppend(s,entry),/#L1/)
 assert.match(await r.handoff(s,{budget:1500}),/解析/)
})
test('single text raw is deduplicated only when exactly reconstructible, structured block metadata stays exact',async t=>{
 const {r,dir}=setup(t),s=Session()
 const text='JSON \"quotes\" and emoji 😃\n'.repeat(300)
 const id=s.tool('bash',{command:'x'},text)
 const complex={type:'text',text:'annotation preserved',annotations:{source:'value'}}
 const id2=s.add('assistant/message',{message:{content:[complex]}})
 await r.sync(s)
 const db=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true});try{
 assert.equal(db.prepare('SELECT raw FROM history WHERE sid=? AND seq=?').get(s.id,id).raw,'!ctx-raw-single-text-v3')
 assert.equal(db.prepare('SELECT raw FROM history WHERE sid=? AND seq=?').get(s.id,id2).raw,JSON.stringify([complex]))
 }finally{db.close()}
 let joined='',off=0
 for(;;){const out=await r.history(s,{action:'read',id,field:'raw',offset:off,limit:2500}),at=out.indexOf('\n');joined+=out.slice(at+1);const next=out.slice(0,at).match(/下一页 offset=(\d+)/);if(!next)break;off=+next[1]}
 assert.equal(joined,JSON.stringify([{type:'text',text}]))
})
test('paid fallback cooldown endures restart, changes only on real ledger/policy/route progress',async t=>{
 const {r,dir}=setup(t),s=Session();s.user('任务');await r.sync(s)
 r.setSettings({summaryFallback:true},s)
 const signature={provider:'mock',model:'small',ratio:.8}
 const first=await r.backoffState(s,{signature});assert.equal(first.previous,null)
 r.audit(s,{attempt:'fallback-1',phase:'failure',retryBackoff:{key:first.key,count:1,until:Date.now()+10000}})
 r.close();const restarted=createRuntime(dir)
 try{
  s.add('step/start',{})
  const same=await restarted.backoffState(s,{signature});assert.equal(same.key,first.key);assert.equal(same.previous.count,1)
  assert.notEqual((await restarted.backoffState(s,{signature:{...signature,model:'large'}})).key,first.key)
  restarted.setSettings({summaryFallback:false},s);restarted.setSettings({summaryFallback:true},s)
  const renewed=await restarted.backoffState(s,{signature});assert.notEqual(renewed.key,first.key);assert.equal(renewed.previous,null)
  const {witness}=await restarted.handoff(s,{emergency:true,budget:1500,returnWitness:true})
  restarted.setSettings({summaryFallback:false},s);restarted.setSettings({summaryFallback:true},s)
  await assert.rejects(restarted.validateWitness(s,witness),/改变/)
  await restarted.ledgerAppend(s,entry)
  assert.equal((await restarted.backoffState(s,{signature})).previous,null)
 }finally{restarted.close()}
})
test('paid fallback dispatch reservation survives interruption before terminal audit',async t=>{
 const {r,dir}=setup(t),s=Session();s.user('任务');await r.sync(s)
 r.setSettings({summaryFallback:true},s)
 const signature={model:'mock',capacity:1024},initial=await r.backoffState(s,{signature})
 r.audit(s,{attempt:'interrupted-fallback',phase:'fallback',retryBackoff:{key:initial.key,count:1,until:Date.now()+120000}})
 assert.throws(()=>r.audit(s,{attempt:'duplicate',phase:'fallback',retryBackoff:{key:initial.key,count:2,until:Date.now()+120000}}),/冷却/)
 r.close();const reopened=createRuntime(dir)
 try{const same=await reopened.backoffState(s,{signature});assert.equal(same.previous.count,1);assert.ok(same.previous.until>Date.now())}finally{reopened.close()}
})
test('detached SQLite connection cannot expose data deleted in replacement archive',async t=>{
 if(process.platform==='win32')return // Windows may lock open database files against rename.
 const {r,dir}=setup(t),s=Session()
 s.user('PRIVATE_DELETED_HISTORY');await r.sync(s)
 r.audit(s,{attempt:'private',phase:'no-change',reason:'PRIVATE_DELETED_AUDIT'})
 await r.ledgerAppend(s,entry)
 const old=join(dir,'state.sqlite'),detached=join(dir,'detached.sqlite')
 renameSync(old,detached);copyFileSync(detached,old)
 const replacement=createRuntime(dir)
 try{await replacement.removeSessions([s.id]);await assert.rejects(replacement.sync(s),/永久删除/)}finally{replacement.close()}
 const drift=e=>e.code==='CTX_ARCHIVE_IDENTITY_CHANGED'
 await assert.rejects(r.history(s,{action:'read',id:0}),drift)
 await assert.rejects(r.logsPage(s),drift)
 await assert.rejects(r.ledgerRead(s,{query:'#L1'}),drift)
 await assert.rejects(r.handoff(s,{emergency:true,budget:1500}),drift)
 assert.throws(()=>r.getSettings(),drift)
})
test('settled native and PTC ids may be reused by later host steps, exact result args/IDs remain distinct',async t=>{
 const {r}=setup(t),s=Session();s.user('read two files')
 function root(args,text){
   s.add('step/start',{})
   s.add('tool/call',{callId:'reuse-root',name:'run_code',arguments:JSON.stringify({code:args.path})})
   ptcStart(s,'reuse-child','read',args,'reuse-root')
   const nested=ptcSettle(s,'reuse-child','read',args,text,'reuse-root')
   const result=s.add('tool/result',{message:{toolCallId:'reuse-root',source:{kind:'tool'},content:[{type:'text',text:'root '+text}]}})
   return {nested,result}
 }
 const a=root({path:'/unmounted/a.js'},'FIRST')
 await r.sync(s);r.close()
 const b=root({path:'/unmounted/b.js'},'SECOND')
 for(const [row,path,text] of [[a,'a.js','FIRST'],[b,'b.js','SECOND']]){
   assert.match(await r.history(s,{action:'read',id:row.nested,field:'input'}),new RegExp(path))
   assert.match(await r.history(s,{action:'read',id:row.nested}),new RegExp(text))
   assert.match(await r.history(s,{action:'read',id:row.result,field:'input'}),new RegExp(path))
 }
 await r.ledgerAppend(s,entry);assert.match(await r.handoff(s,{budget:1500}),/解析/)
 s.add('tool/call',{callId:'native-id',name:'read',arguments:'{"path":"first"}'})
 const first=s.add('tool/result',{message:{toolCallId:'native-id',content:[{type:'text',text:'A'}]}})
 s.add('step/start',{});s.add('tool/call',{callId:'native-id',name:'read',arguments:'{"path":"second"}'})
 const second=s.add('tool/result',{message:{toolCallId:'native-id',content:[{type:'text',text:'B'}]}})
 assert.match(await r.history(s,{action:'read',id:first,field:'input'}),/first/)
 assert.match(await r.history(s,{action:'read',id:second,field:'input'}),/second/)
 s.add('tool/call',{callId:'open',name:'bash',arguments:'{}'})
 s.add('tool/call',{callId:'open',name:'bash',arguments:'{}'})
 await assert.rejects(r.sync(s),/未结算调用中复用/)
})
test('a farther verified archive never widens a narrower explicit flush boundary',async t=>{
 const {r}=setup(t),s=Session()
 s.user('earlier');s.user('private retained tail');await r.sync(s)
 await assert.rejects(r.history(s,{action:'read',id:1},{maxSeq:1}),/持久化边界/)
 await assert.rejects(r.handoff(s,{maxSeq:1,emergency:true}),/持久化边界/)
 assert.match(await r.history(s,{action:'read',id:1}),/private retained tail/)
})
test('prefix handoff cannot render a later retained person or relay through their ledger',async t=>{
 const {r}=setup(t)
 for(const kind of ['user','agent-message']){
  const s=Session(kind);s.user('earlier work')
  await r.ledgerAppend(s,{...entry,text:'EARLIER_PROGRESS'})
  s.user('RETAINED_NEW_INPUT',kind)
  await r.ledgerAppend(s,{...entry,task_id:'later',text:'DERIVED_FROM_RETAINED_INPUT'})
  const checkpoint=await r.handoff(s,{budget:2000,range:{seqs:[0]}})
  assert.match(checkpoint,/EARLIER_PROGRESS/)
  assert.doesNotMatch(checkpoint,/RETAINED_NEW_INPUT|DERIVED_FROM_RETAINED_INPUT|#L2\b/)
  assert.match(await r.ledgerRead(s,{query:'#L2'}),/DERIVED_FROM_RETAINED_INPUT/)
 }
})
test('native input and path keep exact lone surrogates across restart and repair from verified legacy call',async t=>{
 const {r,dir}=setup(t),s=Session(),arg='{"path":"a\uD800z"}'
 s.add('tool/call',{name:'read',arguments:arg,callId:'opaque'})
 await r.sync(s);r.close()
 const result=s.add('tool/result',{message:{toolCallId:'opaque',content:[{type:'text',text:'original output'}]}})
 const value=async field=>(await r.history(s,{action:'read',id:result,field})).split('\n').slice(1).join('\n')
 assert.equal(await value('input'),arg);assert.equal(await value('path'),'a\uD800z')
 r.close()
 const old=new DatabaseSync(join(dir,'state.sqlite'))
 try{
   old.prepare('DELETE FROM field_utf16 WHERE sid=?').run(s.id)
   old.prepare("UPDATE field_sizes SET meta=json_set(meta,'$.input[2]',0,'$.path[2]',0) WHERE sid=? AND seq=?").run(s.id,result)
 }finally{old.close()}
 const fork=Session();fork.e.push(...structuredClone(s.e));fork.e[0].data.arguments='{"path":"a\uDC00z"}'
 await assert.rejects(r.sync(fork),/分叉/)
 assert.equal(await value('input'),arg);assert.equal(await value('path'),'a\uD800z')
})
test('lossy session or call keys fail closed without touching a distinct well-formed key',async t=>{
 const {r,dir}=setup(t),s=Session('sid-\uFFFD')
 s.user('unchanged unrelated archive')
 await r.sync(s)
 await assert.rejects(r.deleteSession('sid-\uD800'),/会话 ID/)
 await assert.rejects(r.sync(Session('sid-\uDC00')),/会话/)
 assert.match(await r.history(s,{action:'read',id:0}),/unchanged unrelated archive/)
 const other=Session('opaque');other.add('tool/call',{name:'read',callId:'id-\uDC00',arguments:'{}'})
 await assert.rejects(r.sync(other),/精确区分/)
 const db=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true});try{
   assert.equal(db.prepare('SELECT count(*) n FROM tombstone').get().n,0)
   assert.equal(db.prepare('SELECT count(*) n FROM native_call WHERE sid=?').get(other.id).n,0)
 }finally{db.close()}
})
test('every accepted session id fits its durable deletion marker after JSON escaping',async t=>{
 const {r,dir}=setup(t),sid='\x01'.repeat(4096),s=Session(sid)
 s.user('delete me');await r.sync(s);r.close();markPendingDeletion(dir,sid)
 await assert.rejects(r.sync(s),/永久删除/)
 await assert.rejects(r.sync(Session('a'.repeat(4097))),/会话/)
})
test('long NUL text uses bounded UTF-16 pages and exact offset after thousands of non-BMP characters',async t=>{
 const {r,dir}=setup(t),s=Session(),body='\0head'+('😃z'.repeat(5000))+'TAIL\0after'
 const id=s.tool('read',{path:'test'},body);await r.sync(s)
 const result=await r.history(s,{action:'search',query:'tail\0af'})
 assert.match(result,new RegExp('#'+id+' .*offset='+body.indexOf('TAIL')))
 const get=async(off)=>(await r.history(s,{action:'read',id,offset:off,limit:17})).split('\n').slice(1).join('\n')
 assert.equal(await get(14999),body.slice(14999,15016))
 const db=new DatabaseSync(join(dir,'state.sqlite'),{readOnly:true});try{
   assert.equal(db.prepare("SELECT length(bytes) n FROM field_utf16 WHERE sid=? AND seq=? AND field='text'").get(s.id,id).n,body.length*2)
 }finally{db.close()}
})
test('empty session settings, audit and deletion enforce birth identity before returning or mutating',async t=>{
 const {r}=setup(t),first=Session('r',1),other=Session('r',2)
 r.setSettings({summaryFallback:true},first)
 assert.equal(r.getSettings(first).summaryFallback,true)
 const mismatch={code:'CTX_SESSION_IDENTITY_CHANGED'},deleted={code:'CTX_SESSION_DELETED'}
 assert.throws(()=>r.getSettings(other),mismatch)
 assert.throws(()=>r.setSettings({thresholdRatio:.15},other),mismatch)
 assert.throws(()=>r.audit(other,{attempt:'WRONG',phase:'no-change'}),mismatch)
 await assert.rejects(r.logsPage(other),mismatch);assert.equal(r.getSettings().thresholdRatio,.4)
 assert.equal((await r.logsPage(first)).rows.length,0)
 await r.deleteSession(first.id)
 assert.throws(()=>r.getSettings(first),deleted);assert.throws(()=>r.setSettings({thresholdRatio:.2},first),deleted)
 assert.throws(()=>r.audit(first,{attempt:'DELETED',phase:'start'}),deleted)
 await assert.rejects(r.logsPage(first),deleted);assert.equal(r.getSettings().thresholdRatio,.4)
})
test('legacy fallback opt-in without any recorded birth is never inherited by the next same-id session',async t=>{
 const {r,dir}=setup(t),s=Session('unbound')
 r.getSettings();const old=new DatabaseSync(join(dir,'state.sqlite'))
 try{old.prepare('INSERT INTO session_fallback VALUES (?,1)').run(s.id)}finally{old.close()}
 assert.equal(r.getSettings(s).summaryFallback,false)
 await r.sync(s);r.close()
 assert.equal(r.getSettings(s).summaryFallback,false)
 r.setSettings({summaryFallback:true},s)
 assert.equal(r.getSettings(s).summaryFallback,true)
})
test('short event logs containing long user text also render in a readonly worker',async t=>{
 const {r}=setup(t),s=Session();s.user('a '.repeat(70000)+' LONG_REQ')
 s.add('step/start',{})
 await r.sync(s);await r.ledgerAppend(s,entry)
 let workers=0
 const inspect=()=>workers++
 process.on('worker',inspect)
 try{
  const out=await r.handoff(s,{budget:1400})
  assert.ok(workers>=1)
  assert.match(out,/#L1/)
  assert.match(await r.history(s,{action:'read',id:0,offset:140000}),/LONG_REQ/)
 }finally{process.off('worker',inspect)}
})

test('history follows Unicode case and path separator matching while reporting the original UTF16 offset',async t=>{
 const {r,dir}=setup(t),s=Session(),path='Z:\\DÉMO\\Source.JS',body='İ😃\0İ heading: ÉCOLE ΣΟΣ KelvKİn'
 const id=s.tool('read',{path},body)
 const school=await r.history(s,{action:'search',query:'école',path:'z:/démo/source.js'})
 assert.match(school,new RegExp('#'+id+' .*text offset='+body.indexOf('ÉCOLE')+' '))
 const k=await r.history(s,{action:'search',query:'kelvki'})
 assert.match(k,new RegExp('#'+id+' .*text offset='+body.indexOf('Kelv')+' '))
 // Old unversioned v3/v4 signatures cannot reject Unicode-compatible hits.
 r.close();const db=new DatabaseSync(join(dir,'state.sqlite'))
 try{db.prepare('UPDATE field_sizes SET sig=zeroblob(128) WHERE sid=?').run(s.id)}finally{db.close()}
 assert.match(await r.history(s,{action:'search',query:'école'}),new RegExp('#'+id+' '))
 const own=s.tool('ctx_decision_revoke',{},'MOD_ONLY_MARKER')
 assert.doesNotMatch(await r.history(s,{action:'search',query:'MOD_ONLY_MARKER'}),/#\d+ /)
 assert.match(await r.history(s,{action:'search',query:'MOD_ONLY_MARKER',tool:'ctx_decision_revoke'}),new RegExp('#'+own+' '))
})
test('search never aliases isolated UTF16 units or replacement characters in text and path',async t=>{
 const {r}=setup(t),s=Session(),lone=s.tool('read',{path:'x\uD800z'},'a\uD800b'),replacement=s.tool('read',{path:'x\uFFFDz'},'a\uFFFDb')
 for(const [q,y,n] of [['a\uD800b',lone,replacement],['a\uFFFDb',replacement,lone]]){
   const out=await r.history(s,{action:'search',query:q});assert.match(out,new RegExp('#'+y+' '));assert.doesNotMatch(out,new RegExp('#'+n+' '))
 }
 assert.doesNotMatch(await r.history(s,{action:'search',path:'x\uD800z'}),new RegExp('#'+replacement+' '))
})
test('clipped assistant previews keep both ends, mark omissions, and a short response uses the verified full closing question',async t=>{
 const {r}=setup(t),s=Session()
 s.user('Prepare scope');const text='ASSISTANT_HEAD '+('inside story. '.repeat(530))+'\nShould I enable LATE_SUFFIX_SETTING?'
 const a=s.add('assistant/message',{message:{content:[{type:'text',text}]}})
 const y=s.user('yes')
 await r.ledgerAppend(s,entry)
 const cp=await r.handoff(s,{budget:5500})
 assert.match(cp,/ASSISTANT_HEAD/);assert.match(cp,/LATE_SUFFIX_SETTING/);assert.match(cp,/中间省略/)
 const ds=await r.ledgerRead(s,{view:'decisions'})
 assert.match(ds,new RegExp('D'+y+'-'));assert.match(ds,new RegExp('回应助手 #'+a))
 const q=Session('quoted-long');q.user('show example')
 q.add('assistant/message',{message:{content:[{type:'text',text:'Opening story. '.repeat(220)+'\n```txt\n'+'middle line. '.repeat(240)+'\nShould I apply THIS_QUOTED_QUESTION?'}]}})
 const no=q.user('yes');assert.doesNotMatch(await r.ledgerRead(q,{view:'decisions'}),new RegExp('D'+no+'-'))
})
test('a second active runtime cannot close another runtime’s audit or claim an unrelated same-boundary compaction',async t=>{
 const {r,dir}=setup(t),s=Session(),observer=createRuntime(dir)
 try{
  s.user('original');r.audit(s,{attempt:'a',phase:'start',trigger:'manual'})
  assert.deepEqual((await observer.logs(s)).map(e=>e.phase),['start'])
  s.add('compaction/start',{compactionId:'unrelated'});s.add('compaction/summary',{compactionId:'unrelated'})
  s.add('user/message',{source:{kind:'compact-checkpoint',compactionId:'unrelated'},content:[{type:'text',text:'other policy'}]})
  s.add('compaction/end',{compactionId:'unrelated'});r.close()
  const rows=await observer.logs(s)
  assert.equal(rows[0].phase,'interrupted');assert.equal(rows[0].hostCompactionId,undefined)
 }finally{
  // setup()'s earlier after hook removes the directory. Windows cannot
  // unlink an open SQLite connection, so release this observer first.
  observer.close()
 }
})
test('task status counts only the latest status per task, scoped through verified host and archive identity',async t=>{
 const {r,dir}=setup(t),writer=createRuntime(dir),s=Session(),other=Session('other')
 try{
  s.user('do the work')
  const get=()=>r.taskCounts(s,{maxSeq:s.seq})
  assert.deepEqual(await get(),{window:1,activeTasks:0})
  await writer.ledgerAppend(s,entry)
  await writer.ledgerAppend(s,{...entry,task_id:'second',status:'blocked'})
  assert.deepEqual(await get(),{window:1,activeTasks:2})
  const evidence=s.tool('bash',{command:'unit-test'},'all pass');s.e[evidence].time=Date.now()+10
  await writer.ledgerAppend(s,{...entry,status:'done',evidence:[evidence]})
  assert.equal((await get()).activeTasks,1)
  assert.equal((await r.taskCounts(other)).activeTasks,0)
  await assert.rejects(r.taskCounts(Session(s.id,s.header.createdAt+1)),{code:'CTX_SESSION_IDENTITY_CHANGED'})
  await writer.deleteSession(s.id);await assert.rejects(get(),{code:'CTX_SESSION_DELETED'})
 }finally{writer.close()}
})
test('optimized append still resolves all official relay origins and explicit older human refs without reading every human body',async t=>{
 const {r}=setup(t),s=Session(),first=s.user('original')
 for(let i=0;i<30;i++)s.user('normal prompt '+i)
 const relay=s.user('delegated search','projects-relay')
 await r.ledgerAppend(s,{...entry,task_id:'implicit'})
 await r.ledgerAppend(s,{...entry,task_id:'explicit',request_ref:first})
 assert.match(await r.ledgerRead(s,{query:'#L1'}),new RegExp('"request_ref":'+relay+'\\b'))
 assert.match(await r.ledgerRead(s,{query:'#L2'}),new RegExp('"request_ref":'+first+'\\b'))
 assert.match(await r.history(s,{action:'search',query:'delegated search'}),new RegExp('#'+relay+' '))
})
test('session id replacement during flush cannot return another same-birth same-length session or write its events',async t=>{
 const {r}=setup(t),s=Session('A');s.user('A-private');const other=Session('B');other.user('B-private')
 await r.sync(s);await r.sync(other)
 const bad=Session('A');bad.user('B-private')
 await assert.rejects(r.history(bad,{action:'read',id:0},{flush:()=>{bad.id='B';return bad.seq}}),{code:'CTX_SESSION_IDENTITY_CHANGED'})
})
test('inconsistent native result and source call ids are not completion evidence',async t=>{
 const {r}=setup(t),s=Session()
 s.add('tool/call',{name:'write',callId:'first',arguments:'{}'});s.add('tool/call',{name:'read',callId:'second',arguments:'{}'})
 s.add('tool/result',{message:{toolCallId:'first',source:{kind:'tool',callId:'second'},content:[{type:'text',text:'other result'}]}})
 await assert.rejects(r.history(s,{action:'search',query:'other result'}),/编号不一致/)
})
test('partial handoff cannot quote later tool or spoken assistant facts even without a newer human, but pure ledger bookkeeping remains eligible',async t=>{
 const {r}=setup(t)
 for(const kind of ['tool','assistant','bookkeeping']){
  const s=Session(kind),start=s.user('older request')
  const end=s.add('assistant/message',{message:{content:[{type:'text',text:'answered before retained work'}]}})
  await r.ledgerAppend(s,{...entry,text:'VERIFIED_EARLIER_PROGRESS'})
  let retained
  if(kind==='tool')retained=s.tool('bash',{command:'new observation'},'NEW_EXECUTION_OUTPUT')
  else if(kind==='assistant')retained=s.add('assistant/message',{message:{content:[{type:'text',text:'NEW_ASSISTANT_OBSERVATION'}]}})
  else retained=s.add('assistant/message',{message:{content:[{type:'tool-call',id:'admin',name:'ctx_ledger_append',arguments:'{}'}]}})
  await r.ledgerAppend(s,{...entry,text:kind==='bookkeeping'?'BOOKING_SCOPED_WORK':'DERIVED_FROM_RETAINED_FACT'})
  const cp=await r.handoff(s,{trigger:'manual',budget:3000,range:{seqs:[start,end],retainedSeqs:[retained]}})
  if(kind==='bookkeeping')assert.match(cp,/BOOKING_SCOPED_WORK/)
  else {assert.match(cp,/VERIFIED_EARLIER_PROGRESS/);assert.doesNotMatch(cp,/DERIVED_FROM_RETAINED_FACT|NEW_EXECUTION_OUTPUT|NEW_ASSISTANT_OBSERVATION|#L2\b/)}
 }
})
