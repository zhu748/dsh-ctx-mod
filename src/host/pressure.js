import {readSurfaceEvents,routeTools,toolDeclarations} from './policy.js';

// Captures the actual presentation the host is already assembling; don't
// trigger a second assembly (context providers may have side effects).
export function capturePresentation(assembly,context,initial,renderPrompt,renderContextSections) {
  if(!context?.session||!context.toolStep)return null;
  const complete=initial?.sections?.find(x=>x.complete);
  const sections=complete?[complete]:assembly.sections;
  return {
    route:context.modelSelection,
    // A pure render of the already accepted assembly, invoked only if the
    // host must replay a previously shadowed runtime-context snapshot.
    ...(renderContextSections?{runtimeSections:()=>renderContextSections(assembly)}:{}),
    tools:toolDeclarations(context.toolStep.declarations),
    sections:sections.map(section=>({
      name:section.name,order:section.order,retire:!!section.retire,complete:!!section.complete,
      replacement:section.replacement,
      text:renderPrompt({...assembly,sections:[{...section,retire:false}]})
    })),
  };
}
const modelBlock=(text)=>({role:'user',content:[{type:'text',text}]});
const sysBlock=content=>({role:'system',content:content.map(text=>({type:'text',text}))});

// Count pending model messages with the same host density and adapter-owned
// image/file projections as the token meter. No external file content read.
function priceAdmissions(ctx,route,messages=[],session) {
  const meter=ctx.tokenMeter,pending=[];
  let total=0;
  for(const message of messages){
    total+=meter.estimateMessage(message);
    for(const block of message.content??[]){
      if(block.type==='image')pending.push(block);
      if(block.type!=='file')continue;
      const text=ctx.llm.fileRequestText?.(block.attachment);
      if(typeof text==='string')total+=meter.estimateMessage(modelBlock(text))-meter.estimateMessage({...message,content:[block]});
    }
  }
  const pricing=pending.length&&route?.provider&&route?.model?ctx.llm.imageRequestPricing?.(route.provider,route.model):undefined;
  if(!pricing)return {admissionTokens:total,imageRepriceTokens:0};
  // DSH asks for all occurrences in request order. A legal route can price
  // an earlier occurrence differently once a later image is admitted.
  // deriveMessages is the host's cached projected surface (incl. offload
  // marks), never bytes. Text-only admissions do not inspect that surface.
  const previous=[];
  for(const m of session?.deriveMessages?.()??[])for(const b of m.content)if(b.type==='image')previous.push(b);
  const prices=images=>{
    const result=pricing.priceImages(images);
    if(result.length!==images.length)throw Error('宿主 image 配价数量不符');
    return result;
  };
  const overhead=meter.estimateMessage({role:'user',content:[]});
  const cost=p=>p.visualTokens+meter.estimateMessage(modelBlock(p.text))-overhead;
  const combined=prices([...previous,...pending]);
  let delta=0;
  if(previous.length){
    const old=prices(previous);
    for(let i=0;i<old.length;i++)delta+=cost(combined[i])-cost(old[i]);
  }
  for(let i=0;i<pending.length;i++){
    total+=cost(combined[previous.length+i])-meter.estimateMessage({role:'user',content:[pending[i]]})+overhead;
  }
  return {admissionTokens:total,imageRepriceTokens:delta};
}
export function measureMessages(ctx,route,messages=[]) {
  return priceAdmissions(ctx,route,messages).admissionTokens;
}

// The public host waterfall exposes the actual prompt contribution
// presentation, not its private SystemPrompt.systemUpdates closure. Existing
// sections are folded from the host's system nodes. Charge the conservative
// appended delta (including replacement notices); compaction may rebuild the
// system head later, so this remains explicitly a prospective estimate.
export async function systemDelta(meter,session,planned,signal) {
  if(!planned?.sections)return 0;
  const seqs=(session.surface.systemNodes??[]).map(x=>x.seq);
  const events=await readSurfaceEvents(session,seqs,signal), states=new Map();
  let complete=false;
  for(const seq of seqs){
    const m=events.get(seq)?.data?.message,src=m?.source;
    if(!src)continue;
    if(src.reset){states.clear();complete=false;}
    if(src.complete){states.clear();complete=true;}
    for(const s of src.sections??[]){
      if(s.state==='retired')states.delete(s.name);
      else states.set(s.name,{text:m.content?.[s.contentIndex]?.text??'',order:s.order});
    }
  }
  const inputs=[], nextComplete=planned.sections.some(s=>s.complete);
  if(nextComplete!==complete){
    inputs.push('From this point onward, the following system-prompt sections replace all earlier system-prompt sections.');
    inputs.push(...planned.sections.filter(s=>!s.retire).map(s=>s.text));
  }else{
    for(const section of planned.sections){
      const old=states.get(section.name);
      if(section.retire){if(old)inputs.push(section.text);continue;}
      if(!old&&section.text)inputs.push(section.text);
      else if(old&&(old.text!==section.text||old.order!==section.order)){
        if(old.text!==section.text)inputs.push(section.replacement??(section.text?
          'The following replaces the earlier instructions from '+section.name+'.':
          'The earlier instructions from '+section.name+' no longer apply.'));
        inputs.push(section.text);
      }
    }
  }
  return inputs.length?meter.estimateMessage(sysBlock(inputs)):0;
}

// When a previous request header exists, DSH's buildRequest appends one
// additional developer message for added/removed tool *names*. Pricing the
// new schemas in the header alone misses that message. A first-ever header
// and description-only changes do not create a registry delta.
function registryDelta(meter,previous,declarations){
  if(!previous||!Array.isArray(declarations))return 0;
  const before=new Set((previous.tools??[]).map(t=>t.name)),after=new Set(declarations.map(t=>t.name));
  const content=[];
  for(const toolName of after)if(!before.has(toolName))content.push({type:'tool-addition',toolName});
  for(const toolName of before)if(!after.has(toolName))content.push({type:'tool-removal',toolName});
  return content.length?meter.estimateMessage({role:'developer',content}):0;
}

export async function nextPressure(ctx,agent,header,admission,planned,signal,rebuild=false,restoreRuntime=false) {
  const projectedHeader=planned?.tools?routeTools(header,planned.tools):header;
  const measure=ctx.tokenMeter.measure(agent.session,projectedHeader);
  const registryDeltaTokens=registryDelta(ctx.tokenMeter,agent.session.requestHeader?.(),planned?.tools);
  const {admissionTokens,imageRepriceTokens}=priceAdmissions(ctx,projectedHeader?.config,admission??[],agent.session);
  let runtimeReplayTokens=0;
  if(restoreRuntime&&planned?.runtimeSections&&!admission?.some(m=>m.source?.kind==='runtime-context')){
    // DSH RuntimeContextProjection.project reasserts the current facts (or
    // explicitly clears them) when their previous node was shadowed. The
    // earlier pre-step claim need not contain an update: it was still live
    // on that surface. Do not refresh or call context providers a second time.
    const sections=planned.runtimeSections();
    const body=sections.map(s=>s.text).join('\n\n').replace(/<\/system-reminder\s*>/gi,t=>'<\\'+t.slice(1));
    const text=sections.length?
      '<system-reminder>\nThe following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.\n\n'+body+'\n</system-reminder>':
      '<system-reminder>\nCurrent runtime context: none. Earlier runtime-context snapshots no longer apply.\n</system-reminder>';
    runtimeReplayTokens=ctx.tokenMeter.estimateMessage(modelBlock(text));
  }
  let systemDeltaTokens;
  if(rebuild&&planned?.sections){
    // After a logged summary, DSH replaces (not appends to) its system head
    // and empties the other system nodes. Old instructions which no longer
    // exist in this composition must not block a now-fitting model switch.
    const old=new Set(agent.session.surface.systemNodes.map(n=>n.seq));
    const prior=measure.nodes.reduce((n,row)=>n+(old.has(row.seq)?row.tokens:0),0);
    const text=planned.sections.filter(s=>!s.retire&&s.text.trim()).map(s=>s.text);
    systemDeltaTokens=(text.length?ctx.tokenMeter.estimateMessage(sysBlock(text)):0)-prior;
  }else systemDeltaTokens=await systemDelta(ctx.tokenMeter,agent.session,planned,signal);
  return {header:projectedHeader,measure,admissionTokens,imageRepriceTokens,systemDeltaTokens,registryDeltaTokens,runtimeReplayTokens,
    projectedTokens:Math.max(0,measure.totalTokens+admissionTokens+imageRepriceTokens+systemDeltaTokens+registryDeltaTokens+runtimeReplayTokens),
    projectionSource:planned?'next-step-captured':'last-envelope-plus-admission'};
}

