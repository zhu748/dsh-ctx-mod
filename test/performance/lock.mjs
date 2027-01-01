// Isolated contention experiment. The other process releases the lock independently of the blocked thread.
import {DatabaseSync} from 'node:sqlite'
import {fork} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {once} from 'node:events'
import assert from 'node:assert/strict'
const [mode,dbPath,timeArg]=process.argv.slice(2)
if(mode==='--child'){
 const db=new DatabaseSync(dbPath);db.exec('BEGIN IMMEDIATE');process.send({locked:true})
 await delay(+timeArg);db.exec('ROLLBACK');db.close();process.disconnect()
}else{
 const target=resolve(mode??fileURLToPath(new URL('../../',import.meta.url))), lockMs=Number(dbPath??2000)
 assert(Number.isInteger(lockMs)&&lockMs>=20&&lockMs<=10000,'duration must be 20..10000 ms')
 const {createRuntime}=await import(pathToFileURL(join(target,'src/runtime.js')))
 const work=mkdtempSync(join(tmpdir(),'dsh-perf-lock-'))
 const r=createRuntime(work);let child,exit
 try{
   const previous=await r.getSettings()
   child=fork(fileURLToPath(import.meta.url),['--child',join(work,'state.sqlite'),String(lockMs)],{stdio:['ignore','ignore','inherit','ipc']})
   exit=once(child,'exit')
   const got=await Promise.race([once(child,'message'),exit.then(([code])=>{throw Error('lock process exited early: '+code)})])
   assert(got[0]?.locked)
   const t=performance.now();let last=t,maxGap=0,ok=false,error=null
   const timer=setInterval(()=>{const n=performance.now();maxGap=Math.max(maxGap,n-last);last=n},10)
   let elapsed
   try{
     try{await r.setSettings({thresholdRatio:.37});ok=true}catch(e){error=e.message}
     elapsed=performance.now()-t;await delay(25)
   }finally{clearInterval(timer)}
   await exit
   assert.equal((await r.getSettings()).thresholdRatio,ok ? .37 : previous.thresholdRatio)
   console.log(JSON.stringify({synthetic:true,node:process.version,platform:process.platform,lockMs,api:'setSettings',ok,error,elapsedMs:+elapsed.toFixed(2),heartbeatMaxGapMs:+maxGap.toFixed(2)},null,2))
   if(process.argv.includes('--check'))assert(maxGap<1000,'main thread stalled for '+maxGap.toFixed(2)+' ms')
 }finally{if(child?.exitCode===null){child.kill();await exit?.catch(()=>{})}await r.close();rmSync(work,{recursive:true,force:true,maxRetries:5,retryDelay:120})}
}
