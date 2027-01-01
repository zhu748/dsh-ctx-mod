import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HISTORY_FIELDS,requireHumanCommand} from '../../src/host/policy.js';
import {createRuntime} from '../../src/runtime.js';
test('every returned error-field offset can be used in the model tool read schema',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dsh-ctx-schema-')),r=createRuntime(dir);
  t.after(()=>{r.close();rmSync(dir,{recursive:true,force:true})});
  const add=(seq,type,data)=>({seq,time:100+seq,type,data});
  const marker='EXACT_ERROR_NEEDLE_XYZ',file='src/a.js';
  const events=[
    add(0,'user/message',{source:{kind:'user'},content:[{type:'text',text:'inspect'}]}),
    add(1,'tool/call',{callId:'c',name:'read',arguments:JSON.stringify({file_path:file})}),
    add(2,'tool/result',{message:{toolCallId:'c',isError:true,source:{kind:'tool'},content:[{type:'text',text:'generic failure'}]},
      error:{name:'ReadError',code:'E_TEST',reason:'👩'.repeat(350)+marker+'  tail'}}),
  ],s={id:'a',header:{createdAt:1,cwd:'/tmp'},seq:events.length,readEvents:async(a,b)=>events.slice(a,b)};
  const hits=await r.history(s,{action:'search',query:marker,allWindows:true});
  const hit=hits.match(/#(\d+).*? (error) offset=(\d+)/);
  assert.ok(hit,hits);assert.ok(HISTORY_FIELDS.includes(hit[2]));
  const page=await r.history(s,{action:'read',id:Number(hit[1]),field:hit[2],offset:Number(hit[3]),limit:marker.length});
  assert.equal(page.split('\n').slice(1).join('\n'),marker);
  assert.ok(HISTORY_FIELDS.includes('path'));assert.match(await r.history(s,{action:'read',id:2,field:'path'}),/src\/a\.js/);
});
test('only a matching live human command envelope can authorize emergency',async()=>{
 const event={seq:0,type:'command/run',data:{commandId:'cmd',name:'ctx-mod',args:' emergency confirm',source:{kind:'user'}}};
 const s={seq:1,readEvents:async()=>[event]},inv={agent:{session:s},commandId:'cmd',rawInput:' emergency confirm'};
 await requireHumanCommand(inv);
 for(const patch of [{commandId:'wrong'},{rawInput:'fallback on'}])await assert.rejects(requireHumanCommand({...inv,...patch}),/人类命令/);
 event.data.source={kind:'agent'};await assert.rejects(requireHumanCommand(inv),/人类命令/);
});
