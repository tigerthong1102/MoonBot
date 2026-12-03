import {randomUUID} from "node:crypto";
import {afterEach,beforeEach,expect,it} from "vitest";
import {draftKeys,unsealDraft} from "../../electron/mobile-desktop-envelope.mjs";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";

let f,cookie,thread,source,prompt,desk,listener,keys,offers,status,lastOffer,selectCalls;
const draft = (selection,session=cookie) => f.call("/desktop-draft",session,{account:"alice",thread,source,selection,language:"vi"});
const send = () => f.call("/send",cookie,{account:"alice",thread,id:source,prompt,save:true});
beforeEach(async()=>{
  f=await startMobileFixture();
  f.settings.mobileAccountChat=f.settings.mobileDesktopHandoff=true;
  cookie=await f.login("alice");
  thread=randomUUID();source=randomUUID();desk=randomUUID();listener=randomUUID();keys=await draftKeys();
  prompt="Mở Excel";offers=0;selectCalls=0;status="waiting";
  f.behavior.desktopDraft=async(path,body)=>{
    if(path.endsWith("/status")) return {state:status};
    if(path.endsWith("/targets") && body.selectOnly) {selectCalls++;return {state:"choose",devices:[{id:desk,name:"Fixture desktop",listener}]};}
    if(path.endsWith("/targets")) return {state:"ready",id:desk,listener,publicKey:keys.publicKey};
    offers++; lastOffer=body;
    return {state:"waiting"};
  };
});
afterEach(async()=>f.close());

it("requires a session-bound choice of an armed receiver, encrypts once, and reads back only its draft receipt",async()=>{
  expect(await (await send()).text()).toContain("computerNeeded");
  expect(selectCalls).toBe(0);expect(offers).toBe(0);
  expect((await draft(undefined,await f.login("bob"))).status).toBe(409);
  const choose=await (await draft()).json(), selection=choose.desktop.devices[0].selection;
  expect(choose.desktop.devices[0].label).toContain(listener.slice(0,8));
  expect((await draft(selection,await f.login("alice"))).status).toBe(409);
  expect((await draft("forged")).status).toBe(409);
  listener=randomUUID();
  expect((await (await draft(selection)).json()).error.code).toBe("desktopSelectionExpired");
  expect(offers).toBe(0);
  const fresh=(await (await draft()).json()).desktop.devices[0].selection;
  await Promise.all([draft(fresh),draft(fresh)]);
  expect(offers).toBe(1);
  expect(JSON.stringify(lastOffer)).not.toContain(prompt);
  expect(await unsealDraft(lastOffer.envelope,keys.privateKey,lastOffer.id,listener)).toBe(prompt);
  status="received";
  expect((await (await draft(fresh)).json()).desktop).toEqual({state:"received"});
  const history=await (await f.call("/history",cookie,{account:"alice",thread})).json();
  expect(history.turns[0]).toMatchObject({state:"computer_needed",draftReceived:1});
  expect(history.turns[0].answer).toContain("Bản nháp đã mở");
  expect(offers).toBe(1);expect(f.generations).toEqual([]);
});

it("never reoffers an expired attempt or dispatches after the operator pauses the capability",async()=>{
  await (await send()).text();
  const selection=(await (await draft()).json()).desktop.devices[0].selection;
  f.config.disabledMobileSkills=["desktop"]; f.save();
  expect((await (await f.call("/threads",cookie)).json()).transferFromHistory).toBe(false);
  expect((await draft(selection)).status).toBe(409);
  expect(offers).toBe(0);
  f.config.disabledMobileSkills=[]; f.save();
  await draft(selection);status="expired";
  expect((await (await draft()).json()).desktop.state).toBe("expired");
  expect((await (await draft(selection)).json()).desktop.state).toBe("expired");
  expect(offers).toBe(1);
});

it("uses native opt-in and a per-turn confirmation without calling the broker on a declined transfer",async()=>{
  const email="alice@example.test";
  async function login(allow) {
    await f.call("/code",null,{email});
    return (await (await f.call("/login",null,{client:"companion",email,otp:"12345678",desktopDrafts:allow})).json()).token;
  }
  const granted=await login("allow"),denied=await login("deny");
  const req=(token,path,body)=>fetch(f.url+path,{method:body?"POST":"GET",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:body?JSON.stringify(body):undefined});
  const {bots:[bot]}=await (await req(granted,"/api/bots")).json();
  const input={threadId:bot.threadId,sendId:source,text:prompt};
  const messages="/api/threads/"+bot.threadId+"/messages",reply="/api/threads/"+bot.threadId+"/respond";
  const getCard=async token=>(await (await req(token,messages)).json()).messages.at(-1).card;
  expect((await req(denied,"/api/bots/"+bot.id+"/messages",input)).status).toBe(200);
  expect(await getCard(denied)).toBeUndefined();
  input.sendId=randomUUID();
  await req(granted,"/api/bots/"+bot.id+"/messages",input);
  let card=await getCard(granted);
  const second=await req(granted,"/api/bots/"+bot.id+"/messages",{...input,sendId:randomUUID(),text:"Mở Excel lần nữa"});
  expect(second.status).toBe(200);
  const pending=(await (await req(granted,messages)).json()).messages;
  expect(pending.some(msg=>msg.text==="Mở Excel lần nữa")).toBe(true);
  expect(pending.at(-1).card.requestId).toBe(card.requestId);
  const respond=(token,option)=>req(token,reply,{requestId:card.requestId,message:card.options[option],behavior:"answer"});
  expect((await respond(denied,0)).status).toBe(409);
  expect((await respond(granted,1)).status).toBe(200);
  expect(selectCalls).toBe(0);expect(offers).toBe(0);
  input.sendId=randomUUID();
  await req(granted,"/api/bots/"+bot.id+"/messages",input);
  card=await getCard(granted);
  await respond(granted,0);
  expect(selectCalls).toBe(1);expect(offers).toBe(0);
  card=await getCard(granted);
  expect(card.options[0]).toContain("Fixture desktop");
  status="received";
  expect((await respond(granted,0)).status).toBe(200);
  expect(offers).toBe(1);
  expect((await (await req(granted,messages)).json()).messages.at(-1).text).toContain("Draft opened");
});
