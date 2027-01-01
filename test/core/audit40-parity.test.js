import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildHandoff,decisions,readLedger} from '../../src/core/index.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRuntime} from '../../src/runtime.js';
const U=(seq,text,window=1)=>({seq,role:'user',isPerson:true,text,window,ts:seq});
const A=(seq,text,window=1)=>({seq,role:'assistant',text,window,ts:seq});
const R=(seq,text,window=1)=>({...U(seq,text,window),isPerson:false,origin:'agent-message',door:'agent-message'});
const S=(history,ledger=[])=>({history,ledger,window:2,budget:5000,now:100});
const E=(seq,task_id,status,request_ref)=>({seq,window:1,through:request_ref,ts:seq,task_id,title:task_id,status,request_ref,text:'Record stage.',next_step:'Continue.'});

test('English negative commands are not questions; interrogatives and tag questions are not settled rules',()=>{
 for(const statement of ['Do not modify the archived fixture.', "Don’t publish this version.", "Don't publish this version.", 'Must retain all original files.'])
   assert.deepEqual(decisions([U(1,statement)]).map(d=>d.text),[statement]);
 for(const question of ['Must I change the fixture?', 'Do I have to change the fixture?', 'Keep the generated report locally, right?', 'Do not change the fixture?', 'Must we use the other report'])
   assert.deepEqual(decisions([U(2,question)]),[]);
});
test('filtered decision pages query human history at the runtime entrypoint, not the task-only snapshot',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'ctx-decisions-filter-')),rt=createRuntime(dir);
 t.after(()=>{rt.close();rmSync(dir,{recursive:true,force:true});});
 const user=text=>({type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text}]}});
 const events=[user('Never share REPORT_MARKER.'),user('Keep RELEASE_MARKER offline.')].map((e,seq)=>({...e,seq,time:10+seq}));
 const session={id:'filtered',header:{id:'filtered',createdAt:9,cwd:'/repo'},get seq(){return events.length},readEvents:async(a,b)=>events.slice(a,b)};
 const all=await rt.ledgerRead(session,{view:'decisions'});
 const id=/^(D0-[\w]+)\b/m.exec(all)?.[1];assert.ok(id);
 for(const query of [id,'report_marker','#0']){
   const page=await rt.ledgerRead(session,{view:'decisions',query});
   assert.match(page,/共 1 条/);assert.ok(page.includes('Never share REPORT_MARKER.'));assert.ok(!page.includes('RELEASE_MARKER'));
 }
});
test('the active task’s older dispatch stays recoverable when several newer unbound dispatches arrived',async()=>{
 const h=[R(1,'OPEN_SOURCE_ONLY'),U(2,'Continue'),R(4,'unrelated dispatch'),R(5,'another dispatch'),R(6,'yet another'),R(7,'newest dispatch',2)];
 const ledger=[E(1,'open','in_progress',1),E(2,'other','in_progress',5),E(3,'other','done',5),E(4,'open','blocked',2)];
 const s=S(h,ledger);
 for(const output of [readLedger(s),await buildHandoff(s)]){
   assert.match(output,/派发[^\n]*(?:\n[^\n]*)?#1\b[^\n]*OPEN_SOURCE_ONLY/);
   assert.match(output,/newest dispatch/);
 }
 assert.match(await buildHandoff({...s,emergency:true,budget:340}),/Active-task relay #1/);
 // Reopening the "other" task for the human must not revive its closed dispatch.
 ledger.push(E(5,'other','in_progress',2));
 assert.match(await buildHandoff({...s,emergency:true,budget:340}),/Active-task relay #1/);
});
test('long last-reply conclusions survive normal and emergency handoffs with a pointer to the original',async()=>{
 const s=S([U(1,'Review report'),A(2,'Preliminary notes: '+'detail '.repeat(800)+'FINAL_DISPOSITION_WITH_PROOF')]);
 for(const budget of [3000,600]){
   const out=await buildHandoff({...s,budget});
   assert.match(out,/FINAL_DISPOSITION_WITH_PROOF/);
   assert.match(out,/#2/);
 }
});
