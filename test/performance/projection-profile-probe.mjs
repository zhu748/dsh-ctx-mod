// Diagnostic-only module copied into a private temporary benchmark target. It
// is never shipped or loaded by the plugin. Counts SQL categories, not SQL
// arguments, session data, paths, or user text.
import {Session} from 'node:inspector/promises'
import {DatabaseSync,StatementSync} from 'node:sqlite'
import {writeFileSync} from 'node:fs'
import {basename} from 'node:path'
export async function profileProjection(file,fn){
  const inspector=new Session;inspector.connect()
  const origExec=DatabaseSync.prototype.exec,orig=new Map(),timings=new Map()
  function record(name,ms){const v=timings.get(name)??{name,calls:0,ms:0};v.calls++;v.ms+=ms;timings.set(name,v)}
  function classify(s,method){
    const q=s.toLowerCase().replace(/\s+/g,' ').trim()
    const action=/^(select|insert|update|delete|replace)\b/.exec(q)?.[1]??method
    const table=/\b(?:into|from|update)\s+([a-z_0-9]+)/.exec(q)?.[1]??'other'
    return action+' '+table
  }
  for(const name of ['run','get','all']){
    const method=StatementSync.prototype[name];orig.set(name,method)
    StatementSync.prototype[name]=function(...args){
      const k=classify(this.sourceSQL,name),t=performance.now()
      try{return method.apply(this,args)}finally{record(k,performance.now()-t)}
    }
  }
  DatabaseSync.prototype.exec=function(s,...args){
    const k=String(s).trim().split(/\s+/)[0].toUpperCase(),t=performance.now()
    try{return origExec.call(this,s,...args)}finally{record('exec '+k,performance.now()-t)}
  }
  let readCalls=0,readWait=0
  const wrap=read=>async(...args)=>{const t=performance.now();try{return await read(...args)}finally{readCalls++;readWait+=performance.now()-t}}
  try{
    await inspector.post('Profiler.enable');await inspector.post('Profiler.setSamplingInterval',{interval:2000});await inspector.post('Profiler.start')
    const start=performance.now(),value=await fn(wrap),wall=performance.now()-start
    const {profile}=await inspector.post('Profiler.stop'),nodes=new Map(profile.nodes.map(n=>[n.id,n.callFrame])),self=new Map()
    for(let i=0;i<(profile.samples??[]).length;i++){
      const f=nodes.get(profile.samples[i]);if(!f)continue
      const location=(f.url?.startsWith('file:')?basename(f.url):'(native/runtime)')+':'+(f.functionName||'(anonymous)')
      self.set(location,(self.get(location)??0)+(profile.timeDeltas[i]??0)/1000)
    }
    const ms=n=>+n.toFixed(2)
    writeFileSync(file,JSON.stringify({diagnostic:true,wallMs:ms(wall),readCalls,readWaitMs:ms(readWait),sql:[...timings.values()].sort((a,b)=>b.ms-a.ms).map(x=>({...x,ms:ms(x.ms)})),cpuSelfSamples:[...self].sort((a,b)=>b[1]-a[1]).slice(0,25).map(([location,x])=>({location,approxMs:ms(x)}))},null,2)+'\n',{mode:0o600})
    return value
  }finally{
    DatabaseSync.prototype.exec=origExec
    for(const [name,method]of orig)StatementSync.prototype[name]=method
    inspector.disconnect()
  }
}
