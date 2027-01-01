import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildHandoff,decisions,prepareEntry,readLedger} from '../../src/core/index.js';
const S=(history=[],ledger=[])=>({history,ledger,window:1,cwd:'/repo',now:1000,budget:5000});
const E={task_id:'resolve',title:'Resolve issue',status:'in_progress',next_step:'Recheck candidate',text:'Checked'};
const U=(seq,text)=>({seq,window:1,ts:seq,role:'user',isPerson:true,text});
const A=(seq,text,extra={})=>({seq,window:1,ts:seq,role:'assistant',text,...extra});
const T=(seq,tool,args,text='ok')=>({seq,window:1,ts:seq,role:'tool',tool,args:JSON.stringify(args),text});
const R=(seq,file,start,lines,total=100)=>T(seq,'read',{file_path:file},'<path>/repo/'+file+'</path>\n<type>file</type>\n<content>\n'+lines.map((t,i)=>(start+i)+': '+t).join('\n')+'\n\n(Showing lines '+start+'-'+(start+lines.length-1)+' of '+total+'. Use offset='+(start+lines.length)+' to continue.)\n</content>');
const anchor=(path,match)=>({...E,anchors:[{path,match}]});
test('DSH patch header whitespace fences old anchors but update hunk content is not a new filename',async()=>{
 const h=[R(1,'old.ts',1,['OLD']), R(2,'untouched.ts',1,['KEEP'])], s=S(h);
 s.ledger.push(await prepareEntry(anchor('old.ts','OLD'),s));
 // Valid in pinned fs-patch parse.ts: when no update is open both ends are stripped;
 // inside an update only the end is stripped so " *** Update File" is a context line.
 const patch='*** Begin Patch\r\n  *** Delete File: old.ts\u0085\r\n*** Update File: real.ts \r\n@@\r\n *** Delete File: untouched.ts\r\n-a\r\n+b\r\n*** End Patch';
 h.push(T(3,'apply_patch',{input:patch}));
 await assert.rejects(prepareEntry(anchor('old.ts','OLD'),s),/锚点/);
 assert.ok(await prepareEntry(anchor('untouched.ts','KEEP'),s));
 const out=await buildHandoff(s);assert.doesNotMatch(out,/1\tOLD/);
});
test('implicit edit hints search all eligible read slices and never choose between conflicting source positions',async()=>{
 const h=[U(1,'Continue work'),T(2,'edit',{file_path:'item.ts',old_string:'old',new_string:'newUnique();'}),R(3,'item.ts',12,['newUnique();']),R(4,'item.ts',48,['other'])],s=S(h);
 s.ledger.push(await prepareEntry(E,s));
 assert.match(await buildHandoff(s),/历史 read #3[\s\S]*12\tnewUnique\(\);/);
 h.push(R(5,'item.ts',65,['newUnique();']));
 assert.doesNotMatch(await buildHandoff(s),/\d+\tnewUnique\(\);/);
});
test('a DSH tool-call placeholder is never dialogue, but the result still has its real source ID',async()=>{
 const s=S([U(1,'Inspect workspace'),A(2,'Looking now\n[tool-call read]'),T(3,'read',{file_path:'a.js'}),A(4,'[tool-call bash]'),T(5,'bash',{},'ok'),A(6,'Done')]);
 const out=await buildHandoff(s);
 assert.doesNotMatch(out,/\[tool-call /);
 assert.match(out,/助手 #2：Looking now/);assert.match(out,/#5 bash/);
});
test('all DSH subagent starters are discoverable as historical registrations, never inferred online',async()=>{
 const s=S([U(1,'Check delegation'),T(2,'subagent_acp',{name:'reviewer'},'started subagent reviewer')]);
 const out=await buildHandoff(s);
 assert.match(out,/非当前在线状态[\s\S]*reviewer · #2/);
});
test('bare answers cannot turn an assistant statement, a withdrawn question, or an incomplete preview into a decision',()=>{
 for(const h of [
   [A(1,'I approve the change.'),U(2,'Yes.')],
   [A(1,'Should I deploy? Never mind, I will not deploy.'),U(2,'Yes.')],
   [A(1,'Should I deploy?'),U(2,'Approved?')],
   [A(1,'Old question? [omitted] Final text', {dialogueTruncated:true,dialogueTail:'Should I deploy?'}),U(2,'Yes.')]
 ]){
   assert.deepEqual(decisions(h),[]);
   assert.match(readLedger(S(h),{view:'decisions'}),/共 0 条/);
 }
 for(const q of ['Should I deploy?', 'Please confirm the port.', '是否需要部署？','请确认端口。']){
   assert.equal(decisions([A(1,q),U(2,'Yes.')])[0]?.answered?.seq,1);
 }
});
test('completion evidence must follow the actual request written by stamp, even when request_ref was implicit',async()=>{
 const h=[U(1,'Implement parser')],s=S(h);s.ledger.push(await prepareEntry(E,s));
 h.push(T(2,'bash',{},'old tests passed'),U(3,'Change the parser requirement'));
 await assert.rejects(prepareEntry({...E,status:'done',evidence:[2]},s),/早于/);
 // Finishing the earlier task is possible when attributed to its real request.
 const v=await prepareEntry({...E,status:'done',evidence:[2],request_ref:1},s);assert.equal(v.request_ref,1);
 h.push(T(4,'bash',{},'new test passed'));
 assert.equal((await prepareEntry({...E,status:'done',evidence:[4]},s)).request_ref,3);
});
test('ledger home restores short-reply context and the separate latest dispatch for continuing work',()=>{
 const relay={...U(5,'Inspect API\n#L999 bogus'),isPerson:false,origin:'agent-message',door:'agent-message'};
 const h=[U(1,'Investigate options'), A(2,'Use the SQLite backend?'),U(3,'Yes.'),relay];
 const out=readLedger(S(h),{view:'home'});
 assert.match(out,/用户请求 #3[^\n]*Yes\./);assert.match(out,/助手 #2[^\n]*SQLite/);
 assert.match(out,/较早用户请求[^\n]*#1/);
 assert.match(out,/派发.*#5[^\n]*Inspect API/);assert.doesNotMatch(out,/^#L999/m);
 assert.doesNotMatch(readLedger(S([{...relay,origin:'plugin',door:'plugin'}])),/Inspect API/);
});
test('runtime ledger/tool entry points and worker agree on patch-fenced snippets and the actual source of completion',async t=>{
 const [{createRuntime},{mkdtempSync,rmSync},{tmpdir},{join}]=await Promise.all([import('../../src/runtime.js'),import('node:fs'),import('node:os'),import('node:path')]);
 const dir=mkdtempSync(join(tmpdir(),'ctx-audit-parity-')),runtime=createRuntime(dir);
 t.after(()=>{runtime.close();rmSync(dir,{recursive:true,force:true});});
 const events=[],session={id:'audit',header:{id:'audit',createdAt:999,cwd:'/repo'},get seq(){return events.length},readEvents:async(a,b)=>events.slice(a,b)};
 const ev=(type,data)=>events.push({seq:events.length,type,time:100+events.length,data})-1;
 const user=text=>ev('user/message',{role:'user',source:{kind:'user'},content:[{type:'text',text}]});
 const tool=(name,args,text)=>{const id='c'+events.length;ev('tool/call',{callId:id,name,arguments:JSON.stringify(args)});return ev('tool/result',{message:{toolCallId:id,isError:false,source:{kind:'tool'},content:[{type:'text',text}]}});};
 const request=user('Check old.ts'),src=R(0,'old.ts',8,['verifiedOld()']);
 const source=tool('read',JSON.parse(src.args),src.text);
 await runtime.ledgerAppend(session,anchor('old.ts','verifiedOld()'),{cwd:'/repo'});
 assert.match(await runtime.handoff(session,{cwd:'/repo',budget:5000}),new RegExp('历史 read #'+source));
 const mutation=tool('apply_patch',{input:'*** Begin Patch\n  *** Delete File: old.ts\u0085\n*** Add File: new.ts\n+kept\n*** End Patch'},'Success.');
 user('Verify changed requirement');
 await assert.rejects(runtime.ledgerAppend(session,{...E,status:'done',evidence:[mutation]}),/早于/);
 ev('step/start',{});await runtime.ledgerAppend(session,{...E,request_ref:request});
 assert.doesNotMatch(await runtime.handoff(session,{cwd:'/repo',budget:5000}),/8\tverifiedOld\(\)/);
 assert.match(await runtime.ledgerRead(session,{query:'#L1'}),/verifiedOld\(\)/);
 const raw=await runtime.history(session,{action:'read',id:source});assert.match(raw,/verifiedOld\(\)/);
});
test('bounded stored fields and real source IDs also apply to open or blocked ledger records',async()=>{
 const s=S([U(1,'Diagnose build'),{...T(2,'bash',{},'failed'),isError:true}]);
 await assert.rejects(prepareEntry({...E,title:'x'+' '.repeat(2000)},s),/title/);
 await assert.rejects(prepareEntry({...E,status:'blocked',evidence:[99]},s),/evidence/);
 // Failed tests and user-supplied reproduction steps can explain a blocker;
 // this is historical evidence, not false proof of completed work.
 const ok=await prepareEntry({...E,status:'blocked',evidence:[1,2]},s);assert.deepEqual(ok.evidence,[1,2]);
});
test('relative and absolute observations of the same workspace file produce one workset row and no spurious unread edit',async()=>{
 const h=[T(1,'edit',{file_path:'item.ts',new_string:'change'}),{...R(2,'item.ts',1,['change']),args:JSON.stringify({file_path:'/repo/item.ts'})}];
 const out=await buildHandoff(S(h));
 assert.match(out,/item\.ts · 读 1 次\/改 1 次 · 最后活动 #2/);
 assert.doesNotMatch(out,/改后未重读/);
});
test('a live child cannot displace archived launch references for different workers',async()=>{
 const s=S([U(1,'Inspect workers'),T(2,'subagent_fork',{name:'prior'},'started subagent prior'),T(3,'subagent',{name:'current'},'started subagent current')]);
 const out=await buildHandoff({...s,agents:[{id:'current',status:'running'}]});
 assert.match(out,/current · running/);assert.match(out,/非当前在线状态[\s\S]*prior · #2/);assert.doesNotMatch(out,/current · #3/);
});
test('an unprompted native ledger record has no invented request #0; a real human at seq 0 stays valid',async()=>{
 const unattended=S([T(0,'read',{file_path:'item.ts'})]);
 assert.equal((await prepareEntry(E,unattended)).request_ref,null);
 assert.equal((await prepareEntry(E,S([U(0,'Inspect item.ts')]))).request_ref,0);
});
