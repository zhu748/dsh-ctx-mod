/* Optional test of the exact shipped browser factory with real React and
 * controlled RPC latency. DSH transport/model mocked; Web E2E is separate.
 * npm install --prefix "$DEPS" react@19.2.0 react-test-renderer@19.2.0
 * REACT_DEPS="$DEPS/node_modules" node test/panel/react-race.cjs
 */
'use strict'
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path')
const dep=n=>process.env.REACT_DEPS?require(path.join(process.env.REACT_DEPS,n)):require(n)
const React=dep('react'), {create,act}=dep('react-test-renderer')
global.IS_REACT_ACT_ENVIRONMENT=true
let loader,component,dict
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../src/panel/client.js'),'utf8'),
  {window:{__ModuleLoader__:{load:d=>loader=d}},AbortController})
async function main(){
 await loader.factory(p=>p==='react'?React:{Input:'input',Button:'button'}).apply({
   inject(_names,apply){apply(this)},effect:fn=>fn(),locale:{register(ns,d){dict=d.en}},remote:{$mount:async()=>{}},
   slots:{inject:(name,fn)=>fn(),register:(_cfg,fn)=>{component=fn}}
 })
 const h=React.createElement
 let sel={next:{provider:'test',model:'large'}}, listeners=new Set()
 const source={subscribe:f=>{listeners.add(f);return()=>listeners.delete(f)},getSnapshot:()=>sel}
 const switchModel=()=>{sel={next:{provider:'test',model:'small'}};for(const f of listeners)f()}
 const byId={s1:{displayTitle:'A',retainedBy:{mainView:1}},s2:{displayTitle:'B',retainedBy:{mainView:0}}}
 const sessionList={ids:['s1','s2'],byId}
 let ratio=.8,saver,records=[],logs=[],malformed=false,allowed=true, fallback={s1:false,s2:false}
 const props={view:'page',t:k=>dict[k],modelSource:id=>source,useSessions:select=>select(sessionList),useSessionAccess:()=>allowed,
  read:async(id)=>{
    records.push('read:'+id+':'+ratio+':'+sel.next.model)
    return JSON.stringify({version:1,thresholdRatio:ratio,model:sel.next.model,provider:'test',summaryFallback:fallback[id],
      windowTokens:sel.next.model==='large'?200000:100000,thresholdTokens:(sel.next.model==='large'?200000:100000)*ratio,
      usedTokens:0,logs:malformed?[null]:logs})
  },
  run:async(id,line)=>{
    records.push('write:'+id+':'+line)
    if(line.startsWith('/ctx-mod threshold'))return new Promise(ok=>saver=()=>{ratio=.63;records.push('commit:0.63');ok('saved')})
    if(line==='/ctx-mod compact'){logs=[{phase:'failure',trigger:'manual',timestamp:Date.now(),before:100,after:100,reason:'stale ledger'}];throw Error('stale ledger')}
    if(line==='/ctx-mod fallback on if off'){fallback[id]=true;return 'saved'}
    if(line==='/ctx-mod fallback off if on'){fallback[id]=false;return 'saved'}
    throw Error(line)
  }}
 const tick=()=>new Promise(ok=>setImmediate(ok))
 let r;await act(async()=>{r=create(h(component,props));await tick()})
 const button=(label)=>r.root.findAllByType('button').find(b=>b.props.children===label)
 const input=()=>r.root.findByType('input')
 assert.equal(input().props.value,'80')
 await act(async()=>{input().props.onChange({target:{value:'63'}});await tick()})
 await act(async()=>{r.root.findByType('form').props.onSubmit({preventDefault(){}});await tick()})
 assert.ok(saver);assert.ok(input().props.disabled)
 assert.ok(records.includes('write:s1:/ctx-mod threshold 63% if 0.8'))
 await act(async()=>{switchModel();await tick()})
 assert.equal(input().props.value,'80');assert.ok(input().props.disabled)
 await act(async()=>{saver();await tick();await tick()})
 assert.equal(input().props.value,'63');assert.equal(input().props.disabled,false)
 assert.ok(records.includes('read:s1:0.63:small'))
 // A rejected compaction triggers its own latest status read while preserving
 // the error. No manual refresh is required to show the actual failure log.
 await act(async()=>{button('Compact now').props.onClick();await tick()})
 await act(async()=>{button('Confirm').props.onClick();await tick();await tick()})
 const ui=JSON.stringify(r.toJSON())
 assert.match(ui,/stale ledger/);assert.match(ui,/Operation failed or its outcome/)
 assert.match(ui,/"failure"/)
 // Fallback requires a separate explicit confirmation and is Session-scoped.
 await act(async()=>{button('Allow model fallback').props.onClick();await tick()})
 assert.equal(fallback.s1,false)
 await act(async()=>{button('Confirm').props.onClick();await tick();await tick()})
 assert.equal(fallback.s1,true);assert.equal(fallback.s2,false)
 await act(async()=>{r.root.findByType('select').props.onChange({target:{value:'s2'}});await tick();await tick()})
 assert.ok(button('Allow model fallback'))
 // Invalid schema must not crash or keep dangerous stale controls enabled.
 malformed=true;await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 assert.ok(input().props.disabled);assert.match(JSON.stringify(r.toJSON()),/Missing or unsupported host status/)
 await act(async()=>r.unmount())
 console.log(JSON.stringify({modelSwitchDuringWrite:true,postMutationRatio:ratio,immediateFailureLog:true,sessionFallback:true,malformedSchemaRejected:true,records},null,2))
}
main().catch(e=>{console.error(e);process.exit(1)})
