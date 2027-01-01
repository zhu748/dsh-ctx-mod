import {readSurfaceEvents,routeTools,toolDeclarations} from './policy.js';

// Captures the actual presentation the host is already assembling; don't
// trigger a second assembly (context providers may have side effects).
export function capturePresentation(assembly,context,initial,renderPrompt) {
  if(!context?.session||!context.toolStep)return null;
  const complete=initial?.sections?.find(x=>x.complete);
  const sections=complete?[complete]:assembly.sections;
  return {
    route:context.modelSelection,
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
export function measureMessages(ctx,route,messages=[]) {
  const meter=ctx.tokenMeter;
  let total=0;
  for(const message of messages){
    total+=meter.estimateMessage(message);
    const pricing=route?.provider&&route?.model?ctx.llm.imageRequestPricing?.(route.provider,route.model):undefined;
    const images=(message.content??[]).filter(b=>b.type==='image');
    if(pricing&&images.length){
      const priced=pricing.priceImages(images);
      if(priced.length!==images.length)throw Error('宿主 image 配价数量不符');
      for(let ix=0;ix<images.length;ix++){
        const block=images[ix],p=priced[ix];
        total+=p.visualTokens+meter.estimateMessage(modelBlock(p.text))-meter.estimateMessage({...message,content:[block]});
      }
    }
    for(const block of message.content??[])if(block.type==='file'){
      const text=ctx.llm.fileRequestText?.(block.attachment);
      if(typeof text==='string')total+=meter.estimateMessage(modelBlock(text))-meter.estimateMessage({...message,content:[block]});
    }
  }
  return Math.max(0,total);
}

// The public host waterfall exposes the actual prompt contribution
// presentation, not its private SystemPrompt.systemUpdates closure. Existing
// sections are folded from the host's system nodes. Charge the conservative
// appended delta (including replacement notices); compaction may rebuild the
// system head later, so this remains explicitly a prospective estimate.
export async function systemDelta(meter,session,planned) {
  if(!planned?.sections)return 0;
  const seqs=(session.surface.systemNodes??[]).map(x=>x.seq);
  const events=await readSurfaceEvents(session,seqs), states=new Map();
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

export async function nextPressure(ctx,agent,header,admission,planned) {
  const projectedHeader=planned?.tools?routeTools(header,planned.tools):header;
  const measure=ctx.tokenMeter.measure(agent.session,projectedHeader);
  const admissionTokens=measureMessages(ctx,projectedHeader?.config,admission??[]);
  const systemDeltaTokens=await systemDelta(ctx.tokenMeter,agent.session,planned);
  return {header:projectedHeader,measure,admissionTokens,systemDeltaTokens,
    projectedTokens:measure.totalTokens+admissionTokens+systemDeltaTokens,
    projectionSource:planned?'next-step-captured':'last-envelope-plus-admission'};
}

