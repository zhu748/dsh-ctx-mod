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
let exportedBlob
const browserDocument={visibilityState:'visible',createElement:()=>({click(){},remove(){}}),body:{appendChild(){}}}
const clientSource=process.env.DSH_TEST_TARBALL?
  require('node:child_process').execFileSync('tar',['-xOzf',process.env.DSH_TEST_TARBALL,'package/src/panel/client.js'],{encoding:'utf8'}):
  fs.readFileSync(path.join(__dirname,'../../src/panel/client.js'),'utf8')
vm.runInNewContext(clientSource,
  {window:{__ModuleLoader__:{load:d=>loader=d}},AbortController,document:browserDocument,Blob,
   URL:{createObjectURL:blob=>{exportedBlob=blob;return 'blob:test'},revokeObjectURL(){}},setTimeout:f=>f()})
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
 let ratio=.4,saver,records=[],logs=[],malformed=false,denied=false,archiveFault=false,olderFault=false,hasMore=false,allowed=true, fallback={s1:false,s2:false}
 let oldRows=[],integrity=null,holdSnapshot,releaseSnapshot,extraStatus={}
 const auditPage=(rows,hasMore=false)=>({rows,hasMore,nextBeforeId:hasMore?rows.at(-1)?.auditId:null,integrityNotice:integrity})
 const props={view:'page',t:k=>dict[k],modelSource:id=>source,useSessions:select=>select(sessionList),useSessionAccess:()=>allowed,
  read:async(id)=>{
    records.push('read:'+id+':'+ratio+':'+sel.next.model)
    if(denied)throw Object.assign(Error('Owner access denied'),{code:'ctxModPanel/owner-only'})
    if(archiveFault)throw Object.assign(Error('Changed archive'),{code:archiveFault===true?'ctxModPanel/archive-changed':archiveFault})
    const captured=JSON.stringify({version:1,thresholdRatio:ratio,model:sel.next.model,provider:'test',...extraStatus,summaryFallback:fallback[id],
      windowTokens:sel.next.model==='large'?200000:100000,thresholdTokens:Math.floor((sel.next.model==='large'?200000:100000)*ratio),
      usedTokens:0,measurement:'host-estimate',projectionSource:'current-surface',auditPage:auditPage(malformed?[null]:logs,hasMore)})
    if(holdSnapshot)await new Promise(ok=>{releaseSnapshot=ok})
    return captured
  },
  readOlder:async()=>{if(olderFault)throw Object.assign(Error('Changed archive'),{code:olderFault===true?'ctxModPanel/archive-changed':olderFault});return auditPage(oldRows)},
  run:async(id,line)=>{
    records.push('write:'+id+':'+line)
    if(line.startsWith('/ctx-mod threshold'))return new Promise(ok=>saver=()=>{ratio=.63;records.push('commit:0.63');ok('saved')})
    if(line==='/ctx-mod compact if fallback off'){logs=[{auditId:3,phase:'failure',trigger:'manual',timestamp:Date.now(),before:100,after:100,reason:'stale ledger'}];throw Error('stale ledger')}
    if(line==='/ctx-mod fallback on if off'){fallback[id]=true;return 'saved'}
    if(line==='/ctx-mod fallback off if on'){fallback[id]=false;return 'saved'}
    throw Error(line)
  }}
 const tick=()=>new Promise(ok=>setImmediate(ok))
 let r;await act(async()=>{r=create(h(component,props));await tick()})
 const button=(label)=>r.root.findAllByType('button').find(b=>b.props.children===label)
 const input=()=>r.root.findByType('input')
 assert.equal(input().props.value,'40')
 await act(async()=>{input().props.onChange({target:{value:'63'}});await tick()})
 await act(async()=>{r.root.findByType('form').props.onSubmit({preventDefault(){}});await tick()})
 assert.ok(saver);assert.ok(input().props.disabled)
 assert.ok(records.includes('write:s1:/ctx-mod threshold 63% if 0.4'))
 await act(async()=>{switchModel();await tick()})
 assert.equal(input().props.value,'40');assert.ok(input().props.disabled)
 await act(async()=>{saver();await tick();await tick()})
 assert.equal(input().props.value,'63');assert.equal(input().props.disabled,false)
 assert.ok(records.includes('read:s1:0.63:small'))
 // A real model switch can rebuild a much smaller system head; the host
 // reports signed system/image deltas and separate nonnegative overheads.
 extraStatus={systemDeltaTokens:-250,imageRepriceTokens:-4,registryDeltaTokens:12,runtimeReplayTokens:22,switchNoticeTokens:35}
 await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 assert.equal(input().props.disabled,false)
 const signedView=JSON.stringify(r.toJSON());for(const label of ['System prompt delta','Image repricing delta','Tool registry delta','Runtime context replay','Model change notice'])assert.match(signedView,new RegExp(label));assert.match(signedView,/-250 tokens/);assert.match(signedView,/-4 tokens/)
 extraStatus={}
 // A rejected compaction triggers its own latest status read while preserving
 // the error. No manual refresh is required to show the actual failure log.
 await act(async()=>{button('Compact now').props.onClick();await tick()})
 await act(async()=>{button('Confirm').props.onClick();await tick();await tick()})
 const ui=JSON.stringify(r.toJSON())
 assert.match(ui,/stale ledger/);assert.match(ui,/Operation failed or its outcome/)
 assert.match(ui,/"failure"/);assert.ok(records.includes('write:s1:/ctx-mod compact if fallback off'))
 // Fallback requires a separate explicit confirmation and is Session-scoped.
 await act(async()=>{button('Allow model fallback').props.onClick();await tick()})
 assert.equal(fallback.s1,false)
 await act(async()=>{button('Confirm').props.onClick();await tick();await tick()})
 assert.equal(fallback.s1,true);assert.equal(fallback.s2,false)
 await act(async()=>{r.root.findByType('select').props.onChange({target:{value:'s2'}});await tick();await tick()})
 assert.ok(button('Allow model fallback'))
 // A high-precision ratio saved through CLI does not turn the rounded
 // display field into an unsaved draft or cause a spurious CAS on Enter.
 ratio=.63123456789;await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 assert.equal(input().props.value,'63.1235');assert.ok(button('Save ratio').props.disabled)
 const writesBefore=records.filter(s=>s.startsWith('write:')).length
 await act(async()=>{r.root.findByType('form').props.onSubmit({preventDefault(){}});await tick()})
 assert.equal(records.filter(s=>s.startsWith('write:')).length,writesBefore)
 // Invalid schema must not crash or keep dangerous stale controls enabled.
 malformed=true;await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 assert.ok(input().props.disabled);assert.match(JSON.stringify(r.toJSON()),/Missing or unsupported host status/)
 // Starting a retry after a failed read is not a fresh, successful read.
 // Stale rows may be inspected with a warning, not exported as current.
 assert.ok(button('Download displayed audit events').props.disabled)
 holdSnapshot=true;malformed=false
 await act(async()=>{button('Refresh from host').props.onClick();await tick()})
 assert.ok(button('Download displayed audit events').props.disabled)
 assert.match(JSON.stringify(r.toJSON()),/Missing or unsupported host status/)
 await act(async()=>{holdSnapshot=false;releaseSnapshot();await tick()})
 assert.equal(button('Download displayed audit events').props.disabled,false)
 // Authoritative owner rejection wipes previously cached owner-only data,
 // even if an integrator's generic useSessionAccess hook stays permissive.
 malformed=false;denied=true;await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 assert.equal(r.root.findAllByType('input').length,0)
 assert.doesNotMatch(JSON.stringify(r.toJSON()),/stale ledger/)
 assert.match(JSON.stringify(r.toJSON()),/Owner access denied/)
 // Dedicated archive identity drift, from either authorized snapshot read or
 // older-page fetch, cannot leave previous logs or settings visible.
 denied=false;await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 assert.equal(input().props.disabled,false)
 archiveFault=true;await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 assert.equal(r.root.findAllByType('input').length,0);assert.doesNotMatch(JSON.stringify(r.toJSON()),/stale ledger/)
 assert.match(JSON.stringify(r.toJSON()),/archive file identity changed/)
 archiveFault=false;hasMore=true;await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 assert.ok(button('Older events'));olderFault=true
 await act(async()=>{button('Older events').props.onClick();await tick();await tick()})
 assert.equal(r.root.findAllByType('input').length,0);assert.doesNotMatch(JSON.stringify(r.toJSON()),/stale ledger/)
 assert.match(JSON.stringify(r.toJSON()),/archive file identity changed/)
 // A cached older page, raw event details and its download must all use
 // the verification status from the latest authorized host read.
 olderFault=false;oldRows=[{auditId:2,phase:'success',trigger:'manual',timestamp:1,before:100,after:31,projectedAfter:35,durability:'confirmed'},
   {auditId:1,phase:'recovered',trigger:'manual',timestamp:1,before:100,after:null,reason:'reconciled with checkpoint'}]
 await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 await act(async()=>{button('Older events').props.onClick();await tick();await tick()})
 assert.equal(JSON.parse(r.root.findAllByType('pre')[0].props.children).phase,'success')
 integrity={phase:'archive-conflict',trigger:'integrity',timestamp:2,before:null,after:null,reason:'Archive diverged'}
 await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 const [details,pastRecovery]=r.root.findAllByType('pre').map(p=>JSON.parse(p.props.children))
 assert.equal(details.durability,'unverified');assert.equal(details.previousDurability,'confirmed')
 assert.equal(pastRecovery.phase,'unverified-recovery');assert.equal(pastRecovery.previousReason,'reconciled with checkpoint')
 await act(async()=>{button('Download displayed audit events').props.onClick();await tick()})
 await act(async()=>{button('Download').props.onClick();await tick()})
 const downloaded=JSON.parse(await exportedBlob.text())
 assert.equal(downloaded.integrityNotice.phase,'archive-conflict');assert.deepEqual(downloaded.rows,[details,pastRecovery])
 // Two independent reads can overlap. A delayed *older* snapshot cannot
 // resurrect state after the newer page request reports a replaced archive.
 integrity=null;await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
 const droppedUnverifiedPage=!button('Latest events')
 if(!droppedUnverifiedPage)await act(async()=>{button('Latest events').props.onClick();await tick()})
 holdSnapshot=true
 await act(async()=>{button('Refresh from host').props.onClick();await tick()})
 assert.ok(releaseSnapshot);olderFault=true
 await act(async()=>{button('Older events').props.onClick();await tick();await tick()})
 assert.equal(r.root.findAllByType('input').length,0)
 await act(async()=>{holdSnapshot=false;releaseSnapshot();await tick();await tick()})
 assert.deepEqual({phase:details.phase,after:details.after,projectedAfter:details.projectedAfter,droppedUnverifiedPage,
  cachedPanelsAfterFault:r.root.findAllByType('input').length},
  {phase:'unverified-success',after:null,projectedAfter:null,droppedUnverifiedPage:true,cachedPanelsAfterFault:0})
 // The old entry can still be present in this host's selector when another
 // process tombstones it, or when a different Session reuses its ID.
 for(const code of ['ctxModPanel/session-deleted','ctxModPanel/session-replaced'])for(const viaPage of [false,true]){
   olderFault=archiveFault=false;await act(async()=>{button('Refresh from host').props.onClick();await tick();await tick()})
   assert.ok(!input().props.disabled)
   if(viaPage)olderFault=code;else archiveFault=code
   await act(async()=>{button(viaPage?'Older events':'Refresh from host').props.onClick();await tick();await tick()})
   assert.equal(r.root.findAllByType('input').length,0)
   assert.doesNotMatch(JSON.stringify(r.toJSON()),/stale ledger/);assert.match(JSON.stringify(r.toJSON()),/cached settings and logs were cleared/)
 }
 // Optional public counters are absent on compatible older hosts. When
 // present use the host's lower-bound/unknown semantics, not invented zeroes.
 olderFault=archiveFault=false;extraStatus={window:3,settledRequestsSinceSwitch:7,switchesLastHour:4,switchesLastHourLowerBound:true,activeTasks:null}
 await act(async()=>{button('Refresh from host').props.onClick();await tick()})
 const countField=key=>r.root.findAllByType('dt').find(x=>x.props.children===key).parent.findByType('dd').props.children
 assert.equal(countField('Current window'),'3');assert.equal(countField('Window switches in the last hour'),'At least 4')
 assert.equal(countField('Active tasks'),'Not reported')
 extraStatus={window:'three'};await act(async()=>{button('Refresh from host').props.onClick();await tick()})
 assert.ok(input().props.disabled);assert.match(JSON.stringify(r.toJSON()),/Missing or unsupported/)
 extraStatus={}
 // A peer's model switch is a fresh observation, not permission to
 // silently discard or rebase a local unsaved ratio. If the global value
 // changed too, keep the draft, reveal the conflict, and require refresh.
 olderFault=archiveFault=false;await act(async()=>{button('Refresh from host').props.onClick();await tick()})
 await act(async()=>{input().props.onChange({target:{value:'70'}});await tick()})
 await act(async()=>{sel={next:{provider:'test',model:'large'}};for(const f of listeners)f();await tick();await tick()})
 assert.equal(input().props.value,'70');assert.equal(button('Save ratio').props.disabled,false)
 await act(async()=>{ratio=.67;switchModel();await tick();await tick()})
 assert.equal(input().props.value,'70');assert.equal(button('Save ratio').props.disabled,true)
 assert.match(JSON.stringify(r.toJSON()),/Another client changed the ratio while you were editing/)
 await act(async()=>{button('Refresh from host').props.onClick();await tick()})
 assert.equal(input().props.value,'67');assert.equal(button('Save ratio').props.disabled,true)
 // Explicitly picked s2 disappears while its compaction confirmation is open.
 // Never point those controls at the surviving s1 without another choice.
 await act(async()=>{button('Compact now').props.onClick();await tick()})
 sessionList.ids=['s1'];await act(async()=>{r.update(h(component,{...props}));await tick()})
 assert.equal(r.root.findAllByType('input').length,0);assert.equal(button('Confirm'),undefined)
 assert.match(JSON.stringify(r.toJSON()),/selected Session is no longer available/)
 sessionList.ids=['s1','s2'];await act(async()=>{r.update(h(component,{...props}));await tick()})
 assert.equal(r.root.findAllByType('input').length,0,'a reappearing or reused id still needs an explicit selection')
 await act(async()=>{r.root.findByType('select').props.onChange({target:{value:'s1'}});await tick()})
 assert.equal(input().props.value,'67')
 await act(async()=>r.unmount())
 console.log(JSON.stringify({modelSwitchPreservesUnsavedDraft:true,changedRatioDoesNotSilentlyRebaseDraft:true,removedExplicitSessionNeverRetargetsControls:true,modelSwitchDuringWrite:true,postMutationRatio:0.63,highPrecisionCliRatio:.63123456789,immediateFailureLog:true,sessionFallback:true,highPrecisionCliRatioNotDirty:true,malformedSchemaRejected:true,authoritativeDenialClearsCache:true,archiveIdentityDriftClearsBothReads:true,deletionAndReusedIdClearCachedData:true,lateSnapshotCannotReviveCache:true,olderPageDownloadMatchesVerifiedView:true,records},null,2))
}
main().catch(e=>{console.error(e);process.exit(1)})
