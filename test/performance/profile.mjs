// Opt-in, synthetic fixtures ONLY. Do not enable in a live host.
// Separate diagnostic pass: extra instrumentation changes timing.
import {Session} from 'node:inspector/promises'
import {StatementSync} from 'node:sqlite'
import {relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
export async function profileHandoff(target,fn,save){
  const counts=new Map,orig=StatementSync.prototype.all,inspector=new Session
  function bucket(stmt){
    const s=stmt.sourceSQL.toLowerCase()
    if(s.includes('h.origin')&&s.includes('h.callid'))return 'materialize history metadata/projections'
    if(s.includes('from ledger'))return 'materialize ledger'
    return 'other SQLite SELECT.all'
  }
  StatementSync.prototype.all=function(...args){
    const k=bucket(this),held=counts.get(k)??{operation:k,calls:0,rows:0,ms:0},t=performance.now()
    try{const rows=orig.apply(this,args);held.rows+=rows.length;return rows}
    finally{held.ms+=performance.now()-t;held.calls++;counts.set(k,held)}
  }
  inspector.connect()
  try{
    await inspector.post('Profiler.enable');await inspector.post('Profiler.setSamplingInterval',{interval:1000});await inspector.post('Profiler.start')
    const t=performance.now(),result=await fn(),wall=performance.now()-t
    const {profile}=await inspector.post('Profiler.stop'), nodes=new Map(profile.nodes.map(n=>[n.id,n.callFrame])),self=new Map
    for(let i=0;i<(profile.samples??[]).length;i++){
      const f=nodes.get(profile.samples[i]);if(!f)continue
      let module='(external/native)'
      if(f.url?.startsWith('file:')){const path=relative(resolve(target,'src'),fileURLToPath(f.url));if(!path.startsWith('..'))module=path.replaceAll('\\','/')}
      const key=module+':'+(f.functionName||'(anonymous)');self.set(key,(self.get(key)??0)+profile.timeDeltas[i]/1000)
    }
    const ms=n=>+n.toFixed(2)
    save({kind:'extra diagnostic pass, synthetic handoff',wallMs:ms(wall),sqliteAll:[...counts.values()].map(r=>({...r,ms:ms(r.ms)})),selfSamples:[...self].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([location,t])=>({location,approxMs:ms(t)}))})
    return result
  }finally{StatementSync.prototype.all=orig;inspector.disconnect()}
}
