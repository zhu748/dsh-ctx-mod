// Synthetic fixtures, actual plugin archive/queries and (if supplied) DSH's published
// ArraySessionData.readEvents. No provider/attachment bytes, network or host credentials.
// Usage: node image-audit.mjs --target <extracted-package> --package <tgz> --host-app <fixture-app-dir>
//   --root <private-benchmark-parent> --profile images|sparse-million|large-event --json <path>
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {DatabaseSync,StatementSync} from 'node:sqlite'
import {readFileSync,readdirSync,statSync,mkdtempSync,rmSync,writeFileSync,statfsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {setTimeout as sleep} from 'node:timers/promises'
import {tmpdir} from 'node:os'
const {values:o}=parseArgs({options:Object.fromEntries(['target','package','host-app','root','profile','json','legacy-target'].map(k=>[k,{type:'string'}]))})
const target=resolve(o.target??fileURLToPath(new URL('../../',import.meta.url))),base=resolve(o.root??tmpdir())
const profile=o.profile??'images'
assert(['images','sparse-million','large-event'].includes(profile))
const fs=statfsSync(base)
assert(Number(fs.bavail)*Number(fs.bsize)>1.5*2**30,'need 1.5 GiB free local space')
const hash=b=>createHash('sha256').update(b).digest('hex')
function srcHash(dir=target){
  const h=createHash('sha256')
  const walk=(p,prefix='')=>{for(const e of readdirSync(p,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    const k=prefix+'/'+e.name,path=join(p,e.name)
    if(e.isDirectory())walk(path,k);else if(e.isFile()&&/\.[cm]?js$/.test(k))h.update(k+'\0').update(readFileSync(path)).update('\0')
  }}
  walk(join(dir,'src'));return h.digest('hex')
}
const info={fixture:'synthetic, no provider or real attachments',profile,node:process.version,sqlite:process.versions.sqlite,platform:process.platform,arch:process.arch,
  srcSha256:srcHash(),packageSha256:o.package?hash(readFileSync(o.package)):undefined,version:JSON.parse(readFileSync(join(target,'package.json'))).version,rows:[]}
const mib=n=>+(n/2**20).toFixed(2),ms=n=>+n.toFixed(2)
const n=profile==='sparse-million'?1000000:profile==='images'?8192:12
const stride=profile==='sparse-million'?64:4,refs=profile==='images'?16:1
const sid='perf-images',birth=1700000000000,header={id:sid,createdAt:birth}
const ref=(seq,i)=>({type:'image',attachment:{attachmentId:'fixture-ref-'+seq+'-'+i,mediaType:'image/png',bytes:54,width:3,height:4,name:'img-'+seq+'-'+i+'.png'}})
const sentinel='source-at-beginning-审校',large=profile==='large-event'?'报告a🙂/|'.repeat(1200000):''
function event(seq){
  const pos=seq%stride,block=Math.floor(seq/stride)
  const pictures=()=>Array.from({length:refs},(_,i)=>ref(seq,i))
  const t=text=>({type:'text',text})
  let type='step/start',data={}
  if(pos===0){type='user/message';data={source:{kind:'user'},content:[t(seq===0?sentinel:'request '+block),...pictures()]}}
  if(pos===1){type='assistant/message';data={message:{role:'assistant',content:[t('check fixture row '+seq+(seq===1?large:'')),...pictures()]}}}
  if(pos===2){type='tool/call';data={callId:'call-'+block,name:'read_image',arguments:'{"path":"synthetic.png"}'}}
  if(pos===3){type='tool/result';data={message:{toolCallId:'call-'+block,isError:false,content:[t('done '+block),...pictures()]}}}
  return {seq,time:birth+seq,type,data}
}
const events=Array.from({length:n},(_,i)=>event(i))
let data={get seq(){return events.length},append:vs=>events.push(...vs),readEvents:async(a,b)=>Object.freeze(events.slice(a,b))}
if(o['host-app']){
  const require=createRequire(join(resolve(o['host-app']),'package.json')),entry=require.resolve('@deepseek-ai/dsh-session-data')
  const {ArraySessionData}=await import(pathToFileURL(entry))
  info.hostRead={type:'published ArraySessionData',version:require('@deepseek-ai/dsh-session-data/package.json').version,entrySha256:hash(readFileSync(entry))}
  // Exercise the official retention/slice/flush implementation, not plugins,
  // session event validators, persistence JSONL, gateways, providers or UI.
  data=new ArraySessionData({header,events,inheritedEventCount:0},{})
}else info.hostRead={type:'fixture arrays'}
let calls=0,count=0,largest=0,onRead
const session={id:sid,header,get seq(){return data.seq},async readEvents(a,b){calls++;count+=b-a;largest=Math.max(largest,b-a);onRead?.(a,b);return data.readEvents(a,b)}}
async function measure(name,fn){
  let last=performance.now(),peak=0,gaps=[]
  const sample=()=>{const t=performance.now();gaps.push(t-last);last=t;peak=Math.max(peak,process.memoryUsage.rss())}
  const heartbeat=setInterval(sample,10);await sleep(12);last=performance.now();gaps=[];peak=process.memoryUsage.rss()
  const prev=process.cpuUsage(),start=performance.now(),priorCalls=calls,priorCount=count;largest=0
  try{const v=await fn(),end=performance.now(),cpu=process.cpuUsage(prev);sample();gaps.sort((a,b)=>a-b)
    info.rows.push({name,ms:ms(end-start),cpuMs:ms((cpu.user+cpu.system)/1000),p99GapMs:ms(gaps[Math.ceil(.99*gaps.length)-1]),maxGapMs:ms(gaps.at(-1)),sampledPeakRssMiB:mib(peak),cumulativePeakRssMiB:+(process.resourceUsage().maxRSS/1024).toFixed(2),hostReads:calls-priorCalls,hostEventsRead:count-priorCount,maxReadBatch:largest});return v
  }finally{clearInterval(heartbeat)}
}
const {createRuntime}=await import(pathToFileURL(join(target,'src/runtime.js')))
const work=mkdtempSync(join(base,'dsh-image-audit-')),file=join(work,'state.sqlite');let extraWork
let rt=createRuntime(work)
const list=(opt={})=>rt.images(session,{action:'list',...opt})
const total=m=>Array.from({length:stride},(_,i)=>i<3?Math.floor((m+stride-(i===2?3:i)-1)/stride):0).reduce((x,y)=>x+y,0)*refs
info.events=n;info.images=total(n);info.refsPerImageEvent=refs;info.initialRssMiB=mib(process.memoryUsage.rss());info.largeTextUtf16=large.length
try{
  const cold=await measure('cold',()=>rt.sync(session));assert.equal(cold.cursor,n)
  const db=new DatabaseSync(file,{readOnly:true})
  try{const rows=db.prepare('SELECT role,count(*) n FROM image_history WHERE sid=? GROUP BY role').all(sid);assert.equal(rows.reduce((s,r)=>s+r.n,0),total(n))
    info.databaseMiB=mib(statSync(file).size)
    try{info.imageTableMiB=Object.fromEntries(db.prepare("SELECT name,sum(pgsize) b FROM dbstat WHERE name LIKE 'image_%' GROUP BY name").all().map(r=>[r.name,mib(r.b)]))}catch{/* dbstat is optional in Node SQLite */}
    info.countPlan=db.prepare('EXPLAIN QUERY PLAN SELECT count(*) FROM image_history WHERE sid=? AND seq<=?').all(sid,n-1).map(x=>x.detail)
  }finally{db.close()}
  await measure('hot.sync-8',async()=>{for(let i=0;i<8;i++)assert.equal((await rt.sync(session)).cursor,n)})
  await measure('hot.list-pages-16',async()=>{for(const role of [undefined,'user']){
    let before={}
    for(let i=0;i<8;i++){const page=await list({role,...before,limit:3});assert.equal(page.total,role?Math.ceil(n/stride)*refs:total(n));if(!page.next)break;before=page.next}
  }})
  const a=await measure('get-first-assistant',()=>rt.images(session,{action:'get',id:1,index:1}))
  assert.equal(a.ref.attachmentId,'fixture-ref-1-0')
  await measure('validate-first-assistant',()=>rt.validateImageWitness(session,a.witness))
  const found=await measure('search-old',()=>rt.history(session,{action:'search',query:sentinel,allWindows:true,limit:2}));assert.match(found,/#0 /)
  const missing=await measure('search-miss',()=>rt.history(session,{action:'search',query:'q_NOT_IN_FIXTURE_z',allWindows:true,limit:2}));assert.match(missing,/无匹配/)
  if(profile==='large-event'){
    // If a disposable heavy-source worker exists, measure cancellation after
    // it has actually started (not a pre-aborted no-op). No test overrides.
    const api=await import(pathToFileURL(join(target,'src/performance/dispatch.js')))
    if(typeof api.runImageVerifyWorker==='function'){
      const ctl=new AbortController;let timer,at
      const entered=()=>{timer=setTimeout(()=>{at=performance.now();ctl.abort()},5)}
      process.once('worker',entered)
      try{
        await measure('large-source-cancel',()=>assert.rejects(rt.images(session,{action:'get',id:1,index:1},{signal:ctl.signal}),{name:'AbortError'}))
        assert(Number.isFinite(at));info.largeCancelSettlementMs=ms(performance.now()-at)
        assert.equal((await rt.sync(session)).cursor,n)
      }finally{clearTimeout(timer);process.removeListener('worker',entered)}
    }
  }
  const plus=Array.from({length:4},(_,i)=>event(n+i));data.append(plus)
  await measure('incremental-four',()=>rt.sync(session))
  const ledger=await measure('ledger-append',()=>rt.ledgerAppend(session,{task_id:'audit',title:'archive audit',text:'Confirmed indexing.',status:'in_progress',next_step:'Verify tail.'}));assert.match(ledger,/#L/)
  const handoff=await measure('handoff',()=>rt.handoff(session,{budget:1200,trigger:'manual'}));assert.match(handoff,/archive audit|Confirmed indexing|Verify tail/)
  if(profile!=='large-event'){
    // Deterministic work counters on a separate pass, NEVER timings. No
    // arguments, identifiers, attachment contents or user data are recorded.
    const origGet=StatementSync.prototype.get,origIter=StatementSync.prototype.iterate
    const d={listPages:0,imageCountQueries:0,appendSnapshotRows:0}
    StatementSync.prototype.get=function(...args){
      if(/SELECT count\(\*\) n FROM image_history WHERE/i.test(this.sourceSQL))d.imageCountQueries++
      return origGet.apply(this,args)
    }
    StatementSync.prototype.iterate=function(...args){
      const iter=origIter.apply(this,args)
      if(!/WITH selected.* AS MATERIALIZED/i.test(this.sourceSQL))return iter
      return (function*(){for(const row of iter){d.appendSnapshotRows++;yield row}})()
    }
    try{
      let next={}
      for(let i=0;i<8;i++){const p=await list({role:'assistant',...next,limit:3});d.listPages++;if(!p.next)break;next=p.next}
      await rt.ledgerAppend(session,{task_id:'audit',title:'archive audit',text:'Counters checked.',status:'in_progress',next_step:'Verify tail.'})
      info.extraUntimedCounters=d
    }finally{StatementSync.prototype.get=origGet;StatementSync.prototype.iterate=origIter}
    rt.close()
    let legacyFile=file
    if(o['legacy-target']){
      const oldTarget=resolve(o['legacy-target'])
      extraWork=mkdtempSync(join(base,'dsh-image-actual-v3-'))
      const {createRuntime:legacyRuntime}=await import(pathToFileURL(join(oldTarget,'src/runtime.js')))
      const original=legacyRuntime(extraWork)
      try{assert.equal((await original.sync(session)).cursor,session.seq)}finally{original.close()}
      legacyFile=join(extraWork,'state.sqlite')
      const historical=new DatabaseSync(legacyFile,{readOnly:true});try{assert.equal(historical.prepare('PRAGMA user_version').get().user_version,3)}finally{historical.close()}
      info.backfillFixture={type:'exact v3 plugin writer',srcSha256:srcHash(oldTarget),version:JSON.parse(readFileSync(join(oldTarget,'package.json'))).version}
      rt=createRuntime(extraWork)
    }else{
      info.backfillFixture={type:'image-schema-only synthetic downgrade'}
      // Model a v3 archive with the same exact fingerprints, no v4 image
      // source metadata. This is a controlled migration, not historic user data.
      const old=new DatabaseSync(file)
      try{
        // The increase in freelist pages after dropping *only* this extension's
        // image tables/indices estimates their allocated footprint without a VACUUM.
        const freePages=()=>old.prepare('PRAGMA freelist_count').get().freelist_count
        const previous=freePages(),pageSize=old.prepare('PRAGMA page_size').get().page_size
        old.exec('DROP TRIGGER IF EXISTS image_forward_cleanup_t; DROP TRIGGER IF EXISTS image_forward_cleanup_s; DROP TABLE IF EXISTS image_forward_cursor; DROP TABLE IF EXISTS image_forwarded; DROP TABLE IF EXISTS image_forward_sources; DROP TRIGGER image_delete_on_tombstone; DROP TRIGGER image_delete_on_session; DROP TABLE image_history; DROP TABLE image_replay; DROP TABLE image_index_cursor; PRAGMA user_version=3')
        info.imageSchemaAllocatedMiB=mib((freePages()-previous)*pageSize)
      }finally{old.close()}
      rt=createRuntime(work)
    }
    const ctl=new AbortController;let abortAt
    onRead=(a,b)=>{if(a>=1024&&!ctl.signal.aborted){abortAt=performance.now();ctl.abort()}}
    await measure('v3-backfill-cancel-after-1024',()=>assert.rejects(rt.images(session,{action:'list'},{signal:ctl.signal}),{name:'AbortError'}));info.cancelSettlementMs=ms(performance.now()-abortAt)
    const check=new DatabaseSync(legacyFile,{readOnly:true});try{const at=check.prepare('SELECT cursor FROM image_index_cursor WHERE sid=?').get(sid)?.cursor??0;assert(at>0&&at<n);info.backfillCommittedAtCancel=at}finally{check.close()}
    onRead=undefined
    const page=await measure('v3-backfill-resume',()=>list());assert.equal(page.total,total(n+4));assert.equal(page.items[0].id,n+3)
  }
  info.success=true
}catch(e){info.success=false;info.error=String(e.stack??e);process.exitCode=1}
finally{rt.close();for(const p of [work,extraWork].filter(Boolean))rmSync(p,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
assert.equal(info.srcSha256,srcHash(),'target changed mid-run')
const result=JSON.stringify(info,null,2)+'\n'
if(o.json)writeFileSync(o.json,result);process.stdout.write(result)
