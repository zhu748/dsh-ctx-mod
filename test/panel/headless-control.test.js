import test from 'node:test'
import assert from 'node:assert/strict'
import {commandLine,execute} from '../../src/panel/headless-control.js'

function fixture() {
  const header={id:'s',cwd:'/work',createdAt:2},seen=[]
  const observation={source:'prepared',header,projections:{values:{agentPreset:null,inbox:{'next-turn':[],'next-step':[]}}},
    data:{seq:7},persistedEventCount:7,[Symbol.dispose](){seen.push('release-observation')}}
  const live={id:'s',status:'idle',session:{header:{...header}},inbox:{nextTurn:[],nextStep:[]}}
  const app={profileContext:{name:'headless',runtimeVersion:'0.4.1-alpha.2',overlayPaths:['/pack/headless-control.patch.yml'],startedBundles:['@deepseek-ai/dsh-headless','dsh-ctx-mod']},
    compaction:{ctxModPanelSnapshot(){}},agentPresets:{presetForSession:()=>null},
    commands:{async execute(agent,line){assert.equal(agent,live);seen.push(line);return {result:{kind:'success',text:'ok'}}}},
    agentDefaultModel:{currentSelection:()=>({})},fs:{resolve:async()=>'/work',processPath:s=>s},
    sessions:{flush:async()=>seen.push('flush')},sessionQuery:{observeSession:async()=>observation},sessionPersistence:{},
    agents:{get:()=>undefined,async resume({resumeSessionId,setup}){
      assert.equal(resumeSessionId,'s');seen.push('resume');setup({},live)
      return {agent:live,dispose:async()=>seen.push('dispose')}
    }}}
  const ctx={fiber:{signal:new AbortController().signal},get:k=>app[k],headlessStartup:{sessionId:'s',task:'/ctx-mod compact'}}
  ctx[Symbol.for('cordis.entry')]={parent:{data:[{id:'headless-runner',name:'@deepseek-ai/dsh-headless',disabled:true}]}}
  return {ctx,live,app,observation,seen}
}

test('Headless control: plain compact cannot inherit paid fallback; never forwards arbitrary model tasks',()=>{
  for(const text of ['/ctx-mod compact',' /ctx-mod   compact  ','/ctx-mod\u00a0compact'])
    assert.equal(commandLine(text),'/ctx-mod compact if fallback off')
  assert.equal(commandLine('/ctx-mod compact if fallback on'),'/ctx-mod compact if fallback on')
  for(const line of ['/compact','/ctx-modx','help','/ctx-mod\ntext','/ctx-mod\u0000logs','/ctx-mod '+ 'x'.repeat(1024)])assert.throws(()=>commandLine(line))
})

test('Headless control: only dispatch after exact native resume and recheck, then flush and close',async()=>{
  const {ctx,seen}=fixture()
  assert.equal(await execute(ctx),'ok')
  assert.deepEqual(seen,['release-observation','resume','/ctx-mod compact if fallback off','flush','dispose'])
})

test('Headless control: preserve pending/unfinished work and refuse mismatched Session identity, scope or profile',async()=>{
  for(const mutate of [
    x=>{x.ctx.headlessStartup.sessionId=''},x=>{x.ctx.headlessStartup.approvalPolicy='never'},
    x=>{x.app.profileContext.overlayPaths=[]},x=>{x.ctx[Symbol.for('cordis.entry')].parent.data[0].disabled=false},x=>{x.app.profileContext.name='web'},x=>{x.app.profileContext.runtimeVersion='0.4.2'},
    x=>{x.observation.header.cwd='/other'},x=>{x.observation.header.origin='subagent'},
    x=>{x.observation.projections.values.agentPreset='ctx-mod'},x=>{x.observation.persistedEventCount=5},
    x=>{x.observation.projections.values.inbox['next-step'].push({})},
    x=>{x.live.session.header.createdAt++},x=>{x.live.inbox.nextTurn.push({})},
    x=>{x.app.agents.get=()=>x.live},
  ]){
    const x=fixture();mutate(x)
    await assert.rejects(execute(x.ctx))
    assert.ok(!x.seen.some(s=>s.startsWith('/ctx-mod')));assert.ok(!x.seen.includes('flush'))
  }
})
