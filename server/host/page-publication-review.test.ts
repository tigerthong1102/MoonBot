import {EventEmitter} from "node:events";
import {randomUUID} from "node:crypto";
import type {ServerResponse} from "node:http";
import {describe,it,expect,vi} from "vitest";
import {createConnectedDeviceTracker} from "../../companion/src/connected-devices.ts";
import {createPublicationReviewOwner} from "../../electron/publication-review-owner.mjs";
import {createLocalPageReviewHost} from "./page-publication-review.ts";
import type {ParentMessageListener,ParentPortLike} from "../parent-port.ts";
import type {RouteContext} from "../routes/pass.ts";
import type {RequestAuth} from "../request-auth.ts";
const owner:RequestAuth={kind:"loopback",scopes:["admin","client"],desktopOwner:true,desktopViewer:true};
const phone:RequestAuth={kind:"loopback",scopes:["admin","client"],companionDevice:"phone"};
const root="/api/local/page-publication-review",page="/api/companion/threads/t/messages/m/page-publication-requests";
function make(publishing=false){
  const tracker=createConnectedDeviceTracker(),close=tracker.open("phone");close.hello();
  const fleet=new Map([["phone","a".repeat(64)]]),win=Object.assign(new EventEmitter(),{webContents:Object.assign(new EventEmitter(),{isLoadingMainFrame:()=>false}),isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false,isFocused:()=>true});
  const show=vi.fn(async()=>({response:1})),tx=vi.fn(),listeners:ParentMessageListener[]=[];
  const main=createPublicationReviewOwner({current:()=>({key:"test",window:win}),streams:async()=>tracker.reviewEpochs(),show,t:k=>k});
  const proc=Object.assign(new EventEmitter(),{postMessage(m:object){tx(m);queueMicrotask(()=>listeners.forEach(l=>l({data:m})));}});
  const port:ParentPortLike={on(_e,cb){listeners.push(cb);},postMessage(m){queueMicrotask(()=>main.receive(proc,m));}};
  const execute=vi.fn<NonNullable<Parameters<typeof createLocalPageReviewHost>[0]["execute"]>>(async(_c,authorize)=>(await authorize())?.stillAuthorized()?"published":"stale");
  const doc="d".repeat(64),route=createLocalPageReviewHost({port,safe:()=>true,fleet:()=>fleet,...(publishing?{execute}:{}),page:(t,m)=>t==="t"&&m==="m"?{source:"html",bot:"bot",doc,rev:3,title:"Fixture",files:[{path:"index.html",data:Buffer.from("<p>Fixture</p>")}]}:undefined});
  const call=async(method:string,path:string,auth:RequestAuth,body?:unknown)=>{
    let code=0,data:unknown;const res=Object.assign(new EventEmitter(),{destroyed:false,setHeader:vi.fn()}) as unknown as ServerResponse;
    await route({method,path:path.split("?")[0]!,url:new URL(path,"http://example.invalid"),auth,req:{headers:{"content-type":"application/json"}},res,readBody:async()=>body,json:(_r:ServerResponse,status:number,v:unknown)=>{code=status;data=v;}} as unknown as RouteContext);
    return {code,data:data as Record<string,unknown>};
  };
  return {call,tracker,close,show,tx,execute,request:{requestId:randomUUID(),expectedDoc:doc,expectedRev:3,visibility:"owner"}};
}
describe("actual scoped route and native/sidecar proof adapter",()=>{
  it("default deny, exact eligibility, coalesced six probes, local approval, no publisher",async()=>{
    const f=make();expect((await f.call("GET",page,phone)).code).toBe(404);expect((await f.call("POST",root+"/devices/phone",owner,{enabled:true})).data.enabled).toBe(true);
    f.tx.mockClear();const probes=await Promise.all(Array.from({length:6},()=>f.call("GET",page,phone)));expect(probes.map(p=>p.code)).toEqual([200,200,200,200,200,200]);expect(f.tx.mock.calls.filter(x=>x[0].type==="startupbot:page-review-proof-result")).toHaveLength(1);
    const q=await f.call("POST",page,phone,f.request);expect(q.code).toBe(202);const review=root+"/requests/"+q.data.id+"/review";
    expect((await f.call("POST",review,phone,{})).code).toBe(404);expect((await f.call("POST",review,owner,{})).data.state).toBe("reviewed");
    expect(f.show).toHaveBeenCalledTimes(2);expect(JSON.stringify(f.tx.mock.calls)).not.toMatch(/<p>|https?:/);
  });
  it("replacement live greeting cannot satisfy old request",async()=>{
    const f=make();await f.call("POST",root+"/devices/phone",owner,{enabled:true});const q=await f.call("POST",page,phone,f.request);f.close();const b=f.tracker.open("phone");b.hello();
    expect((await f.call("POST",root+"/requests/"+q.data.id+"/review",owner,{})).code).toBe(409);expect(f.show).toHaveBeenCalledTimes(1);
  });
});

describe("independent private grant and exact request",()=>{
 const r="/api/local/private-page-publication",p="/api/companion/threads/t/messages/m/private-page-publication-requests";
 async function queue(f:ReturnType<typeof make>){
   expect((await f.call("POST",r+"/devices/phone",owner,{enabled:true})).data.enabled).toBe(true);
   const c=await f.call("GET",p,phone),b={...f.request,expectedManifest:c.data.manifest},q=await f.call("POST",p,phone,b);
   expect(q.code).toBe(202);return {id:q.data.id as string,b};
 }
 it("separate grant, exact preview, explicit native owner publish only, repeat idempotent",async()=>{
   const f=make(true);expect((await f.call("GET",p,phone)).code).toBe(404);const q=await queue(f),decision=r+"/requests/"+q.id+"/publish",preview=r+"/requests/"+q.id+"/preview";
   expect((await f.call("POST",p,phone,q.b)).data.id).toBe(q.id);
   expect((await f.call("POST",p,phone,{...q.b,visibility:"public"})).code).toBe(400);expect((await f.call("POST",p,phone,{...q.b,expectedManifest:"a".repeat(64)})).code).toBe(409);
   expect((await f.call("POST",decision,owner,{})).code).toBe(409);expect((await f.call("GET",preview,phone)).code).toBe(404);
   expect((await f.call("GET",preview,owner)).data.html).toBe("<p>Fixture</p>");expect((await f.call("POST",decision,phone,{})).code).toBe(404);
   expect((await f.call("POST",decision,owner,{})).data.state).toBe("published");expect(f.execute).toHaveBeenCalledTimes(1);
   const receipt=await f.call("GET","/api/companion/private-page-publication-requests/"+q.id,phone);expect(receipt.data.state).toBe("published");expect(JSON.stringify(receipt.data)).not.toMatch(/http|manifest|<p>/);
   expect((await f.call("POST",decision,owner,{})).code).toBe(409);
 });
 it("rechecks reconnect between native choice and private commit",async()=>{
   const f=make(true),q=await queue(f);await f.call("GET",r+"/requests/"+q.id+"/preview",owner);
   f.execute.mockImplementationOnce(async(_c,authorize)=>{f.close();f.tracker.open("phone").hello();return (await authorize())?.stillAuthorized()?"published":"stale";});
   expect((await f.call("POST",r+"/requests/"+q.id+"/publish",owner,{})).data.state).toBe("stale");
 });
 it("rechecks grant after prepare, not just before await",async()=>{
   const f=make(true),q=await queue(f);await f.call("GET",r+"/requests/"+q.id+"/preview",owner);
   f.execute.mockImplementationOnce(async(_c,authorize)=>{const p=await authorize();await f.call("POST",r+"/devices/phone",owner,{enabled:false});return p?.stillAuthorized()?"published":"stale";});
   expect((await f.call("POST",r+"/requests/"+q.id+"/publish",owner,{})).data.state).toBe("stale");
 });
});
