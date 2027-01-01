// Synthetic event stream for the actual plugin runtime/SQLite; NO real model or DSH service.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,statfsSync,writeFileSync} from 'node:fs'
import {tmpdir,freemem,totalmem,release,cpus} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
const {values:v}=parseArgs({options:Object.fromEntries([...['target','events','sessions','tasks','long-kib','root','json','payload','phase','repeat'].map(k=>[k,{type:'string'}]),['large',{type:'boolean'}],['profile-handoff',{type:'boolean'}],['profile-append',{type:'boolean'}]])})
const num=(k,d,lo,hi)=>{const n=Number(v[k]??d);assert(Number.isSafeInteger(n)&&n>=lo&&n<=hi,'invalid --'+k);return n}
const target=resolve(v.target??fileURLToPath(new URL('../../',import.meta.url)))
const events=num('events',10_000,100,1_000_000), sessions=num('sessions',2,1,8)
const tasks=num('tasks',500,1,10_000), longKiB=num('long-kib',512,4,32768)
const payloadProfile=v.payload??'repeated',phase=v.phase??'full'
assert(['repeated','mixed'].includes(payloadProfile),'--payload repeated or mixed')
assert(['full','cold','hot'].includes(phase),'--phase full, cold or hot')
const repeat=num('repeat',3,1,8)
const heavy=events*sessions>=350_000 || tasks>=5000 || longKiB>=16384
assert(!heavy||v.large,'large profile: explicitly pass --large; see docs/PERFORMANCE.md')
const base=resolve(v.root??tmpdir());mkdirSync(base,{recursive:true})
const fs=statfsSync(base), mib=x=>+(x/2**20).toFixed(2), round=x=>+x.toFixed(2)
// A conservative capacity guard, not a promised measured bound.
const expected=events*sessions*3200+longKiB*1024*10
assert(Number(fs.bavail)*Number(fs.bsize)>expected+256*2**20,'insufficient free disk for this stress run; choose --root')
const available=process.availableMemory() // libuv may see a tighter process/container allowance than os.freemem()
assert(!heavy||Math.min(freemem(),available)>Math.min(events*sessions*2500+500*2**20,3*2**30),'low available RAM; reduce --events')
const treeBytes=p=>readdirSync(p,{withFileTypes:true}).reduce((s,d)=>s+(d.isDirectory()?treeBytes(join(p,d.name)):statSync(join(p,d.name)).size),0)
const pkg=JSON.parse(readFileSync(join(target,'package.json'),'utf8'))
const git=(...args)=>spawnSync('git',['-C',target,...args],{encoding:'utf8'}).stdout?.trim()
function sourceHash(onlyPerformance=false){
const digest=createHash('sha256')
function fingerprint(dir,key=''){for(const item of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
  const path=join(dir,item.name),name=key+'/'+item.name
  if(item.isDirectory()) fingerprint(path,name)
  else if(item.isFile()&&/\.[cm]?js$/.test(name)&&(!onlyPerformance||/^\/(core\/|performance\/|store\.js$|runtime\.js$)/.test(name))) digest.update(name+'\0').update(readFileSync(path)).update('\0')
}}
fingerprint(join(target,'src'));return digest.digest('hex')
}
const rows=[], result={schema:1,source:{sourceTreeSha256:sourceHash(),runtimeCoreSha256:sourceHash(true),version:pkg.version,commit:git('rev-parse','HEAD'),trackedChanges:!!git('status','--porcelain','--untracked-files=no')},host:{node:process.version,os:process.platform,arch:process.arch,sqlite:process.versions.sqlite,cpu:cpus()[0]?.model,release:release(),hostRamMiB:mib(totalmem())},synthetic:true,parameters:{eventsPerSession:events,sessions,syntheticTasks:tasks,longFieldKiB:longKiB,payload:{toolArgsChars:650,toolOutputChars:2400,assistantChars:800},heartbeatIntervalMs:10},rows}
async function measure(name,fn){
  let last=performance.now(),worst=0,ticks=0;const gaps=[];const tick=()=>{const n=performance.now();gaps.push(n-last);worst=Math.max(worst,n-last);last=n;ticks++}
  const timer=setInterval(tick,10);await delay(20);last=performance.now();worst=0;ticks=0;gaps.length=0
  const wall=performance.now(),rssBefore=process.memoryUsage.rss(),usage=process.resourceUsage();let value,elapsed,after
  try{value=await fn();elapsed=performance.now()-wall;after=process.resourceUsage();await delay(20)}finally{clearInterval(timer)}
  gaps.sort((a,b)=>a-b);const pct=p=>gaps.length?round(gaps[Math.ceil(p*gaps.length)-1]):null
  rows.push({name,cpuUserMs:round((after.userCPUTime-usage.userCPUTime)/1000),cpuSystemMs:round((after.systemCPUTime-usage.systemCPUTime)/1000),fsReadOps:after.fsRead-usage.fsRead,fsWriteOps:after.fsWrite-usage.fsWrite,p95GapMs:pct(.95),p99GapMs:pct(.99),ms:round(elapsed),maxHeartbeatGapMs:round(worst),maxHeartbeatOverdueMs:round(Math.max(0,worst-10)),ticks,rssBeforeMiB:mib(rssBefore),rssAfterMiB:mib(process.memoryUsage.rss()),processPeakRssMiB:round(process.resourceUsage().maxRSS/1024)})
  return value
}
const fixed=1700000000000
if(payloadProfile!=='repeated')result.parameters.payloadProfile=payloadProfile
if(phase!=='full')result.parameters.phase=phase
if(phase==='hot')result.parameters.repeat=repeat
// A separate mixed synthetic corpus models diverse command/diagnostic/code
// lines; precompute a bounded ring so generator CPU does not dominate projection.
const corpus=[]
if(payloadProfile==='mixed'){
  let seed=0x5f3759df
  const rnd=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0}
  const hex=()=>rnd().toString(16).padStart(8,'0')
  const names=['checkTimestamp','renderResult','updateRecords','restartWorker','normalizePath','readArguments','cacheSession','buildLedger','parseInput','retryRequest']
  const files=['src/parser.ts','lib/context.js','test/rebuild.spec.mjs','tools/validate.py','src/session/store.ts','docs/状态.md']
  const verbs=['WARN','INFO','ERROR','TRACE','DEBUG','NOTICE'],notes=['timeout','invalid input','version mismatch','preserve spacing','Unicode 🧪','retry next step','unexpected EOF','权限不足']
  for(let k=0;k<128;k++){
    const lines=[]
    for(let n=0;n<42;n++){
      const ident=names[rnd()%names.length],file=files[rnd()%files.length],note=notes[rnd()%notes.length],tag=hex()+hex()
      switch(rnd()%4){
        case 0: lines.push(`2026-09-27T10:23:${rnd()%60}Z [${verbs[rnd()%verbs.length]}] worker=${rnd()%99} task=${tag} ${note} (${file}:${rnd()%900})`);break
        case 1: lines.push(`export async function ${ident}(entry_${n}, opts={}) { return Promise.resolve(entry_${n}?.value ?? "${tag}"); } // ${note}`);break
        case 2: lines.push(`$ node --test "${file}" --name "${ident}" --trace-warnings # request=${tag} | exit=${rnd()%9}`);break
        default: lines.push(JSON.stringify({path:file,id:tag,status:verbs[rnd()%verbs.length],offset:rnd()%99999,why:note,task:ident}))
      }
    }
    const text=lines.join('\n');corpus.push({toolOut:text.slice(0,2400).padEnd(2400,' '),cmd:text.slice(901,1551).padEnd(650,' '),say:text.slice(1451,2251).padEnd(800,' ')})
  }
}
const repeated={toolOut:'x'.repeat(2400),cmd:'a'.repeat(650),say:'q'.repeat(800)}
function session(index){
  const sid='performance-'+index;let n=events
  const user={role:'user',source:{kind:'user'},content:[{type:'text',text:'必须保留 UTC，下一步测试解析器。'}]}
  const aseq=((events-4)>>2)*4+3
  const key='needle-end-'+sid,exact='tail_field_'+sid,first='historical-start-'+sid
  const long='😃'.repeat(longKiB*128)+exact+'中'.repeat(Math.floor(longKiB*512/3))
  function event(seq){
    const block=Math.floor(seq/4),id=sid+'-'+block,{toolOut,cmd,say}=corpus.length?corpus[block%corpus.length]:repeated; let type,data
    switch(seq%4){
      case 0: type=seq===0?'user/message':'step/start';data=seq===0?user:{};break
      case 1:type='assistant/message';data={message:{role:'assistant',content:[{type:'text',text:say+block}]}};break
      case 2:type='tool/call';data={callId:id,name:'bash',arguments:JSON.stringify({command:cmd+id})};break
      case 3:type='tool/result';data={message:{toolCallId:id,isError:false,content:[{type:'text',text:seq===aseq?long+key:toolOut+(seq===3?first:id)}]}};break
    }
    return {seq,time:fixed+seq,type,data}
  }
  return {id:sid,header:{id:sid,createdAt:fixed,cwd:'/synthetic/no-workspace-access'},get seq(){return n},advance:()=>{n+=4},aseq,key,exact,first,long,readEvents:async(a=0,b=n)=>Array.from({length:b-a},(_,k)=>event(a+k))}
}
const mod=p=>import(pathToFileURL(join(target,'src',p)).href)
const {createRuntime}=await mod('runtime.js'),{readLedger,buildHandoff,estimateTokens}=await mod('core/index.js')
const {renderDecisions}=await mod('core/ported/decisions.js')
const work=mkdtempSync(join(base,'dsh-ctx-perf-'));let r
const entry={task_id:'parser',title:'解析',status:'in_progress',text:'已确认 UTC 格式。',next_step:'继续修复解析器并测试。'}
try{
  r=createRuntime(work)
  const ss=Array.from({length:sessions},(_,i)=>session(i)),s=ss[0]
  const synced=await measure('sync.cold.parallel-sessions',()=>Promise.all(ss.map(x=>r.sync(x))))
  assert(synced.every(q=>q.cursor===events))
  await measure('sync.warm.parallel-sessions',()=>Promise.all(ss.map(x=>r.sync(x))))
  ss.forEach(x=>x.advance())
  await measure('sync.incremental.four-events-each',()=>Promise.all(ss.map(x=>r.sync(x))))
  if(phase==='hot'){
    // Reuse a fully indexed synthetic archive for several hot operations;
    // no keyword queries or large-field pages between repeats.
    for(let i=0;i<repeat;i++){
      const append=await measure('hot.ledger.append.'+(i+1),()=>r.ledgerAppend(s,{...entry,text:entry.text+' 验收 '+i}))
      assert.match(append,/#L/)
      const h=await measure('hot.handoff.'+(i+1),()=>r.handoff(s,{budget:1200,trigger:'manual'}))
      assert.match(h,/解析/);assert(estimateTokens(h)<=1200)
    }
    if(v['profile-append']){
      const {profileProjection}=await import('./projection-profile-probe.mjs')
      const path=join(work,'append-profile.json')
      await profileProjection(path,()=>r.ledgerAppend(s,{...entry,text:entry.text+' 诊断'}))
      result.appendDiagnostic=JSON.parse(readFileSync(path,'utf8'));rmSync(path)
    }
  }
  if(phase==='full'){
  const ledger=await measure('ledger.append',()=>r.ledgerAppend(s,entry));assert.match(ledger,/#L1/)
  const line=await measure('ledger.exact',()=>r.ledgerRead(s,{query:'#L1'}));assert.match(line,/解析/)
  for(const [name,q,seq] of [['tail-hit',s.key,s.aseq],['old-hit',s.first,3],['miss','NOT_IN_ANY_EVENT',null]]){
    const hit=await measure('history.search.'+name,()=>r.history(s,{action:'search',query:q}))
    if(seq===null)assert.match(hit,/无匹配/);else assert.match(hit,new RegExp('#'+seq+' '))
  }
  const offset=s.long.indexOf(s.exact)-2
  const body=await measure('history.exact.deep-page',()=>r.history(s,{action:'read',id:s.aseq,field:'text',offset,limit:96}))
  assert(body.endsWith((s.long+s.key).slice(offset,offset+96)), 'exact UTF-16 deep page mismatch')
  await measure('history.exact.burst-16',async()=>{
    for(let i=0;i<16;i++){const off=Math.floor(i*(s.long.length-100)/16)
      const out=await r.history(s,{action:'read',id:s.aseq,field:'text',offset:off,limit:96})
      const p=out.indexOf('\n'),header=out.slice(0,p),bounds=/\[(\d+),(\d+)\)/.exec(header)
      assert(bounds&&+bounds[1]===off&&+bounds[2]>off,'missing page bounds');assert.equal(out.slice(p+1),(s.long+s.key).slice(off,+bounds[2]))
    }
  })
  await measure('history.search.burst-8',async()=>{
    for(let i=0;i<8;i++)assert.match(await r.history(s,{action:'search',query:i%2?s.key:s.first,limit:1}),new RegExp('#'+(i%2?s.aseq:3)+' '))
  })
  if(ss.length>1){
    const other=await r.history(ss[1],{action:'read',id:ss[1].aseq,field:'text',offset,limit:96})
    assert(!other.includes(s.exact)&&other.includes(ss[1].exact),'cross-session data leak')
  }
  const h=await measure('handoff.runtime.large-history',()=>r.handoff(s,{budget:1200,trigger:'manual'}));assert.match(h,/解析/);result.runtimeHandoffTokens=estimateTokens(h)
  assert(result.runtimeHandoffTokens<=1200)
  if(v['profile-handoff']){
    const {profileHandoff}=await import('./profile.mjs')
    const extra=await profileHandoff(target,()=>r.handoff(s,{budget:1200,trigger:'manual'}),x=>{result.handoffDiagnostic=x})
    assert.equal(extra,h,'extra diagnostic pass changed handoff')
  }
  const active=Array.from({length:tasks},(_,i)=>({...entry,task_id:'task-'+i,title:'任务 '+i,seq:i+1,ts:fixed+i,window:1})), history=[{seq:0,window:1,ts:fixed,role:'user',door:'user',text:'必须保留 UTC'}]
  const large={history,ledger:active,window:1,now:fixed+tasks,budget:1200}
  const home=await measure('ledger.home.many-active',()=>readLedger(large));result.activeHomeTokens=estimateTokens(home)
  const largeH=await measure('handoff.many-active',()=>buildHandoff(large));result.activeHandoffTokens=estimateTokens(largeH);assert(result.activeHandoffTokens<=1200)
  await measure('ledger.home.many-done',()=>readLedger({...large,ledger:active.map(e=>({...e,status:'done'}))}))
  const ds=active.map(e=>({seq:e.seq,window:1,text:'决定 '+e.seq+'：必须保存格式。',ts:e.ts}))
  const decision=await measure('decisions.render.many',()=>renderDecisions(ds,2500,1));assert(decision.includes('决定 '+tasks+'：'))
  }
  result.onDiskMiBBeforeClose=mib(treeBytes(work));result.success=true
} catch(e){result.success=false;result.error=e.message;process.exitCode=1}
finally{try{await r?.close()}finally{rmSync(work,{recursive:true,force:true,maxRetries:5,retryDelay:120})}}
result.source.unchangedAtExit=sourceHash()===result.source.sourceTreeSha256
result.source.runtimeCoreUnchangedAtExit=sourceHash(true)===result.source.runtimeCoreSha256
const json=JSON.stringify(result,null,2)+'\n'
if(v.json){const out=resolve(v.json);mkdirSync(dirname(out),{recursive:true});writeFileSync(out,json)}
process.stdout.write(json)
