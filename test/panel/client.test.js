import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

// Exercises the exact lazy-CJS file shipped to a DSH browser. Cordis/React
// rendering is intentionally NOT simulated by this test: actual Web UI
// acceptance is separate. These tests cover the load/slot/RPC boundary.
function load(execute) {
  let def, reg, component, dictionaries
  const React={createElement:(type,props,...children)=>({type,props,children})}
  const box={window:{__ModuleLoader__:{load(d){def=d}}}}
  vm.runInNewContext(readFileSync(new URL('../../src/panel/client.js',import.meta.url),'utf8'),box)
  assert.equal(def.id,'dsh-ctx-mod')
  const entry=def.factory(key=>{
    if(key==='react')return React
    if(key==='@deepseek-ai/dsh-client-ui-primitives/client')return {Input:'input',Button:'button'}
    throw Error('non-baseline browser dependency: '+key)
  })
  entry.apply({effect:fn=>fn(),locale:{register(ns,d){dictionaries=d}},remote:{commands:{execute}},
    slots:{inject:(name,fn)=>fn(),register:(cfg,fn)=>{reg=cfg;component=fn}}})
  return {reg,component,dictionaries}
}

test('browser half mounts on the external bundle’s own configuration page',()=>{
  const {reg,component,dictionaries}=load()
  assert.equal(reg.name,'plugins.bundle.config');assert.equal(reg.key,'dsh-ctx-mod')
  assert.equal(component({view:'summary',t:k=>dictionaries.zh[k]}),'免摘要的上下文压缩')
  assert.deepEqual(Object.keys(dictionaries.en).sort(),Object.keys(dictionaries.zh).sort())
})

test('panel reads the selected Session through the official commands.execute envelope',async()=>{
  let recorded
  const json='{"thresholdRatio":0.65,"thresholdTokens":8000,"logs":[]}'
  const {reg}=load(async(id,line,attachments)=>{recorded={id,line,attachments};return {ok:true,value:{commandId:'c1',result:{kind:'success',text:json}}}})
  assert.equal(await reg.inject().run('session-A','/ctx-mod json'),json)
  assert.deepEqual(JSON.parse(JSON.stringify(recorded)),{id:'session-A',line:'/ctx-mod json',attachments:[]})
})

test('denied, missing or rejected host operations do not show success',async()=>{
  for(const [make,matcher] of [
    [()=>({ok:false,error:{code:'permission_denied',message:'No access'}}),/permission_denied/],
    [()=>({ok:true}),/unavailable/],
    [()=>({ok:true,value:{result:{kind:'error',text:'stale ledger'}}}),/stale ledger/],
  ]) await assert.rejects(load(make).reg.inject().run('s','/ctx-mod compact'),matcher)
  let called=false
  await assert.rejects(load(()=>{called=true}).reg.inject().run('','/ctx-mod compact'),/No Session/)
  assert.equal(called,false)
})
