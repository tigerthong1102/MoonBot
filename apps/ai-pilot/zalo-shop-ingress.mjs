import { Fault } from "./fault.mjs";

// Coalesce bursts for one verified shop into short, synchronous SQLite commits.
// Never acknowledge buffered data or start an outbound send before commit.
export function shopIngress(commit) {
  const pending=new Map();
  const width=32;
  let stopped=false;
  function settle(owner,batch) {
    try {
      const changes=commit(owner,batch);
      for(let i=0;i<batch.length;i++)batch[i].resolve(changes[i]);
    } catch(error) {
      // The entire transaction rolled back. Isolate a conflicting event
      // without discarding valid neighbours or replaying any external call.
      if(error instanceof Fault && batch.length>1) {
        const middle=Math.floor(batch.length/2);
        settle(owner,batch.slice(0,middle));
        settle(owner,batch.slice(middle));
      } else for(const job of batch)job.reject(error);
    }
  }
  function flush(owner,queue) {
    if(stopped)return;
    settle(owner,queue.splice(0,width));
    if(queue.length)setImmediate(flush,owner,queue);
    else pending.delete(owner);
  }
  function submit(owner,event) {
    const queue=pending.get(owner) ?? [];
    if(stopped || queue.length>=2048)throw new Fault(503,"shop_busy");
    if(!queue.length) {
      pending.set(owner,queue);
      setTimeout(flush,4,owner,queue);
    }
    return new Promise((resolve,reject)=>queue.push({...event,resolve,reject}));
  }
  function shutdown() {
    stopped=true;
    for(const queue of pending.values())for(const job of queue)job.reject(new Fault(503,"shop_unavailable"));
    pending.clear();
  }
  return {submit,shutdown};
}
