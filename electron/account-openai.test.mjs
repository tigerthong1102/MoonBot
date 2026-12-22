import {generateKeyPairSync, randomUUID, sign} from "node:crypto";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {startMobileFixture} from "../scripts/testing/mobile-chat-fixture.mjs";
import {digest} from "../apps/ai-pilot/ledger.mjs";
import {accountOpenAI, hostedModel as model} from "../apps/ai-pilot/account-openai.mjs";
import {nativeAccount} from "./native-mobile-account.mjs";

vi.mock("../apps/ai-pilot/mobile-openai-specs.mjs",async importOriginal=>{
  const specs=await importOriginal();
  return {...specs,reviewedOpenAISpec:(...args)=>specs.personalSnapshot(...args,digest("proj_fixture"))};
});

const origin="https://mobile.example.test";
const key="sk-proj-"+randomUUID();
const config=thread=>JSON.stringify({accountHash:digest("startupbot-owner-v1:alice"),thread,key,
  project:"proj_fixture",keyHash:digest(key)});
const device=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const point=device.publicKey.export({format:"jwk"});
const pin=Buffer.concat([Buffer.from([4]), Buffer.from(point.x,"base64url"), Buffer.from(point.y,"base64url")]).toString("base64");
function proof(confirmation,privateKey=device.privateKey,offset=0) {
  const time=String(Math.floor(Date.now()/1000)+offset);
  const data=Buffer.from("startupbot-personal-v1:"+time+":"+confirmation);
  return {time,signature:sign("sha256",data,privateKey).toString("base64")};
}
const apps=[];
let f;
beforeEach(async()=>{
  vi.useFakeTimers({toFake:["Date"],now:Date.UTC(2026,11,22)});
  f=await startMobileFixture();
});
afterEach(async()=>{
  apps.splice(0).forEach(app=>app.dispose());
  await f.close();
  vi.useRealTimers();
});

async function login(approve,owner="alice",faults={}) {
  const wire=[];
  let session;
  const request=async(url,init)=>{
    const path=new URL(url).pathname;
    if (path.startsWith("/api/")) session=init.headers.authorization;
    if (faults.drop && path==="/api/events") return new Response(null,{status:503});
    if (faults.quoteOffline && path.endsWith("/personal-quote")) throw Error("Offline");
    const reply=await fetch(f.url+url.slice(origin.length),init);
    if (url.includes("around=") && faults.wrongScope) {
      return Response.json({...await reply.json(),threadInstance:randomUUID()});
    }
    if (url.includes("around=") && faults.conflict) return new Response(null,{status:409});
    if(path.includes("personal-")) {
      const response=await reply.clone().text();
      expect(response).not.toContain("proj_fixture");
      expect(response).not.toContain(key);
      expect(init.body).not.toContain(key);
      wire.push({path,body:JSON.parse(init.body),reply:JSON.parse(response)});
      if(faults.drop && path.endsWith("personal-messages")) throw Error("Lost response");
    }
    return reply;
  };
  const app=nativeAccount(origin,()=>{},request,undefined,f.settings.accountOrigin,undefined,
    approve && (async (confirmation,text)=>await approve(text) && proof(confirmation)));
  apps.push(app);
  await app.run("code",{email:owner+"@example.test"});
  expect(await app.run("login",{otp:"12345678",save:true})).toEqual({ok:true});
  const view=await app.run("read");
  const send=(text,consent=true)=>app.run("send",{viewId:view.viewId,threadId:view.id,consent,text,model});
  async function post({path,body},changes={}) {
    return fetch(f.url+path,{method:"POST",headers:{authorization:session,"content-type":"application/json"},
      body:JSON.stringify({...body,...changes})});
  }
  return {view,send,app,wire,post};
}

it("confines the binding and rejects client keys, foreign chats and malformed secrets",()=>{
  const id=randomUUID();
  const configString=config(id);
  const profile=accountOpenAI(configString);
  expect(()=>accountOpenAI(configString.slice(0,-3))).toThrow(/^Invalid personal provider binding$/);
  expect(()=>profile.resolve("alice",id,{storedKey:true},false)).toThrow();
  expect(()=>accountOpenAI(configString,["invalid"])).toThrow();
  expect(profile.selection("bob",id)).toBeUndefined();
  expect(profile.selection("alice",randomUUID())).toBeUndefined();
  for(const [user,thread,body] of [["bob",id,{storedKey:true}],["alice",randomUUID(),{storedKey:true}],
    ["alice",id,{storedKey:true,key:"other"}],["alice",id,{}]])
    expect(()=>profile.resolve(user,thread,body,true)).toThrow();
});

it("keeps personal drafts editable when a quote or local approval fails before dispatch",async()=>{
  const {view,app}=await login();
  f.settings.personalOpenAI=config(view.id);
  f.settings.personalApprovalKeys=[pin];
  app.dispose();
  await f.reopen();
  const approve=vi.fn().mockRejectedValueOnce(Error("private storage detail")).mockResolvedValue(false);
  const faults={quoteOffline:true};
  const client=await login(approve,"alice",faults);
  expect(await client.send("Offline")).toEqual({error:"unavailable"});
  expect(approve).not.toHaveBeenCalled();
  faults.quoteOffline=false;
  expect(await client.send("Locked")).toEqual({error:"phoneOnly"});
  expect(await client.send("Edited")).toEqual({cancelled:true});
  expect(client.wire.map(row=>row.body.prompt)).toEqual(["Locked","Edited"]);
  expect(client.wire.every(row=>row.path.endsWith("personal-quote"))).toBe(true);
  expect(client.wire[0].body.id).not.toBe(client.wire[1].body.id);
});

it("round trips two consented turns between sessions, with no wallet, key export or managed retry",async()=>{
  const {view}=await login();
  expect(view.id).toBeTruthy();
  f.settings.personalOpenAI=config(view.id);
  f.settings.personalApprovalKeys=[pin];
  apps.splice(0).forEach(app=>app.dispose());
  await f.reopen();
  const no=await login(async()=>false);
  expect(no.view.threads.find(row=>row.id===view.id)?.personal).toBe(true);
  const selection={viewId:no.view.viewId,threadId:no.view.id};
  expect(await no.app.run("task",{...selection,action:"models"})).toEqual({models:[]});
  expect((await no.app.run("task",{...selection,action:"model",model:"managed"})).error).toBeTruthy();
  expect(await no.send("Decline")).toEqual({cancelled:true});
  expect(no.wire).toHaveLength(1);
  expect((await login(async()=>true,"bob")).view.threads.every(row=>!row.personal)).toBe(true);
  const messages=[];
  const chunk=fields=>"data: "+JSON.stringify({object:"chat.completion.chunk",model,id:"fixture-"+messages.length,...fields})+"\n\n";
  f.behavior.openAI=vi.fn(async init=>{
    expect(init.headers.authorization).toBe("Bearer "+key);
    messages.push(JSON.parse(init.body).messages);
    return new Response(chunk({choices:[{index:0,delta:{content:"answer"},finish_reason:"stop"}]})+
      chunk({choices:[],usage:{prompt_tokens:2,completion_tokens:3,total_tokens:5}})+"data: [DONE]\n\n",
      {headers:{"content-type":"text/event-stream"}});
  });
  const faults={drop:true};
  const approve=vi.fn(async()=>true);
  const a=await login(approve,"alice",faults);
  const b=await login(async()=>true);
  const declined=no.wire[0];
  const forged={...declined,path:declined.path.replace("quote","messages")};
  const {confirmation}=declined.reply;
  const other=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  for (const approval of [undefined, true, {signature:"invalid"}, proof(confirmation,other.privateKey),
    proof(confirmation,device.privateKey,-91),proof(confirmation,device.privateKey,60),proof("different")]) {
    expect((await no.post(forged,{confirmation,approval})).status).toBe(403);
  }
  expect((await a.post(forged,{confirmation,approval:proof(confirmation)})).status).toBe(409);
  expect(f.ledger.db.prepare("SELECT COUNT(*) AS n FROM mobile_byok_usage").get().n).toBe(0);
  expect((await a.post(forged,{confirmation:declined.reply.confirmation})).status).toBe(409);
  expect((await no.post(declined,{model:"different"})).ok).toBe(false);
  expect((await no.post(declined,{key:"custom"})).ok).toBe(false);
  expect((await no.post(declined,{threadInstance:randomUUID()})).ok).toBe(false);
  expect(f.behavior.openAI).not.toHaveBeenCalled();
  expect(await a.send("First")).toEqual({error:"uncertain"});
  expect(await a.send("Edited after dispatch")).toEqual({error:"uncertain"});
  faults.wrongScope=true;
  expect(await a.send("First")).toEqual({error:"uncertain"});
  faults.wrongScope=false;
  faults.conflict=true;
  expect(await a.send("First")).toEqual({error:"uncertain"});
  faults.conflict=false;
  expect(await a.send("First")).toEqual({ok:true});
  expect(a.wire).toHaveLength(2);
  expect(approve).toHaveBeenCalledTimes(1);
  expect(f.behavior.openAI).toHaveBeenCalledTimes(1);
  expect((await a.post(a.wire[1])).status).toBe(409);
  vi.setSystemTime(Date.UTC(2026,11,22,0,0,1));
  expect(await b.send("Second")).toEqual({ok:true});
  expect(messages).toEqual([[{role:"user",content:"First"}],[{role:"user",content:"First"},
    {role:"assistant",content:"answer"},{role:"user",content:"Second"}]]);
  expect((await a.app.run("read")).messages.map(m=>m.text)).toEqual(["First","answer","Second","answer"]);
  expect(f.ledger.db.prepare("SELECT COUNT(*) AS n FROM mobile_byok_usage WHERE cost IS NULL").get().n).toBe(2);
  vi.setSystemTime(Date.UTC(2027,0,12));
  expect((await a.send("Expired")).error).toBeTruthy();
  expect(f.behavior.openAI).toHaveBeenCalledTimes(2);
});
