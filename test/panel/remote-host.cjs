/* Optional owner-boundary test using the real DSH Typert gateway, not a
 * browser or provider. Only synthetic agents and in-process Peer objects.
 * DSH_CLI_BIN=... [DSH_TEST_TARBALL=...] node test/panel/remote-host.cjs
 */
'use strict'
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),assert=require('node:assert/strict')
const bin=fs.realpathSync(process.env.DSH_CLI_BIN||path.join(__dirname,'../../node_modules/@deepseek-ai/dsh/lib/bin.js'))
const resolver=require('node:module').createRequire(bin)
const scope=path.dirname(path.dirname(resolver.resolve('@deepseek-ai/dsh-typert-protocol/package.json')))
const lab=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-ctx-remote-auth-'))
try{
 fs.mkdirSync(path.join(lab,'node_modules'));fs.symlinkSync(scope,path.join(lab,'node_modules','@deepseek-ai'),'dir')
 const src=path.join(lab,'src');fs.mkdirSync(src);fs.writeFileSync(path.join(lab,'package.json'),JSON.stringify({type:'module'}))
 const entry=path.join(lab,'remote.mjs')
 if(process.env.DSH_TEST_TARBALL){
   cp.execFileSync('tar',['-xzf',path.resolve(process.env.DSH_TEST_TARBALL),'-C',src,'--strip-components=2','package/src'])
 }else fs.cpSync(path.join(__dirname,'../../src'),src,{recursive:true})
 fs.copyFileSync(path.join(src,'panel','remote.js'),entry)
 fs.writeFileSync(path.join(lab,'auth.mjs'),String.raw`
import assert from 'node:assert/strict'
import {Context} from '@deepseek-ai/cordis'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import {Peer} from '@deepseek-ai/dsh-client-connection'
import {CtxModPanelRemote} from './remote.mjs'
import {createRuntime} from './src/runtime.js'
import {fileURLToPath} from 'node:url'
const root=new Context(),seen=[]
let drift=false
const check=()=>{if(drift)throw Object.assign(Error('synthetic internal path should not escape'),{code:'CTX_ARCHIVE_IDENTITY_CHANGED'})}
const engine={ctxModPanelSnapshot:async(a)=>{check();seen.push(['snapshot',a.id]);return {version:1}},
 ctxModPanelLogs:async(a,beforeId,limit)=>{check();seen.push(['page',a.id,beforeId,limit]);return {rows:[],nextBeforeId:null,hasMore:false}}}
const agent={id:'synthetic-s1',ctx:{get:name=>name==='compaction'?engine:undefined}}
root.provide('agents',{get:id=>id===agent.id?agent:undefined})
await root.use(TypertRegistry);await root.use(RemoteAccessService);await root.use(TypertGateway)
await root.use(CtxModPanelRemote)
const owner=new Peer(root,{principal:{kind:'owner'}}),notOwner=new Peer(root,{principal:{kind:'ctx-panel-test-reader'}})
const read=(peer,sessionId=agent.id)=>root.typertGateway.invoke({peer,namespace:'ctxModPanel',method:'read',args:{sessionId}})
const logs=(peer,beforeId,sessionId=agent.id)=>root.typertGateway.invoke({peer,namespace:'ctxModPanel',method:'readLogs',args:{sessionId,beforeId}})
try {
 const value=await read(owner);assert.equal(JSON.parse(value).version,1)
 assert.equal(JSON.parse(await logs(owner,42)).hasMore,false)
 await assert.rejects(read(notOwner),e=>e.code==='remote-access/denied')
 await assert.rejects(logs(notOwner,42),e=>e.code==='remote-access/denied')
 // An artificial integration grant in this disposable Context only; even
 // then neither endpoint exposes owner-only data. No real policy changes.
 root.remoteAccess.registerPolicy('ctx-panel-test-reader',{bindings:()=>[
  {role:{name:'synthetic grant',resource:'global',actions:['ctxModPanel/read','ctxModPanel/readLogs']},resource:{kind:'global'}}
 ]})
 await assert.rejects(read(notOwner),e=>e.code==='ctxModPanel/owner-only')
 await assert.rejects(logs(notOwner,42),e=>e.code==='ctxModPanel/owner-only')
 await assert.rejects(read(owner,'cold-session'),e=>e.code==='ctxModPanel/inactive')
 await assert.rejects(logs(owner,42,'cold-session'),e=>e.code==='ctxModPanel/inactive')
 const invalid=e=>e.code==='gateway/input-invalid'||e.code==='gateway/arguments-invalid'
 await assert.rejects(read(owner,{id:'not-string'}),invalid)
 for(const bad of [0,-1,'42',1.5,Number.MAX_SAFE_INTEGER+1])await assert.rejects(logs(owner,bad),invalid)
 drift=true
 const mapped=e=>e.code==='ctxModPanel/archive-changed'&&!e.message.includes('synthetic internal path')
 await assert.rejects(read(owner),mapped)
 await assert.rejects(logs(owner,42),mapped)
 assert.deepEqual(seen,[['snapshot',agent.id],['page',agent.id,42,20]])
 // Real archive with two runtime connections, local-only synthetic state:
 // reject the old cache even when a stale host still has an active Agent.
 const dir=fileURLToPath(new URL('./state',import.meta.url)),db=createRuntime(dir),external=createRuntime(dir)
 const first={id:agent.id,header:{id:agent.id,createdAt:1},seq:0,readEvents:async()=>[]}
 try{
  agent.session=first;await db.sync(first)
  db.audit(first,{attempt:'synthetic',trigger:'manual',phase:'failure',before:null,after:null,reason:'prior session only'})
  Object.assign(engine,{
   ctxModPanelSnapshot:async a=>({...db.getSettings(a.session),auditPage:await db.logsPage(a.session)}),
   ctxModPanelLogs:async(a,beforeId)=>db.logsPage(a.session,{beforeId}),
  })
  assert.equal(JSON.parse(await read(owner)).auditPage.rows[0].reason,'prior session only')
  assert.equal(JSON.parse(await logs(owner,42)).rows[0].reason,'prior session only')
  agent.session={...first,header:{...first.header,createdAt:2}}
  const mismatch=e=>e.code==='ctxModPanel/session-replaced'&&!e.message.includes('prior session only')
  await assert.rejects(read(owner),mismatch);await assert.rejects(logs(owner,42),mismatch)
  agent.session=first;await external.removeSessions([first.id])
  const deleted=e=>e.code==='ctxModPanel/session-deleted'
  await assert.rejects(read(owner),deleted);await assert.rejects(logs(owner,42),deleted)
 }finally{db.close();external.close()}
 console.log(JSON.stringify({sameIdChangedBirthRejectsBothReads:true,externalDeletionRejectsBothReads:true,ownerSnapshotAndPage:true,nonOwnerDefaultDenied:true,nonOwnerEvenWithSyntheticGrantDenied:true,inactiveNeverActivated:true,malformedCursorAndIdentityRejected:true,archiveIdentityDriftMappedBothEndpoints:true},null,2))
}finally{await owner.dispose();await notOwner.dispose();await root.fiber.dispose()}
`)
 const r=cp.spawnSync(process.execPath,[path.join(lab,'auth.mjs')],{encoding:'utf8',timeout:30000})
 assert.equal(r.status,0,r.stderr||String(r.error));process.stdout.write(r.stdout)
}finally{fs.rmSync(lab,{recursive:true,force:true})}
