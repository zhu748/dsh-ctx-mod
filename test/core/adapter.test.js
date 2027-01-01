import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHandoff, coverage, decisions, estimateTokens, prepareEntry, readLedger } from '../../src/core/index.js';
const t=1699999900000, U=(seq,text,w=1)=>({seq,window:w,ts:t+seq,isPerson:true,role:'user',text});
const A=(seq,text,w=1)=>({seq,window:w,ts:t+seq,role:'assistant',text});
const T=(seq,tool,text,args={},extra={})=>({seq,window:1,ts:t+seq,role:'tool',tool,text,args:JSON.stringify(args),...extra});
const R=(seq,p='/work/a.js',lines=['const answer = 7;', 'second line'],start=21)=>T(seq,'read',
  '<path>'+p+'</path>\n<type>file</type>\n<content>\n'+lines.map((v,i)=>(start+i)+': '+v).join('\n')+'\n\n(Showing lines '+start+'-'+(start+lines.length-1)+' of 90. Use offset=23 to continue.)\n</content>',{file_path:p});
const Env=(history=[],ledger=[],window=1)=>({history,ledger,window,cwd:'/work',now:t+120});
const entry={task_id:'port',title:'移植',status:'in_progress',text:'已搭建接口',next_step:'在分支上验证入口'};
const anchor={path:'a.js',match:'const answer = 7;',note:'更新常量'};
test('validates and inherits next steps, evidence and completion conditions across windows',async()=>{
  const s=Env([U(2,'请移植接口。'),T(5,'bash','ok')]);
  await assert.rejects(prepareEntry({...entry,next_step:undefined},s),/next_step/);
  s.ledger.push(await prepareEntry({...entry,dead_ends:'不要回滚',done_when:'示例通过'},s));
  s.ledger.push(await prepareEntry({...entry,next_step:undefined,text:'接口已编译'},s));
  assert.match(readLedger(s),/在分支上验证入口/);
  for(const id of [2,99])await assert.rejects(prepareEntry({...entry,status:'done',evidence:[id]},s),/evidence/);
  s.history.push(T(6,'bash','bad',{},{isError:true}),T(7,'ctx_ledger_read','ok'));
  await assert.rejects(prepareEntry({...entry,status:'done',evidence:[6]},s),/报错/);
  await assert.rejects(prepareEntry({...entry,status:'done',evidence:[7]},s),/插件/);
  await assert.rejects(prepareEntry({...entry,status:'done',evidence:[5]},s),/早于/);
  s.history.push(T(130,'bash','verified'));s.now=t+131;
  s.ledger.push(await prepareEntry({...entry,status:'done',evidence:[130]},s));
  assert.match(readLedger({...s,window:2},{view:'window:1'}),/接口已编译/);
  assert.match(readLedger(s,{query:'#L2'}),/接口已编译/);
  await assert.rejects(prepareEntry({...entry,status:'superseded',superseded_by:'port'},s),/自己/);
});
test('latest request freshness uses history seq even when timestamps tie, counts current-window work not bookkeeping',async()=>{
  const s=Env([U(1,'继续'),T(3,'read','done')]);s.ledger.push(await prepareEntry(entry,s));
  s.history.push(T(7,'ctx_ledger_append','done'),T(8,'edit','ok',{file_path:'a.js'}));
  assert.deepEqual(coverage(s),{fresh:true,steps:1,from:8,to:8,entrySeq:1,unbookedWrites:[8]});
  s.history.push({...U(9,'之后用新方案'),ts:t+1});
  assert.equal(coverage(s).fresh,false);
  assert.equal(coverage({...s,window:2}).fresh,false);
});
test('exact tool counts at 5/6 and 25/26; failed patches count because writes may have partially succeeded',async()=>{
  const s=Env([U(1,'开始')]);s.ledger.push(await prepareEntry(entry,s));
  for(let i=1;i<=26;i++){s.history.push(T(i+1,'bash','ok'));assert.equal(coverage(s).steps,i)}
  s.history.push(T(60,'apply_patch','failed',{input:'*** Begin Patch\n*** Update File: a.ts\n*** End Patch'},{isError:true}));
  assert.deepEqual(coverage(s).unbookedWrites,[60]);
});
test('historical anchors in actual DSH read format preserve offset and source; no direct file I/O',async()=>{
  const s=Env([U(3,'处理该接口'),R(5)]);s.ledger.push(await prepareEntry({...entry,anchors:[anchor]},s));
  const handoff=await buildHandoff(s);
  assert.match(handoff,/第 2 个窗口/);assert.match(handoff,/历史 read #5/);assert.match(handoff,/21\tconst answer = 7/);
  assert.match(handoff,/不是当前磁盘快照/);assert.match(handoff,/用 ctx_history/);
  s.history.push(T(6,'edit','updated',{file_path:'/work/a.js',new_string:'const answer = 8;'}));
  assert.doesNotMatch(await buildHandoff(s),/21\tconst answer/);
  await assert.rejects(prepareEntry({...entry,anchors:[anchor]},s),/锚点/);
});
test('fails closed when an anchor is ambiguous, unobserved, outside root, or from failed/malformed read',async()=>{
  for(const [r,a] of [
    [R(1,'a.js',['const answer = 7;','const answer = 7;']),anchor],
    [R(1),{...anchor,path:'other.js'}],[R(1,'/outside/a.js'),{...anchor,path:'/outside/a.js'}],
    [{...R(1),isError:true},anchor],[{...R(1),text:'<adversarial>const answer = 7;</adversarial>'},anchor],
    [R(1,'../a.js'),{...anchor,path:'../a.js'}],
    [R(1,'a.js',['const answer = 7;... (line truncated to 3 chars)']),anchor],
  ])await assert.rejects(prepareEntry({...entry,anchors:[a]},Env([r])),/锚点/);
});
test('verified DSH agent/team deliveries may be linked as dispatch, never as a person’s instructions',async()=>{
  const r={...U(10,'统一换成别的格式'),isPerson:false,origin:'agent-message',door:'agent-message'};
  const s=Env([r]);s.ledger.push(await prepareEntry({...entry,request_ref:10},s));
  assert.equal(s.ledger[0].request_ref,10);assert.equal(decisions([r]).length,0);
  assert.match(await buildHandoff(s),/派发来的任务/);
  await assert.rejects(prepareEntry({...entry,request_ref:10},{...s,history:[{...r,origin:'plugin'}]}),/不是真人请求/);
});
test('bilingual durable decisions, short contextual confirmations, explicit revocation and provenance',()=>{
  const h=[U(1,'必须用 pnpm。'),A(2,'改为 70% 吗？'),U(3,'可以'),U(5,'Never upload build logs.'),U(6,'Could we change that?')];
  assert.deepEqual(decisions(h).map(x=>x.seq),[1,3,5]);assert.equal(decisions(h)[1].answered.seq,2);
  assert.deepEqual(decisions(h,[1]).map(x=>x.seq),[3,5]);
});
test('handoff across repeated windows carries original source ids and current task, no cached checkpoint text',async()=>{
  const s=Env([U(1,'以后只用 pnpm。'),T(4,'bash','compiler: E1938'),A(5,'已完成第一步')]);
  s.ledger.push(await prepareEntry(entry,s));const first=await buildHandoff(s);
  assert.match(first,/以后只用 pnpm/);
  s.window=2;s.history.push({seq:30,window:2,role:'user',door:'compaction',ts:t+30,text:'derived checkpoint DO_NOT_RECUR'},U(31,'请继续第二步。',2));
  s.ledger.push(await prepareEntry({...entry,text:'阶段二进行中'},s));const second=await buildHandoff(s);
  assert.match(second,/第 3 个窗口/);assert.match(second,/以后只用 pnpm/);assert.match(second,/阶段二进行中/);
  assert.doesNotMatch(second,/DO_NOT_RECUR/);
});
test('bounded fallback respects tiny and model-switched windows and will not replace context with an empty handoff',async()=>{
  const s=Env([U(41,'必须记住 '+('x'.repeat(4000))),A(42,'还有 '+('备注'.repeat(1500)))]);
  s.ledger.push(await prepareEntry(entry,s));
  for(const budget of [160,250,500,1000,3000]){
    const h=await buildHandoff({...s,budget});assert.ok(estimateTokens(h)<=budget);assert.match(h,/#41/);
  }
  await assert.rejects(buildHandoff({...s,budget:10}),/预算/);
});
test('cross-window actions, keyword hints, and subagents stay indexed without claiming file/git/live status',async()=>{
 const s=Env([U(2,'修改 MyInterface'),T(3,'edit','ok',{file_path:'widget.js',new_string:'class MyInterface{}'}),T(4,'subagent','started subagent worker'),U(7,'继续 MyInterface',2)],[],2);
 s.ledger.push(await prepareEntry(entry,s));
 const h=await buildHandoff(s);
 assert.match(h,/worker · #4/);assert.match(h,/非当前在线/);assert.match(h,/widget\.js · #3/);assert.match(h,/未检查当前文件或 Git 状态/);
 assert.match(h,/MyInterface：#3/);
});
test('truncated argument previews cannot hide an unbooked mutation from strict compaction',async()=>{
  const s=Env([U(1,'请更新文件')]);
  s.ledger.push(await prepareEntry(entry,s));
  const patch={input:'*** Begin Patch\n*** Update File: a.txt\n@@\n+'+'x'.repeat(40000)+'\n*** End Patch'};
  const editor={command:'insert',path:'a.txt',new_str:'y'.repeat(40000),insert_line:1};
  const truncated=(r)=>({...r,args:r.args.slice(0,32768)});
  s.history.push(truncated(T(3,'apply_patch','success',patch)),truncated(T(4,'str_replace_editor','success',editor)),
    T(5,'str_replace_editor','read only',{command:'view',path:'a.txt'}),T(6,'edit','failed',{},{isError:true}));
  assert.deepEqual(coverage(s).unbookedWrites,[3,4,6]);
  s.ledger.push(await prepareEntry({...entry,text:'已重新记账，检查改动'},s));
  assert.deepEqual(coverage(s).unbookedWrites,[]);
});
