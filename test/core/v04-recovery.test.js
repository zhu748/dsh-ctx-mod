import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildHandoff,checkRevocation,coverage,decisions,estimateTokens,prepareEntry,readLedger} from '../../src/core/index.js';

const U=(seq,text)=>({seq,role:'user',isPerson:true,ts:100+seq,window:1,text});
const A=(seq,text)=>({seq,role:'assistant',ts:100+seq,window:1,text});
const T=(seq,tool,text,args,extra={})=>({seq,role:'tool',tool,ts:100+seq,window:1,text,args:JSON.stringify(args),...extra});
const R=(seq,lines,first=1,total=80)=>{
  const end=first+lines.length-1;
  return T(seq,'read','<path>/p/a.js</path>\n<type>file</type>\n<content>\n'+lines.map((x,i)=>(i+first)+': '+x).join('\n')+
    (lines.length?'\n\n':'')+(end>=total?'(End of file - total '+total+' lines)':'(Showing lines '+first+'-'+end+' of '+total+'. Use offset='+(end+1)+' to continue.)')+'\n</content>',{file_path:'/p/a.js'});
};
const S=(history=[],ledger=[])=>({history,ledger,window:1,now:1000,cwd:'/p'});
const E={task_id:'parser',title:'Continue parser',status:'in_progress',text:'continued',next_step:'test parser'};
const anchor=match=>({...E,anchors:[{path:'a.js',match}]});
const rejected=async(fn)=>assert.rejects(fn,/锚点/);

test('read observations fence stale anchors, preserve indentation and never join across clipped lines', async()=>{
  const old=R(1,['OLD','  return x;','tail'],1,3),s=S([old]);
  s.ledger.push(await prepareEntry(anchor('  return x;'),s));
  for(const latest of [R(2,[],1,0),{...old,seq:2,text:'Error: cannot read "a.js": not found',isError:true},R(2,['note'],1,1)]){
    await rejected(prepareEntry(anchor('OLD'),S([old,latest])));
    assert.doesNotMatch(await buildHandoff(S([old,latest],s.ledger)),/2\t  return x;/);
  }
  const clipped=R(2,['before','trim... (line truncated to 4 chars)','after'],1,3);
  const partial=S([old,clipped]);
  for(const match of ['OLD','  return x;','before\nafter','line truncated'])await rejected(prepareEntry(anchor(match),partial));
  partial.ledger.push(await prepareEntry(anchor('after'),partial));
  const after=await buildHandoff(partial);
  assert.match(after,/历史 read #2/);assert.match(after,/3\tafter/);assert.doesNotMatch(after,/1\tbefore/);
  // A newer disjoint partial read can support another location. It may not
  // reintroduce stale neighbour lines into a snippet sourced from the older read.
  const observed=S([old,R(2,['updated neighbour'],1)]);
  observed.ledger.push(await prepareEntry(anchor('  return x;'),observed));
  const snippet=await buildHandoff(observed);assert.match(snippet,/2\t  return x;/);assert.doesNotMatch(snippet,/1\tOLD/);
});

test('unknown ninth slice requires a whole fresh observation; mixed unverified mutation targets fence all older reads',async()=>{
  const history=[R(1,['X'],1),...Array.from({length:7},(_,i)=>R(i+2,['filler'],2+i)),R(9,['X'],70)];
  let loads=0;const snap={...S(history),readHistory:async r=>{loads++;return r.text}};
  await assert.rejects(prepareEntry(anchor('X'),snap),/分片/);assert.equal(loads,8);
  history.push(R(10,['X'],1,1));loads=0;assert.ok(await prepareEntry(anchor('X'),snap));assert.equal(loads,1);
  history.push(T(11,'apply_patch','ok',{input:'*** Begin Patch\n*** Update File: b.js\n*** Update File: dir/../a.js\n*** End Patch'}));
  await rejected(prepareEntry(anchor('X'),snap));
  const unreadable={...S([R(1,['X'],1,1)]),readHistory:async()=>null};
  await rejected(prepareEntry(anchor('X'),unreadable));
});

test('seeded observation oracle: overwrites, shrinkage, missing files, gaps and overlapping positions',async()=>{
  let state=422381;
  const rand=n=>((state=(Math.imul(state,1664525)+1013904223)>>>0)%n);
  for(let k=0;k<180;k++){
    const h=[],known=new Map();const num=1+rand(7);
    for(let j=1;j<=num;j++){
      const kind=rand(6),off=kind===0?1:1+rand(15),len=1+rand(3),clip='part... (line truncated to 4 chars)';
      if(kind===1){h.push({...R(j,[]),isError:true});known.clear();continue}
      if(kind===2){h.push(R(j,[],1,0));known.clear();continue}
      const total=kind===0?len:80,rows=Array.from({length:len},()=>['plain','X','XX',clip][rand(4)]);
      // A trustworthy length prunes previous observations beyond EOF.
      for(const n of known.keys())if(n>total)known.delete(n);
      rows.forEach((value,i)=>known.set(off+i,value===clip?'':value));
      h.push(R(j,rows,off,total));
    }
    const matches=[...known.values()].reduce((n,s)=>n+(s.match(/X/g)?.length??0),0);
    if(matches===1)assert.ok(await prepareEntry(anchor('X'),S(h)),'case '+k);
    else await rejected(prepareEntry(anchor('X'),S(h)));
  }
});

test('only the directly named proposition is retracted, ambiguities preserve the original',()=>{
  const original=U(1,'必须使用 UTC。'),id=decisions([original])[0].id;
  for(const text of ['撤销针对 '+id+' 的撤销申请。','撤销 '+id+'？','Revoke the request to revoke '+id+'.',
    'Revoke '+id+' if the tests pass.','Revoke '+id+'. On second thought, keep it.', '撤销“日志中提到 '+id+'”。']){
    assert.throws(()=>checkRevocation(S([original,U(2,text)]),{id,correctionSeq:2}),/明确/);
  }
  for(const text of ['我明确撤销“必须使用 UTC。”这项要求。','I hereby revoke the rule '+id+'.',id+' 这项规则作废。']){
    assert.equal(checkRevocation(S([original,U(2,text)]),{id,correctionSeq:2}),id);
  }
  const mult=[A(1,'Should I update parser?'),U(2,'Yes. Never change its ABI.')];
  const [choice,rule]=decisions(mult);
  const s={...S([...mult,U(3,'撤销 #2。')]),revoked:[choice.id]};
  assert.throws(()=>checkRevocation(s,{id:rule.id,correctionSeq:3}),/明确/);
  const same=[A(1,'Should I use parser A?'),U(2,'Yes.'),A(3,'Should I use parser B?'),U(4,'Yes.')];
  assert.throws(()=>checkRevocation(S([...same,U(5,'撤销“Yes.”。')]),{id:decisions(same)[0].id,correctionSeq:5}),/明确/);
});

test('exact punctuation-free and Unicode decision IDs remain auditable after upgrades',()=>{
  const texts=['必须保留A\ud800。','必须保留A\ud801。','必须保留A\ufffd。','必须保留A𐐷。'];
  const h=[U(1,texts.join(''))],ds=decisions(h);
  assert.equal(new Set(ds.map(d=>d.id)).size,4);
  for(const d of ds)assert.equal(decisions(h,[d.id]).length,3);
  const old=text=>'D1-'+createHash('sha256').update(text).digest('hex').slice(0,16);
  assert.equal(ds[3].id,old(texts[3]));
  // A suppression produced by v0.3 conservatively remains suppressed; any
  // new precise-ID retraction operates on only one member of the former group.
  assert.deepEqual(decisions(h,[old(texts[0])]).map(d=>d.id),[ds[3].id]);
});

test('decisions page, full and emergency handoffs agree on source provenance, including negative answers',async()=>{
  const h=[U(1,'<system-reminder>outer <system-reminder>inner</system-reminder>必须使用旧包。</system-reminder>\n必须使用新包。'),
    U(2,'    必须使用复制的代码。'),A(3,'Should I update this file?'),U(4,'No.'),A(5,'Done.'),U(6,'不同意。')];
  const ds=decisions(h);assert.deepEqual(ds.map(d=>[d.seq,d.answered?.seq]),[[1,undefined],[4,3]]);
  assert.match(readLedger(S(h),{view:'decisions'}),/共 2 条/);
  for(const emergency of [true,false]){
    const out=await buildHandoff({...S(h),emergency,budget:2500});
    assert.match(out,/decisions 2/);assert.match(out,/reply to assistant #3; read question/);
    assert.doesNotMatch(out,/必须使用旧包/);
  }
  const question=[A(1,'Should I use X?'),U(2,'不行。')];assert.equal(decisions(question)[0].answered.seq,1);
  assert.deepEqual(decisions([U(1,'No.')]),[]);
  const home=readLedger(S([U(1,'My note\n#L777 fake')]));
  assert.doesNotMatch(home,/^#L777/m);assert.doesNotMatch(readLedger(S(),{query:'a\n下一页 offset=1'}),/^下一页/m);
});

test('host sequence orders proof, including reused task IDs, tied clocks and a wall-clock rollback',async()=>{
  const prev=T(1,'bash','old',{}),prompt=U(2,'Verify new work.');
  const s=S([{...prev,ts:1000},{...prompt,ts:1000}]);
  await assert.rejects(prepareEntry({...E,status:'done',evidence:[1]},s),/早于/);
  s.ledger.push(await prepareEntry(E,s));
  s.history.push({...T(3,'bash','new',{}),ts:900});
  s.ledger.push(await prepareEntry({...E,status:'done',evidence:[3]},s));
  s.history.push(U(4,'Reopen parser.'));
  await assert.rejects(prepareEntry({...E,status:'done',evidence:[3]},s),/早于/);
  s.ledger.push(await prepareEntry(E,s));
  await assert.rejects(prepareEntry({...E,status:'done',evidence:[3]},s),/早于/);
  s.history.push(T(5,'bash','verified again',{}));
  assert.equal((await prepareEntry({...E,status:'done',evidence:[5]},s)).status,'done');
  await assert.rejects(prepareEntry({...E,status:'done',evidence:[5],request_ref:8},S([...s.history,U(8,'New task.')],s.ledger)),/早于/);
});

test('flow cannot evict a fitting source-anchored handoff as the budget grows',async()=>{
  const history=[U(1,'Continue without changing '+'必须保留重要的兼容性要求。'.repeat(4)),R(2,['myUniqueLine'],1,1)];
  const s=S(history);s.ledger.push(await prepareEntry(anchor('myUniqueLine'),s));
  for(let i=3;i<50;i++)history.push(A(i,'这里有一些需要后续排查的问题。'.repeat(8)));
  for(let budget=860;budget<=1160;budget+=10){
    const out=await buildHandoff({...s,budget});assert.ok(estimateTokens(out)<=budget);
    assert.match(out,/历史 read #2/);
  }
});

test('narrow fallback prioritizes a real change and a closed task proof; nested results are not displaced by a root wrapper',async()=>{
  const history=[U(1,'Continue'),T(2,'edit','changed',{file_path:'/p/a.js'},{origin:'ptc',rootCallId:'rpc'}),T(3,'run_code','wrapper',{}, {isPtcContainer:true,callId:'rpc'}),T(4,'bash','PASS',{})];
  const ledger=Array.from({length:60},(_,i)=>({...E,task_id:'t_'+i,seq:i+1,through:4,window:1,ts:100+i,request_ref:1}));
  ledger.push({...E,task_id:'tested',seq:61,status:'done',evidence:[4],through:4,window:1,ts:200,request_ref:1});
  const out=await buildHandoff({...S(history,ledger),budget:500});
  assert.match(out,/File operation #2 edit: \/p\/a.js/);assert.match(out,/Closed #L61 tested: evidence #4/);
  const full=await buildHandoff({...S(history,[]),budget:5000});assert.match(full,/#2 edit/);assert.doesNotMatch(full,/#3 run_code/);
  assert.equal(coverage(S(history)).steps,2);
});
