// Cordis returns fresh facades for the same service. Call through the bound
// facade; compare its documented original only when fencing ownership.
const original=Symbol.for('cordis.original');
export const serviceIdentity=x=>x?.[original]??x;
export function ownerFence(ctx,agent,signal,tool){
  const session=agent?.session,id=session?.id,birth=session?.header?.createdAt,owners=serviceIdentity(ctx.get('agents'));
  if(!session||typeof id!=='string'||!Number.isSafeInteger(birth))throw Error(tool+' requires a live owning session.');
  const fence=()=>{
    signal?.throwIfAborted();
    const current=ctx.get('agents');
    if(!current||serviceIdentity(current)!==owners||agent.id!==id||current.get(id)!==agent||agent.session!==session||session.id!==id||session.header?.createdAt!==birth)
      throw Error(tool+' owning session changed or closed; retry in the original active session.');
  };
  fence();return fence;
}
// Some adapters and attachment stores ignore cancellation. Stop the tool's
// wait without treating the underlying operation as finished.
export function interruptible(start,signal){
  signal?.throwIfAborted();
  if(!signal)return start();
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason),cleanup=()=>signal.removeEventListener('abort',abort);
    signal.addEventListener('abort',abort,{once:true});
    try{Promise.resolve(start()).then(value=>{cleanup();resolve(value)},e=>{cleanup();reject(e)})}
    catch(e){cleanup();reject(e)}
  });
}
