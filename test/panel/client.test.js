import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {derivePreset,usesPresetPlane} from '../../src/panel/composition.js'

async function load(execute,read,readLogs) {
  let def, reg, component, dictionaries, contribution
  const React={createElement:(type,props,...children)=>({type,props,children})}
  const box={window:{__ModuleLoader__:{load(d){def=d}}}}
  vm.runInNewContext(readFileSync(new URL('../../src/panel/client.js',import.meta.url),'utf8'),box)
  assert.equal(def.id,'dsh-ctx-mod')
  const entry=def.factory(key=>{
    if(key==='react')return React
    if(key==='@deepseek-ai/dsh-client-ui-primitives/client')return {Input:'input',Button:'button'}
    throw Error('non-baseline browser dependency: '+key)
  })
  await entry.apply({inject(_names,apply){apply(this)},effect:fn=>fn(),locale:{register(ns,d){dictionaries=d}},remote:{commands:{execute},ctxModPanel:{read,readLogs},$mount:async x=>{contribution=x}},
    slots:{inject:(name,fn)=>fn(),register:(cfg,fn)=>{reg=cfg;component=fn}}})
  return {reg,component,dictionaries,contribution}
}

test('browser half mounts on the external bundle own configuration page',async()=>{
  const {reg,component,dictionaries,contribution}=await load()
  assert.equal(reg.name,'plugins.bundle.config');assert.equal(reg.key,'dsh-ctx-mod')
  assert.equal(component({view:'summary',t:k=>dictionaries.zh[k]}),'免摘要的上下文压缩')
  assert.deepEqual(Object.keys(dictionaries.en).sort(),Object.keys(dictionaries.zh).sort())
  const descriptor=contribution.descriptors[0]
  assert.equal(descriptor.namespace,'ctxModPanel');assert.equal(descriptor.method,'read')
  const parse=descriptor.parameters[0].codec.create().parse
  assert.equal(parse('session-A'),'session-A')
  for(const value of [{id:'session-A'},'',null,'bad\u0000id','x'.repeat(257)]) assert.throws(()=>parse(value))
  const older=contribution.descriptors[1];assert.equal(older.method,'readLogs')
  const cursor=older.parameters[1].codec.create().parse
  assert.equal(cursor(42),42)
  for(const value of [-1,0,0.5,'42',null,Infinity,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>cursor(value))
})

test('panel reads through read-only Remote; writes use authenticated command envelope',async()=>{
  let recorded,reads
  const json='{"version":1,"thresholdRatio":0.65,"thresholdTokens":8000,"logs":[]}'
  const {reg}=await load(async(id,line,attachments)=>{recorded={id,line,attachments};return {ok:true,value:{commandId:'c1',result:{kind:'success',text:'saved'}}}},
    async(id,signal)=>{reads={id,signal};return {ok:true,value:json}})
  const signal=new AbortController().signal
  assert.equal(await reg.inject().read('session-A',signal),json)
  assert.equal(recorded,undefined)
  assert.equal(reads.id,'session-A');assert.equal(reads.signal,signal)
  assert.equal(await reg.inject().run('session-A','/ctx-mod threshold 65%'),'saved')
  assert.deepEqual(JSON.parse(JSON.stringify(recorded)),{id:'session-A',line:'/ctx-mod threshold 65%',attachments:[]})
})

test('denied, missing or rejected host operations do not show success',async()=>{
  for(const [make,matcher] of [
    [()=>({ok:false,error:{code:'permission_denied',message:'No access'}}),/permission_denied/],
    [()=>({ok:true}),/unavailable/],
    [()=>({ok:true,value:{result:{kind:'error',text:'stale ledger'}}}),/stale ledger/],
  ]) {
    const {reg}=await load(make)
    await assert.rejects(reg.inject().run('s','/ctx-mod compact'),matcher)
  }
  let called=false
  const {reg}=await load(()=>{called=true},async()=>({ok:false,error:{code:'forbidden',message:'not owner'}}))
  await assert.rejects(reg.inject().run('','/ctx-mod compact'),/No Session/)
  assert.equal(called,false)
  await assert.rejects(reg.inject().read('session-a'),/forbidden/)
})

test('older audit uses authenticated cursor read, rejects malformed or cross-cursor results',async()=>{
  let observed
  const event=id=>({auditId:id,phase:'start',trigger:'manual',timestamp:1,before:3,after:null})
  let page={rows:[event(9),event(8)],hasMore:true,nextBeforeId:8,integrityNotice:null}
  const {reg}=await load(undefined,undefined,async(id,beforeId,signal)=>{
    observed={id,beforeId,signal};return {ok:true,value:JSON.stringify(page)}
  })
  const signal=new AbortController().signal
  assert.equal((await reg.inject().readOlder('session-a',10,signal)).nextBeforeId,8)
  assert.deepEqual(observed,{id:'session-a',beforeId:10,signal})
  // Rebuilding old system sections can legitimately REDUCE the next input.
  // Signed deltas aren't total token counts or malformed measurements.
  page={rows:[{...event(9),systemDeltaTokens:-250,imageRepriceTokens:-4,registryDeltaTokens:12,runtimeReplayTokens:22,switchNoticeTokens:35}],hasMore:false,nextBeforeId:null,integrityNotice:null}
  assert.equal((await reg.inject().readOlder('session-a',10,signal)).rows[0].systemDeltaTokens,-250)
  for(const bad of [{...event(9),systemDeltaTokens:-0.5},{...event(9),imageRepriceTokens:'-4'},{...event(9),registryDeltaTokens:-12}]){
    page={rows:[bad],hasMore:false,nextBeforeId:null,integrityNotice:null}
    await assert.rejects(reg.inject().readOlder('session-a',10,signal),/Invalid audit page/)
  }
  page={rows:[event(9),event(8)],hasMore:true,nextBeforeId:8,integrityNotice:null}
  for(const bad of [
    {...page,nextBeforeId:9},{...page,rows:[event(10)]},
    {...page,rows:[event(8),event(9)]},{...page,rows:[event(8),event(8)]},
    {...page,hasMore:false,nextBeforeId:8},{...page,integrityNotice:{phase:null}},
  ]){page=bad;await assert.rejects(reg.inject().readOlder('session-a',10,signal),/Invalid audit page/)}
})

const ptc=()=>({id:'preset-ptc',name:'@deepseek-ai/dsh-agent-preset',config:{id:'ptc',order:2,plugins:[
  {id:'tool-bash',name:'@deepseek-ai/dsh-tool-bash',disabled:true},
  {id:'tool-extra',name:'custom/local',config:{permission:'read',scope:{paths:['x']}}},
  {id:'compaction',name:'cordis:group',group:true,isolate:{compaction:true,toolResultPruner:true},config:[
    {id:'compaction-basic',name:'@deepseek-ai/dsh-compaction-basic'},
    {id:'command-compact',name:'@deepseek-ai/dsh-command-compact'},
    {id:'tool-result-pruner',name:'@deepseek-ai/dsh-compaction-tool-result-pruner',disabled:{__jsExpr:'localPolicy'}}
  ]}
]}})
test('derive current effective PTC without restoring user-disabled tools or mutating source',()=>{
  const source=ptc(), original=structuredClone(source)
  const output=derivePreset([source])
  assert.equal(output.id,'ctx-mod')
  assert.equal(output.plugins[2].config[0].name,'dsh-ctx-mod/engine')
  assert.deepEqual(output.plugins.slice(0,2),original.config.plugins.slice(0,2))
  assert.deepEqual(output.plugins[2].config.slice(1),original.config.plugins[2].config.slice(1))
  assert.deepEqual(source,original)
})
test('unsafe custom or disabled source presets fail closed instead of exposing stock tools',()=>{
  for(const mutate of [x=>{x.disabled=true},x=>{x.config.availability='hidden'},x=>{x.config.plugins[2].config[0].disabled=true},
    x=>{x.config.plugins[2].config[0].config={auto:false}},x=>{x.config.plugins[2].config=[]}]){
    const source=ptc(); mutate(source);assert.throws(()=>derivePreset([source]))
  }
  assert.throws(()=>derivePreset([]))
  assert.equal(usesPresetPlane([],['@deepseek-ai/dsh-sdk-preset']),true)
  assert.equal(usesPresetPlane([],['@deepseek-ai/dsh-headless']),false)
  const conditional={name:'@deepseek-ai/dsh-agent-preset',disabled:{__jsExpr:'x'}}
  assert.equal(usesPresetPlane([conditional],[],()=>true),false)
  assert.equal(usesPresetPlane([conditional],[],()=>false),true)

})
