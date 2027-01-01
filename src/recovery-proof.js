// DSH 0.4.1-alpha.2's interruptedTurnClosers/buildForkSeed can close a
// proposed tool request BEFORE a tool/call exists. Such a closer records
// failure, never an execution (or authority to retry a parent fork's work).
// An error code alone is not proof: require the exact Host envelope and a
// matching still-unstarted assistant request in the same open step.
export function notStartedCandidate(e){
  if(e.type!=='tool/result')return false
  const {data:d,surfaceOp,sourceEventSeqs,seq}=e,m=d?.message,id=m?.toolCallId
  return surfaceOp==='append'&&sourceEventSeqs===undefined&&
    d.error?.name==='ToolNotStartedError'&&d.error?.code==='TOOL_NOT_STARTED'&&
    Number.isSafeInteger(d.turn)&&d.turn>=0&&Number.isSafeInteger(d.step)&&d.step>=0&&
    m?.role==='tool'&&m.isError===true&&m.source?.kind==='tool'&&typeof id==='string'&&
    id.length>0&&id.isWellFormed()&&m.source.callId===id&&
    (m.id==='interrupted-tool-result-'+id+'-'+seq||m.id==='forked-tool-result-'+id+'-'+seq)&&
    m.content?.length===1&&m.content[0]?.type==='text'&&typeof m.content[0].text==='string'
}
export async function notStartedProof(events,readVerified){
  if(!events.some(notStartedCandidate))return null
  const awaiting=new Map(),proposed=[],valid=new Set()
  const visit=(e,own)=>{
    const {type,data:d}=e
    if(type==='step/start'||type==='step/end'||type==='turn/start'||type==='turn/end'){
      if(type==='step/start')for(const result of proposed)
        if(result.data.turn===d.turn&&result.data.step===d.step)valid.add(result.seq)
      awaiting.clear();proposed.length=0
    }else if(type==='tool/call'||type==='tool/result'&&e.surfaceOp?.op!=='replace'){
      const id=type==='tool/call'?d.callId:d.message?.toolCallId
      awaiting.delete(id) // an intervening start or settlement disqualifies the later claim
      if(own&&notStartedCandidate(e))awaiting.set(id,e)
    }else if(type==='assistant/message'&&e.surfaceOp==='append'&&d.message?.role==='assistant'&&Array.isArray(d.message.content)){
      const encountered=new Map()
      for(const b of d.message.content)if(b?.type==='tool-call'&&awaiting.has(b.id))
        encountered.set(b.id,encountered.has(b.id)?null:b)
      for(const [id,b] of encountered){
        const result=awaiting.get(id);awaiting.delete(id)
        if(b&&typeof b.name==='string'&&b.name&&typeof b.arguments==='string'&&result.data.turn===d.turn&&result.data.step===d.step)proposed.push(result)
      }
    }
  }
  for(let i=events.length-1;i>=0;i--)visit(events[i],true)
  // Across a transaction/restart, re-read fingerprinted earlier Host events
  // one at a time: eight individually permitted events can exceed a worker
  // heap. This path is exceptional and stops at the active step boundary.
  for(let at=events[0].seq-1;at>=0&&(awaiting.size||proposed.length);at--){
    const [e]=await readVerified(at,at+1);visit(e,false)
  }
  return valid
}
