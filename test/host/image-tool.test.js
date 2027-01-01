import test from 'node:test';
import assert from 'node:assert/strict';
import {createImageTool,imageOutput} from '../../src/host/image-tool.js';

const ref={attachmentId:'sha256:'+'c'.repeat(64),mediaType:'image/png',bytes:3,width:1,height:1,name:'diagram.png'};
const source={id:87,index:2,ref,witness:{evidence:'verified'}};
function setup(){
  const calls=[],signal=new AbortController(),route={provider:'fixture',model:'vision'};
  const session={id:'a',header:{createdAt:123},requestHeader:()=>({config:route})};
  const agent={id:'a',session,model:{current:()=>route}};
  let owner=agent, info={inputModalities:['text','image']};
  const attachments={imageLimits:{maxImageBytes:50,maxMessageImageBytes:100,maxImageDimension:100,maxImagePixels:10000,mediaTypes:['image/png']},async readImage(r,s){
    calls.push(['attachment',r,s]);return {ref:r,data:new Uint8Array([1,2,3])};
  }};
  const services={agents:{get:id=>id==='a'?owner:undefined},attachments,llm:{async resolveModelInfo(p,m,s){calls.push(['route',p,m,s]);return info}}};
  const ctx={get:key=>services[key]};
  const runtime={async images(s,args,opts){
    calls.push(['images',s,args,opts]);
    return args.action==='list'?{items:[{id:87,index:2,role:'user',window:1,name:ref.name,mediaType:ref.mediaType,width:1,height:1,bytes:3}],total:1}:source;
  },async validateImageWitness(s,w,opts){calls.push(['validate',s,w,opts]);return true}};
  const prepare=async(a,s)=>{calls.push(['flush',a,s]);return {maxSeq:123,signal:s}};
  const tool=createImageTool(ctx,runtime,prepare),exec={agent,signal:signal.signal};
  return {calls,signal,route,agent,session,exec,tool,attachments,services,runtime,prepare,setInfo:v=>info=v,setOwner:v=>owner=v};
}
const read={action:'read',id:87,index:2};
test('read emits a real DSH image block using the verified normalized reference, not an offload flag or bytes',async()=>{
  const h=setup(),value=await h.tool.execute(read,h.exec),content=imageOutput.render(read,value);
  assert.deepEqual(value,{action:'read',id:87,index:2,image:{type:'image',attachment:ref}});
  assert.deepEqual(content[1],value.image);assert.match(content[0].text,/#87 · image 2/);
  assert.deepEqual(h.calls.map(x=>x[0]),['route','flush','images','attachment','route','validate']);
  assert.deepEqual(h.calls[2].slice(1),[h.session,{action:'get',id:87,index:2},{maxSeq:123,signal:h.exec.signal}]);
  assert.deepEqual(h.calls[3].slice(1),[ref,h.exec.signal]);assert.notEqual(h.calls[3][1],ref);
  assert.equal(h.calls[5][1],h.session);assert.equal(h.calls[5][2],source.witness);
  assert.equal(h.tool.isConcurrencySafe(read),false);
});
test('metadata pagination needs only the live durable session, not image modality or attachment-store access',async()=>{
  const h=setup(),args={action:'list',beforeId:90,beforeIndex:3,limit:1,role:'user'};
  delete h.services.attachments;delete h.services.llm;
  const value=await h.tool.execute(args,h.exec);
  assert.deepEqual(h.calls.map(x=>x[0]),['flush','images']);
  assert.deepEqual(h.calls[1][2],args);assert.equal(value.total,1);assert.ok(!JSON.stringify(value).includes('attachmentId'));
  assert.equal(imageOutput.render(args,value).length,1);assert.equal(h.tool.isConcurrencySafe(args),true);
});
test('malformed IDs, image index, pagination, and unrelated action fields cannot trigger Host reads',async()=>{
  const h=setup();
  for(const args of [{action:'read',id:1,index:1,attachmentId:ref.attachmentId},{action:'read',id:1,index:1,file_path:'anything'},
    {action:'read',id:-1,index:1},{action:'read',id:1,index:0},{action:'read',id:1,index:1,role:'user'},
    {action:'read',id:1.1,index:1},{action:'list',beforeId:9},{action:'list',beforeId:8,beforeIndex:0},
    {action:'list',id:2},{action:'list',limit:0},{action:'list',role:'system'},{action:'other'}]){
    await assert.rejects(h.tool.execute(args,h.exec));
  }
  assert.equal(h.calls.length,0);
});
test('unknown or text-only capability, missing store, closed session deny before any binary read',async()=>{
  for(const info of [{inputModalities:['text']},{inputModalities:'image'},{},null]){
    const h=setup();h.setInfo(info);
    await assert.rejects(h.tool.execute(read,h.exec),/does not declare image input/);
    assert.ok(h.calls.every(x=>x[0]==='route'));
  }
  const no=setup();delete no.services.attachments;
  await assert.rejects(no.tool.execute(read,no.exec),/attachment store/);assert.equal(no.calls.length,0);
  const closed=setup();closed.setOwner(undefined);
  await assert.rejects(closed.tool.execute(read,closed.exec),/owning session/);assert.equal(closed.calls.length,0);
});
test('cannot use a missing/unverified provenance or a missing/corrupt normalized image as success',async()=>{
  const wrong=setup();wrong.runtime.images=async()=>({...source,index:1});
  await assert.rejects(wrong.tool.execute(read,wrong.exec),/could not be verified/);
  for(const f of [async()=>{throw Object.assign(Error('hidden store path'),{code:'ATTACHMENT_NOT_FOUND'})},
    async()=>{throw Object.assign(Error('hidden store path'),{code:'ATTACHMENT_CORRUPT'})},
    async()=>({data:new Uint8Array(4),ref}),async()=>({data:new Uint8Array(3),ref:{...ref,width:2}})]){
    const h=setup();h.attachments.readImage=f;
    await assert.rejects(h.tool.execute(read,h.exec),e=>/cannot verify original image/.test(e.message)&&!/hidden store path/.test(e.message));
  }
  const cap=setup();cap.attachments.imageLimits.maxImageBytes=2;
  await assert.rejects(cap.tool.execute(read,cap.exec),/byte limit/);assert.ok(!cap.calls.some(x=>x[0]==='attachment'));
});
test('cancellation, current route changes, capability revocation, closing/replacing the owner and witness rejection during I/O prevent a returned image',async()=>{
  const mutations=[h=>h.signal.abort(),h=>h.route.model='new-route',h=>h.agent.model.current=()=>({provider:'fixture',model:'different'}),
    h=>h.setInfo({inputModalities:['text']}),h=>h.setOwner({...h.agent}),h=>h.session.header.createdAt++,h=>h.services.attachments={},h=>{h.attachments.imageLimits.maxImageBytes=2},
    h=>h.runtime.validateImageWitness=async()=>{throw Error('stale image source') } ];
  for(const mutate of mutations){
    const h=setup(),original=h.attachments.readImage;
    h.attachments.readImage=async(...args)=>{const value=await original(...args);mutate(h);return value};
    await assert.rejects(h.tool.execute(read,h.exec));
  }
});

test('current host image limits are required, and no more than four original byte reads run together',async()=>{
  const no=setup();delete no.attachments.imageLimits;
  await assert.rejects(no.tool.execute(read,no.exec),/limits are unavailable/);
  assert.ok(!no.calls.some(x=>x[0]==='attachment'));
  const denied=setup();denied.attachments.imageLimits.mediaTypes=[];
  await assert.rejects(denied.tool.execute(read,denied.exec),/media type/);
  const pool=Array.from({length:4},()=>setup()),resumes=[],calls=[];
  for(const h of pool){
    const original=h.attachments.readImage;
    h.attachments.readImage=(...args)=>new Promise(resolve=>{resumes.push(()=>resolve(original(...args)))});
    calls.push(h.tool.execute(read,h.exec));
  }
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(resumes.length,4);
  const overflow=setup();
  try{
    await assert.rejects(overflow.tool.execute(read,overflow.exec),/readers are busy/);
    pool[0].signal.abort();
    await assert.rejects(overflow.tool.execute(read,overflow.exec),/readers are busy/);
  }finally{
    for(const complete of resumes)complete();
    const outcomes=await Promise.allSettled(calls);
    assert.deepEqual(outcomes.map(x=>x.status),['rejected','fulfilled','fulfilled','fulfilled']);
  }
  await overflow.tool.execute(read,overflow.exec);
});

test('Cordis creates fresh service facades on every lookup; compare original service and exact live registered Agent, not wrapper identity',async()=>{
  const h=setup(),symbol=Symbol.for('cordis.original');
  const facades={get:key=>{
    const service=h.services[key];
    return service&&new Proxy(service,{get:(target,k,receiver)=>k===symbol?service:Reflect.get(target,k,receiver)});
  }};
  const tool=createImageTool(facades,h.runtime,h.prepare);
  assert.equal((await tool.execute({action:'list'},h.exec)).total,1);
  assert.deepEqual((await tool.execute(read,h.exec)).image.attachment,ref);
  const previous=h.attachments.readImage;
  h.attachments.readImage=async(...args)=>{
    const result=await previous(...args);
    h.services.agents={...h.services.agents}; // same response, new provider
    return result;
  };
  await assert.rejects(tool.execute(read,h.exec),/owning session/);
});
