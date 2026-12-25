import { expect,it } from "vitest";
import { createExecutionContext,waitOnExecutionContext } from "cloudflare:test";
import { bindInboxHostAction } from "../../../shared/inbox-host-action";
import worker from "../src/personal-inbox-worker";
import { login,call,uuid,origin,testEnv } from "./fixtures/inbox-account";

async function group(){
  const a=await login("owner@example.test"),b=await login("member@example.test"),c=await login("third@example.test");
  const id=uuid(), room="rooms/"+id;
  expect((await call("rooms",a.cookie,{id,kind:"group",title:"Discussion"})).ok).toBe(true);
  for(const p of [b,c]){
    await call(room+"/invite",a.cookie,{email:p.email});
    expect((await call(room+"/accept",p.cookie,{})).ok).toBe(true);
  }
  const detail=async(who=a)=>(await call(room,who.cookie)).json<{group:{owner:string;hostPerson:string|null;hostBot:string|null;votePerson:string|null}}>();
  const mod=async(who:typeof a,action:string,person?:string,extra={})=>(await call(room+"/moderate",who.cookie,{action,person,...extra})).ok;
  const leave=async(who:typeof a)=>(await call(room+"/leave",who.cookie,{})).ok;
  const bots=(who:typeof a,action:string,bot:string,extra={})=>call(room+"/bots",who.cookie,{action,bot,...extra});
  return {id,room,a,b,c,mod,detail,leave,bots};
}

it("passes the host role down without lending out room ownership",async()=>{
  const {a,b,c,mod,detail,leave}=await group();
  expect((await detail()).group.hostPerson).toBe(a.id);
  expect(await mod(b,"moderator",c.id,{enabled:true})).toBe(false);
  expect(await mod(a,"promote",b.id)).toBe(true);
  expect(await mod(b,"assignHost",c.id)).toBe(false);
  expect(await mod(b,"moderator",c.id,{enabled:true})).toBe(true);
  expect(await mod(a,"leaveHost")).toBe(true);
  expect((await detail()).group.hostPerson).toBe(b.id);
  expect(await leave(b)).toBe(true);
  expect((await detail()).group).toMatchObject({owner:a.id,hostPerson:c.id});
  expect(await mod(c,"ban",a.id)).toBe(false);
  expect(await mod(c,"promote",c.id)).toBe(false);
  expect(await mod(c,"leaveHost")).toBe(true);
  expect((await detail()).group.hostPerson).toBeNull();
  expect(await mod(a,"voteHost",c.id)).toBe(true);
  expect(await mod(a,"voteHost",c.id)).toBe(true);
  expect((await detail(c)).group).toMatchObject({hostPerson:null,votePerson:null});
  expect(await mod(c,"voteHost",c.id)).toBe(true);
  expect((await detail()).group).toMatchObject({owner:a.id,hostPerson:c.id,votePerson:null});
  expect(await mod(c,"voteHost",a.id)).toBe(false);
  expect(await mod(a,"mute",c.id)).toBe(true);
  expect((await detail()).group.hostPerson).toBeNull();
  expect(await mod(c,"voteHost",a.id)).toBe(false);
  expect(await mod(a,"assignHost",c.id)).toBe(false);
});

it("limits a delegated bot to its owner's approved choice and one vote per account",async()=>{
  const {a,b,c,mod,detail,bots,id}=await group();
  const bot=uuid();
  expect((await bots(a,"invite",bot,{owner:a.id,name:"Ken"})).ok).toBe(true);
  const act=(who:typeof a,action:"assignHost"|"voteHost",person:string,approved=true)=>bindInboxHostAction(
    {room:id,owner:who.id,agent:{kind:"bot",id:bot},selection:{action,person}},
    async()=>approved,async(path,init)=>{
      const ctx=createExecutionContext();
      const req=new Request(origin+path,{...init,headers:{...init.headers,cookie:who.cookie,origin}});
      const res=await worker.fetch(req,testEnv,ctx);await waitOnExecutionContext(ctx);return res;
    });
  await expect(act(a,"assignHost",c.id,false)()).rejects.toThrow("approval_required");
  await expect(act(b,"assignHost",c.id)()).rejects.toThrow("unavailable");
  const once=act(a,"assignHost",b.id);
  expect(await once()).toEqual({ok:true});
  await expect(once()).rejects.toThrow("approval_used");
  expect((await detail()).group.hostPerson).toBe(b.id);
  expect(await mod(a,"assignHost",a.id,{bot})).toBe(true);
  expect((await detail()).group.hostBot).toBe(bot);
  expect((await bots(a,"mute",bot)).ok).toBe(true);
  expect((await detail()).group.hostBot).toBeNull();
  await expect(act(a,"assignHost",b.id)()).rejects.toThrow("unavailable");
  expect((await bots(a,"unmute",bot)).ok).toBe(true);
  expect(await mod(a,"leaveHost")).toBe(true);
  expect(await act(a,"voteHost",c.id)()).toEqual({ok:true});
  expect(await mod(a,"voteHost",c.id)).toBe(true);
  expect((await detail()).group.hostPerson).toBeNull();
  expect(await mod(b,"voteHost",c.id)).toBe(true);
  expect((await detail()).group.hostPerson).toBe(c.id);
  expect((await bots(a,"remove",bot)).ok).toBe(true);
  await expect(act(a,"assignHost",b.id)()).rejects.toThrow("unavailable");
});

it("keeps the new owner in charge after an explicit transfer and exit",async()=>{
  const {a,b,c,mod,detail}=await group();
  expect(await mod(a,"promote",b.id)).toBe(true);
  expect(await mod(a,"assignHost",c.id)).toBe(true);
  expect(await mod(a,"transferLeave",b.id)).toBe(true);
  expect((await detail(b)).group).toMatchObject({owner:b.id,hostPerson:b.id});
  expect(await mod(a,"assignHost",c.id)).toBe(false);
});

it("gives only the chosen bot a facilitation turn",async()=>{
  const {a,room,mod,bots}=await group();
  const first=uuid(),second=uuid();
  for (const [bot,name] of [[first,"Ken"],[second,"Brook"]]) {
    expect((await bots(a,"invite",bot,{owner:a.id,name})).ok).toBe(true);
  }
  expect(await mod(a,"assignHost",a.id,{bot:first})).toBe(true);
  const round=uuid();
  expect((await call(room+"/bots",a.cookie,{action:"start",round,first,second,topic:"Compare routes",locale:"en"})).ok).toBe(true);
  const {job}=await (await bots(a,"claim",first)).json<{job:{claim:string;host?:boolean}}>();
  expect(job.host).toBe(true);
  expect((await bots(a,"reply",first,{claim:job.claim,round,text:"Which route has fewer transfers?"})).ok).toBe(true);
  const next=await (await bots(a,"claim",second)).json<{job:{id:string;host?:boolean}}>();
  expect(next.job.id).toBe(round);
  expect(next.job.host).toBeUndefined();
});

it("keeps a moderator hosting through promotion but releases the role on demotion",async()=>{
  const {a,b,mod,detail}=await group();
  expect(await mod(a,"moderator",b.id,{enabled:true})).toBe(true);
  expect(await mod(a,"assignHost",b.id)).toBe(true);
  expect(await mod(a,"promote",b.id)).toBe(true);
  expect((await detail()).group.hostPerson).toBe(b.id);
  expect(await mod(a,"demote",b.id)).toBe(true);
  expect((await detail()).group.hostPerson).toBe(a.id);
});

it("lets a returning host accept a promotion and step down again",async()=>{
  const {a,b,mod,detail}=await group();
  expect(await mod(a,"assignHost",b.id)).toBe(true);
  expect(await mod(b,"leaveHost")).toBe(true);
  expect((await detail()).group.hostPerson).toBe(a.id);
  expect(await mod(a,"assignHost",b.id)).toBe(true);
  expect(await mod(a,"moderator",b.id,{enabled:true})).toBe(true);
  expect((await detail()).group.hostPerson).toBe(b.id);
  expect(await mod(b,"leaveHost")).toBe(true);
  expect((await detail()).group.hostPerson).toBe(a.id);
});
