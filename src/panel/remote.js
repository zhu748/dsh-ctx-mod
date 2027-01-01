// A strict, owner-only Typert Remote. Unlike /ctx-mod json, a read never creates
// command/run or command/done events. It does NOT resume cold Sessions, mount a
// preset or call a conversation provider. Open the target Session first.
import { TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
const service = 'ctxModPanel', pkg = 'dsh-ctx-mod'
const sessionId = value => {
  if (typeof value !== 'string' || value.length < 1 || value.length > 256 || /[\u0000-\u001f]/u.test(value))
    throw Error('Invalid Session identity')
  return value
}
const codec = (name, parse) => ({mode:'strict',typeSymbol:name,create:()=>({parse})})
export const descriptor = {
  id:pkg+'#'+service+'/read',service,namespace:service,method:'read',
  invocation:{kind:'direct'},
  parameters:[{name:'sessionId',wire:'sessionId',source:'json',codec:codec('SessionId',sessionId)}],
  cancellation:{parameter:'signal'},
  // Status is carried as a JSON string with an explicit version. Browser
  // validates structurally before rendering; no prototype-bearing wire values.
  result:codec('string',v=>{if(typeof v!=='string')throw Error('Invalid status');return v}),
}
export class CtxModPanelRemote extends TypertRemoteService {
  static inject = ['typert','agents']
  constructor(ctx) {
    super(ctx,service)
    ctx.typert.register({package:pkg,face:'host',schemas:[],model:{services:[],events:[],objects:[]},
      invocations:[descriptor]})
  }
  async read(id, signal) {
    // Gateway checks non-owner resource grants BEFORE dispatch. Keep this
    // second explicit check too: future grant policies must not expose logs,
    // global settings or any Session to a shared viewer.
    if(this.ctx.invocation?.peer?.principal?.kind!=='owner')
      throw new RemoteError('ctxModPanel/owner-only','CTX panel is only available to the owner.',{})
    id=sessionId(id);signal?.throwIfAborted()
    const agent=this.ctx.agents.get(id)
    if(!agent)throw new RemoteError('ctxModPanel/inactive','CTX panel: open this Session first (it is not active).',{})
    const presets=this.ctx.get('agentPresets')
    const engine=presets?.serviceFor(agent,'compaction')??agent.ctx.get('compaction')
    if(typeof engine?.ctxModPanelSnapshot!=='function')
      throw new RemoteError('ctxModPanel/not-ctx','CTX panel: this Session does not use the CTX engine. Choose CTX 编码 for a new Session.',{})
    const result=await engine.ctxModPanelSnapshot(agent,signal)
    signal?.throwIfAborted()
    if(this.ctx.agents.get(id)!==agent)throw new RemoteError('ctxModPanel/closed','CTX panel: Session closed while reading. Reopen and refresh.',{})
    return JSON.stringify(result)
  }
}
