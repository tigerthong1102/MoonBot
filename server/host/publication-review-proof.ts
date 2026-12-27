import {randomUUID} from "node:crypto";
import type {ParentPortLike} from "../parent-port.ts";
import type {createPagePublicationRequests} from "../pages/publication-requests.ts";
type QueueDeps=Parameters<typeof createPagePublicationRequests>[0];
type Facts={scope:string;streams:Map<string,string>};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const prefix="startupbot:page-review-";
export function createPublicationReviewProof(port:ParentPortLike|undefined,safe:()=>boolean,fleet:()=>ReadonlyMap<string,string>,now=Date.now){
  let facts:Facts|undefined,until=0,tail:Promise<unknown>=Promise.resolve(),shared:Promise<boolean>|undefined;
  const callbacks=new Map<string,{type:string;done:(msg:Record<string,unknown>|null)=>void}>();
  port?.on("message",({data})=>{if(!data||typeof data!=="object")return;const m=data as Record<string,unknown>;if(typeof m.id!=="string"||typeof m.type!=="string")return;const p=callbacks.get(m.id);if(p&&m.type===p.type+"-result")p.done(m);});
  const ask=(key:string,payload?:unknown,signal?:AbortSignal):Promise<Record<string,unknown>|null>=>{
    if(!port||!safe()||signal?.aborted||callbacks.size>=10)return Promise.resolve(null);
    return new Promise(resolve=>{
      const id=randomUUID(),type=prefix+key;
      const done=(msg:Record<string,unknown>|null)=>{if(!callbacks.delete(id))return;clearTimeout(timer);signal?.removeEventListener("abort",cancel);
        if(key==="confirm")try{port.postMessage({type,id,cancel:true});}catch{}
        resolve(safe()&&!signal?.aborted?msg:null);};
      const cancel=()=>done(null),timer=setTimeout(cancel,key==="proof"?3000:95000);callbacks.set(id,{type,done});signal?.addEventListener("abort",cancel,{once:true});
      try{port.postMessage({type,id,...(payload===undefined?{}:{payload})});}catch{cancel();}
    });
  };
  const current=()=>safe()&&now()<until?facts:undefined;
  const snapshot=async()=>{
    const a=await ask("proof"),v=a?.facts as {scope?:unknown;streams?:unknown}|null;
    facts=undefined;until=0;
    if(!safe()||!v||typeof v.scope!=="string"||!UUID.test(v.scope)||!Array.isArray(v.streams)||v.streams.length>128)return false;
    const streams=new Map<string,string>();for(const r of v.streams){if(!r||typeof r.device!=="string"||!/^[\w-]{1,128}$/.test(r.device)||streams.has(r.device)||typeof r.epoch!=="string"||!UUID.test(r.epoch))return false;streams.set(r.device,r.epoch);}
    facts={scope:v.scope,streams};until=now()+3000;return true;
  };
  const acquire=(fresh:boolean):Promise<boolean>=>{if(!fresh&&shared)return shared;const job=tail.then(snapshot,snapshot);tail=job.catch(()=>false);
    if(!fresh){shared=job;void job.then(()=>{if(shared===job)shared=undefined;},()=>{if(shared===job)shared=undefined;});}return job;};
  const pair:QueueDeps["pair"]=device=>{const stream=current()?.streams.get(device);if(!stream)return;const enrollment=fleet().get(device);return enrollment?{device,enrollment,stream}:undefined;};
  const confirm:QueueDeps["confirm"]=async(payload,signal)=>{
    const scope=current()?.scope,p=pair(payload.device);if(!scope||!p||signal.aborted)return false;
    const answer=await ask("confirm",{...payload,scope,stream:p.stream},signal);
    if(!await acquire(true))return false;const next=pair(payload.device);
    return answer?.approved===true&&!signal.aborted&&current()?.scope===scope&&next?.enrollment===p.enrollment&&next.stream===p.stream;
  };
  return {refresh:()=>acquire(false),fresh:()=>acquire(true),scope:()=>current()?.scope,pair,confirm};
}
