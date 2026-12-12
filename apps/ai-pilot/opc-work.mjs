import {randomUUID} from "node:crypto";
import {availableParallelism,freemem,loadavg} from "node:os";
import {Fault} from "./ledger.mjs";

export function eligibleWork({profile,tasks}) {
  const kinds = ["brief"];
  if (profile.customer && profile.question && profile.consent) kinds.push("sales");
  if (profile.cash) kinds.push("cash");
  kinds.push("marketing","week");
  return kinds.filter(kind=>!tasks.some(task=>task.kind===kind));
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

export function capacity(cores=availableParallelism(),memory=freemem(),load=loadavg()[0]) {
  if (memory<256*1024*1024) return 0;
  if (memory<768*1024*1024 || load>=cores) return 1;
  return Math.min(5,Math.max(1,cores-1));
}

export function workAdmission(readLimit=capacity) {
  const active = new Map();
  let total=0;
  return async (owner,verify)=>{
    const limit = readLimit();
    const count = active.get(owner) ?? 0;
    if (count>=limit || total>=Math.min(16,limit*4)) throw new Fault(429,"opc_busy");
    active.set(owner,count+1);
    total++;
    try { return await verify(); }
    finally {
      total--;
      const next = active.get(owner)-1;
      if (next) active.set(owner,next);
      else active.delete(owner);
    }
  };
}
