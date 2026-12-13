import {readyFor,workKinds} from "./opc-roles.js";
import {randomUUID} from "node:crypto";
import {availableParallelism,freemem,loadavg} from "node:os";
import {Fault} from "./ledger.mjs";

export function eligibleWork({profile,tasks}) {
  return workKinds.filter(kind=>readyFor(kind,profile) && !tasks.some(task=>task.kind===kind));
}

export function requireFresh(state,now) {
  if (state.paused || state.profile.revoked) throw new Fault(409,"opc_paused");
  const age = now-state.profile.updatedAt;
  if (!Number.isFinite(age) || age<0 || age>=86400000) throw new Fault(409,"opc_stale");
}

export function planWork(state,body,now) {
  requireFresh(state,now);
  const eligible = eligibleWork(state);
  const {kinds,limitMicros} = body;
  if (!Array.isArray(kinds) || !kinds.length || kinds.length>eligible.length ||
      new Set(kinds).size!==kinds.length || !kinds.every(kind=>eligible.includes(kind)) ||
      limitMicros!==0 || body.confirm!==body.id) throw new Fault(400,"opc_invalid");
  if (state.plan && remaining(state).length) throw new Fault(409,"opc_changed");
  return {id:randomUUID(),kinds,limitMicros,createdAt:now,version:1};
}

export function remaining(state) {
  return state.plan.kinds.filter(kind=>!state.tasks.some(task=>task.kind===kind));
}

export function capacity(cores=availableParallelism(),memory=freemem(),load=loadavg()[0],available=memory) {
  if (available<256*1024*1024 || (memory<256*1024*1024 && available<768*1024*1024)) return 0;
  if (available<768*1024*1024) return 1;
  if (memory<768*1024*1024 || load>=cores) return 1;
  return Math.min(5,Math.max(1,cores-1));
}

export function hostCapacity() {
  const free = freemem();
  const available = process.availableMemory?.();
  return capacity(availableParallelism(),free,loadavg()[0],Number.isFinite(available) ? available : free);
}

export function workAdmission(readLimit=hostCapacity) {
  const active = new Map();
  let total=0;
  return async (owner,verify,weight=1)=>{
    const limit = readLimit();
    const count = active.get(owner) ?? 0;
    if (!Number.isSafeInteger(weight) || weight<1 || count+weight>limit || total+weight>Math.min(16,limit*4)) throw new Fault(429,"opc_busy");
    active.set(owner,count+weight);
    total+=weight;
    try { return await verify(); }
    finally {
      total-=weight;
      const next = active.get(owner)-weight;
      if (next) active.set(owner,next);
      else active.delete(owner);
    }
  };
}
