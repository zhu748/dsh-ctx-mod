// Explicit, local, one-shot command entry for official DSH Headless. The
// normal positional argument is a user *prompt*; this driver never follows
// it up or writes settings/Session files directly. See the companion overlay.
import {basename} from 'node:path'
import {effectiveRows,rowDisabled} from './composition.js'

export const name='dsh-ctx-mod-headless-control'
export const inject=['headlessStartup']

function verifySession(header,preset,id,cwd,birth) {
  if(header?.id!==id||!Number.isSafeInteger(header.createdAt)||header.createdAt<0||
      (birth!==undefined&&birth!==header.createdAt))
    throw Error('Session identity changed or cannot be verified')
  if(header.cwd!==cwd)throw Error('Run the control command from this Session’s original working directory')
  if(header.origin!==undefined||header.parentSession!==undefined||header.delegationDepth>0||preset!==null)
    throw Error('Only an ordinary top-level Headless Session without an agent preset can be controlled here')
}

export function commandLine(line) {
  const text=typeof line==='string'&&line.length<=1024&&!/[\u0000-\u001f\u007f]/u.test(line)
    ?line.trim().replace(/\s+/gu,' '):''
  if(text!=='/ctx-mod'&&!text.startsWith('/ctx-mod '))throw Error('Pass one /ctx-mod command, not a model prompt')
  // Never inherit another client's paid fallback choice on an unattended run.
  return text==='/ctx-mod compact'?'/ctx-mod compact if fallback off':text
}

export async function execute(ctx) {
  const signal=ctx.fiber.signal
  await ctx.get('loader')?.await();signal.throwIfAborted()
  const profile=ctx.get('profileContext')
  if(profile?.name!=='headless'||profile.runtimeVersion!=='0.4.1-alpha.2'||
      !profile.startedBundles?.includes('@deepseek-ai/dsh-headless')||!profile.startedBundles.includes('dsh-ctx-mod'))
    throw Error('Use the installed official headless profile for this overlay')
  if(!profile.overlayPaths?.some(p=>basename(p)==='headless-control.patch.yml'))
    throw Error('Use --patch with headless-control.patch.yml for this invocation only')
  const rows=effectiveRows(ctx)
  if(ctx.get('schedule')||rows.some(r=>['@deepseek-ai/dsh-schedule','@deepseek-ai/dsh-goal-round-driver'].includes(r?.name)&&!rowDisabled(r,ctx)))
    throw Error('Do not run model-driving schedules or goal rounds in a command-only invocation')
  const runners=rows.filter(r=>r?.id==='headless-runner')
  if(runners.length!==1||runners[0].name!=='@deepseek-ai/dsh-headless'||!rowDisabled(runners[0],ctx))
    throw Error('The standard Headless prompt driver must be disabled by the control overlay')
  const {sessionId:id,task,json,permissionMode,approvalPolicy,additionalWritableRoots}=ctx.headlessStartup
  if(typeof id!=='string'||!id.trim())throw Error('An existing --session-id is required; no Session was created')
  if(json||permissionMode!==undefined||approvalPolicy!==undefined||additionalWritableRoots?.length)
    throw Error('Control mode accepts only --session-id and a /ctx-mod command. For JSON use /ctx-mod json')
  const line=commandLine(task)
  const engine=ctx.get('compaction'),agents=ctx.get('agents'),sessions=ctx.get('sessions'),commands=ctx.get('commands'),
    presets=ctx.get('agentPresets'),query=ctx.get('sessionQuery'),defaults=ctx.get('agentDefaultModel')
  if(typeof engine?.ctxModPanelSnapshot!=='function'||!commands||!ctx.get('sessionPersistence')||
    !presets||!query||!defaults||!agents||!sessions)
    throw Error('The CTX engine and native Headless Session/command services must be active')
  const fs=ctx.get('fs'),cwd=fs?fs.processPath(await fs.resolve('.')):process.cwd()
  if(agents.get(id))throw Error('Session is already live in this process; no command was sent')
  const observed=await query.observeSession(id,{signal})
  let birth
  try{
    if(observed.source==='live')throw Error('Session is already live in this process; no command was sent')
    const projections=observed.projections?.values
    verifySession(observed.header,projections?.agentPreset,id,cwd)
    birth=observed.header.createdAt
    // Do not let a control invocation start queued work, or balance the user's
    // interrupted turn. Resume that Session normally first.
    if(observed.data.seq!==observed.persistedEventCount||
        projections?.inbox?.['next-turn']?.length!==0||projections?.inbox?.['next-step']?.length!==0)
      throw Error('Session has pending or interrupted work. Resume it normally before using control mode')
  }finally{observed[Symbol.dispose]()}
  signal.throwIfAborted()
  const check=agent=>{
    verifySession(agent.session.header,presets.presetForSession(agent.session),id,cwd,birth)
    if(agent.inbox.nextStep.length||agent.inbox.nextTurn.length)
      throw Error('Session has pending work; no command was sent')
  }
  // Resume uses the native write lease; setup runs while it is held, before
  // publishing the Agent or waking the Inbox. Recheck the actual identity
  // here, not only on the earlier non-exclusive observation. Do not call
  // model.select: the saved Session selection must not change on inspection.
  const handle=await agents.resume({resumeSessionId:id,signal,
    agentOptions:{...defaults.currentSelection()},setup:(_scope,agent)=>{check(agent)}})
  try {
    check(handle.agent);signal.throwIfAborted()
    if(handle.agent.status!=='idle')throw Error('Session is busy; no command was sent')
    const outcome=(await commands.execute(handle.agent,line,[],signal))?.result
    await sessions.flush(handle.agent.session)
    if(outcome?.kind!=='success')throw Error(outcome?.text||'CTX command did not succeed')
    return outcome.text??''
  } finally {await handle.dispose()}
}

export function apply(ctx) {
  const exit=ctx.get('appExit')
  if(typeof exit!=='function')throw Error('A local DSH CLI launcher is required')
  void execute(ctx).then(text=>{process.stdout.write(text+'\n');exit(0)},
    error=>{process.stderr.write('CTX: '+String(error?.message||error)+'\n');exit(1)})
}
