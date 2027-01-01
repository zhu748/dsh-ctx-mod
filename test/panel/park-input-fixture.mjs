// Disposable official Host test only. Never installed in the npm payload.
import {createRequire} from 'node:module'
import {writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
const {createUserMessage}=await import(pathToFileURL(createRequire(process.env.E2E_DSH_BIN).resolve('@deepseek-ai/dsh-llm')))
export const inject=['sessions']
export function apply(ctx) {
  ctx.on('agent/created',async({agent})=>{
    agent.inbox.append('next-turn',createUserMessage({source:{kind:'user'},content:[{type:'text',text:'Parked synthetic user input; do not consume during control.'}]}))
    await ctx.sessions.flush(agent.session)
    writeFileSync(process.env.CTX_TEST_PARKED_SESSION,agent.id,{mode:0o600})
    process.exit(73) // only this explicitly configured synthetic subprocess
  })
}
