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
  const req=(token,path,body)=>fetch(f.url+path,{method:body?"POST":"GET",headers:{"x-startupbot-transfer-source":"1",authorization:"Bearer "+token,"content-type":"application/json"},body:body?JSON.stringify(body):undefined});
  const {bots:[bot]}=await (await req(granted,"/api/bots")).json();
  prompt+="\nשלום • Việt 🧾 ".repeat(120);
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
  expect(pending.at(-1).parentId).toBe(pending.at(-2).id);
  expect(card.sourceMessageId).toBe(input.sendId);
  expect(card.subtitle).toBe("");
  expect(card.title).not.toContain(prompt);
  const legacyHeaders={authorization:"Bearer "+granted,"content-type":"application/json"};
  const legacy=await (await fetch(f.url+messages,{headers:legacyHeaders})).json();
  expect(legacy.messages.some(m=>m.card)).toBe(false);
  expect((await fetch(f.url+reply,{method:"POST",headers:legacyHeaders,body:JSON.stringify({
    requestId:card.requestId,message:card.options[0],behavior:"answer"
  })})).status).toBe(409);
  expect(card.title).toContain("Selected draft");
  expect(card.transferSource).toBe(prompt);
  const page=async query=>(await (await req(granted,messages+"?limit=1&"+query)).json()).messages;
  expect(await page("around="+pending.at(-1).id)).toEqual([pending.at(-1)]);
  expect(await page("before="+pending.at(-1).id)).toEqual([pending.at(-2)]);
  const respond=(token,option)=>req(token,reply,{requestId:card.requestId,message:card.options[option],behavior:"answer"});
  expect((await respond(denied,0)).status).toBe(409);
  expect((await respond(granted,1)).status).toBe(200);
  expect(selectCalls).toBe(0);expect(offers).toBe(0);
  input.sendId=randomUUID();
  await req(granted,"/api/bots/"+bot.id+"/messages",input);
  card=await getCard(granted);
  const later={...input,sendId:randomUUID(),text:"Mở Excel khác"};
  await req(granted,"/api/bots/"+bot.id+"/messages",later);
  await respond(granted,0);
  const [selection]=await page("");
  expect(selection.parentId).toBe(later.sendId+"-answer");
  expect(selection.card.sourceMessageId).toBe(input.sendId);
  expect(selection.card.title).toContain("Selected draft");
  expect(selection.card.transferSource).toBe(prompt);
  expect(selectCalls).toBe(1);expect(offers).toBe(0);
  card=await getCard(granted);
  expect(card.options[0]).toContain("Fixture desktop");
  const stale = card;
  listener = randomUUID();
  expect((await respond(granted,0)).status).toBe(409);
  expect(offers).toBe(0);
  card=await getCard(granted);
  expect(card.options[0]).not.toBe(stale.options[0]);
  expect((await respond(granted,0)).status).toBe(200);
  card=await getCard(granted);
  expect(card.options[0]).toContain(listener.slice(0,8));
  expect(offers).toBe(0);
  status="received";
  expect((await respond(granted,0)).status).toBe(200);
  expect(offers).toBe(1);
  const received=(await (await req(granted,messages)).json()).messages;
  expect(received.find(m=>m.id===input.sendId+"-answer").text).toContain("Draft opened");
  expect(received.at(-1).id).toBe(later.sendId+"-answer");
  expect(received.at(-1).text).not.toContain("Draft opened");
  expect(await unsealDraft(lastOffer.envelope,keys.privateKey,lastOffer.id,listener)).toBe(prompt);
});

function pauseBroker(predicate) {
  const original=f.behavior.desktopDraft;
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.behavior.desktopDraft=async(path,body)=>{
    if (predicate(path,body)) {entered.resolve();await release.promise;}
    return original(path,body);
  };
  return {entered:entered.promise,resume:release.resolve};
}

it.each(["revoke","logout","erase","pause"])("withholds discovered receiver details after %s",async(action)=>{
  await (await send()).text();
  const gate=pauseBroker(()=>true);
  const pending=draft();
  await gate.entered;
  if (action==="revoke") f.tokens.clear();
  if (action==="logout") expect((await f.call("/logout",cookie,{})).status).toBe(200);
  if (action==="erase") {
    f.ledger.db.prepare("UPDATE mobile_history_writers SET expires=0").run();
    expect((await f.call("/history/erase",cookie,{account:"alice",confirm:"erase-standalone-history",historyGeneration:0})).status).toBe(200);
  }
  if (action==="pause") {f.config.disabledMobileSkills=["desktop"];f.save();}
  gate.resume();
  const response=await pending;
  expect(response.ok).toBe(false);
  expect(await response.text()).not.toContain("Fixture desktop");
});

it.each(["discovery","readiness","claimed","revoke","replaceBefore","replaceAfter"])("fences native receiver choice while waiting for %s",async(stage)=>{
  const email="alice@example.test";
  await f.call("/code",null,{email});
  const {token}=await (await f.call("/login",null,{client:"companion",email,otp:"12345678",desktopDrafts:"allow"})).json();
  const req=(path,body)=>fetch(f.url+path,{method:body?"POST":"GET",headers:{"x-startupbot-transfer-source":"1",authorization:"Bearer "+token,"content-type":"application/json"},body:body?JSON.stringify(body):undefined});
  const {bots:[bot]}=await (await req("/api/bots")).json();
  const base="/api/threads/"+bot.threadId;
  const read=async()=>(await (await req(base+"/messages")).json()).messages.at(-1).card;
  await req("/api/bots/"+bot.id+"/messages",{threadId:bot.threadId,sendId:source,text:prompt});
  let card=await read();
  const respond=i=>req(base+"/respond",{requestId:card.requestId,message:card.options[i],behavior:"answer"});
  const claimed=stage==="claimed" || stage==="replaceAfter";
  const replace=stage==="replaceBefore" || stage==="replaceAfter";
  if (claimed || stage==="readiness" || replace) {await respond(0);card=await read();}
  const gate=pauseBroker((path)=>path.endsWith(claimed?"/v1/mobile-drafts":"/targets"));
  status="received";
  const pending=respond(0);
  await gate.entered;
  let replacement;
  try {
    if (stage==="revoke") f.tokens.clear();
    else if (replace) {
      f.ledger.db.prepare("UPDATE mobile_native_choices SET expires=expires+1 WHERE owner=? AND thread=? AND id=?").run("alice",bot.threadId,source);
      replacement=await read();
      expect(replacement.requestId).not.toBe(card.requestId);
      expect(replacement.options).toEqual(card.options);
      expect((await respond(1)).status).toBe(409);
    } else expect((await respond(1)).status).toBe(claimed?409:200);
  } finally { gate.resume(); }
  expect((await pending).ok).toBe(claimed);
  expect(offers).toBe(claimed?1:0);
  if (stage!=="revoke") expect(await read()).toEqual(replacement);
});

it.each(["targets","offer","status"])("rejects a delayed %s callback after the same thread and turn identifiers are recreated",async(stage)=>{
  await (await send()).text();
  const selection=(await (await draft()).json()).desktop.devices[0].selection;
  if (stage==="status") await draft(selection);
  const suffix=stage==="offer"?"/v1/mobile-drafts":"/"+stage;
  const gate=pauseBroker(path=>path.endsWith(suffix));
  status="received";
  const pending=draft(selection);
  await gate.entered;
  expect((await f.call("/delete",cookie,{thread,account:"alice"})).status).toBe(200);
  expect(await (await send()).text()).toContain("computerNeeded");
  gate.resume();
  expect((await pending).ok).toBe(false);
  expect((await draft(selection)).ok).toBe(false);
  const {turns}=await (await f.call("/history",cookie,{thread,account:"alice"})).json();
  expect(turns[0].draftReceived).toBe(0);
  expect(offers).toBe(stage==="targets"?0:1);
});

async function nativeRecovery() {
  const email="alice@example.test";
  await f.call("/code",null,{email});
  const {token}=await (await f.call("/login",null,{client:"companion",email,otp:"12345678",desktopDrafts:"allow"})).json();
  const req=(path,body)=>fetch(f.url+path,{method:body?"POST":"GET",headers:{"x-startupbot-transfer-source":"1",authorization:"Bearer "+token,"content-type":"application/json","accept-language":"en"},body:body?JSON.stringify(body):undefined});
  const {bots:[bot]}=await (await req("/api/bots")).json();
  const base="/api/threads/"+bot.threadId;
  const latest=async()=>(await (await req(base+"/messages?limit=1")).json()).messages.at(-1);
  const replay=()=>req("/api/bots/"+bot.id+"/messages",{threadId:bot.threadId,sendId:source,text:prompt});
  const respond=card=>req(base+"/respond",{requestId:card.requestId,message:card.options[0],behavior:"answer"});
  const expire=()=>f.ledger.db.prepare("UPDATE mobile_native_choices SET expires=0 WHERE owner=? AND id=?").run("alice",source);
  return {latest,replay,respond,expire};
}

it.each(["busy","offline"])("replaces receipt-only controls after a definitive %s without dispatching again",async state=>{
  const {latest,replay,respond}=await nativeRecovery();
  await replay();
  await respond((await latest()).card);
  const selected=(await latest()).card;
  const original=f.behavior.desktopDraft;
  f.behavior.desktopDraft=async(path,body)=>{
    const result=await original(path,body);
    return path.endsWith("/v1/mobile-drafts") ? {state} : result;
  };
  const gate=pauseBroker(path=>path.endsWith("/v1/mobile-drafts"));
  const pending=respond(selected);
  await gate.entered;
  let receipt;
  try {
    expect((await replay()).status).toBe(200);
    receipt=(await latest()).card;
    expect(receipt.options).toEqual(["Check draft receipt"]);
  } finally { gate.resume(); }
  expect((await pending).status).toBe(409);
  expect((await respond(receipt)).status).toBe(409);
  expect((await replay()).status).toBe(200);
  const fresh=(await latest()).card;
  expect(fresh.options).toEqual(["Transfer draft to a computer","Cancel"]);
  expect(fresh.requestId).not.toBe(receipt.requestId);
  expect((await respond(receipt)).status).toBe(409);
  expect((await latest()).card).toEqual(fresh);
  expect(selectCalls).toBe(1);
  expect(offers).toBe(1);
});

it("reopens an expired source and recovers a lost receipt without repeating discovery or dispatch",async()=>{
  const {latest,replay,respond,expire}=await nativeRecovery();
  expect((await replay()).status).toBe(200);
  const first=(await latest()).card;
  expire();
  expect((await replay()).status).toBe(200);
  const fresh=(await latest()).card;
  expect(fresh.requestId).not.toBe(first.requestId);
  expect((await respond(first)).status).toBe(409);
  expect(selectCalls).toBe(0);
  expect((await respond(fresh)).status).toBe(200);
  const selected=(await latest()).card;
  const original=f.behavior.desktopDraft;
  f.behavior.desktopDraft=async(path,body)=>{
    const result=await original(path,body);
    if(path.endsWith("/v1/mobile-drafts")) throw Error("fixture lost acknowledgement");
    return result;
  };
  expect((await respond(selected)).ok).toBe(false);
  expect(offers).toBe(1);
  expire();
  status="received";
  expect((await replay()).status).toBe(200);
  const check=(await latest()).card;
  expect(check.options).toEqual(["Check draft receipt"]);
  expect(check.transferSource).toBe(prompt);
  expect((await replay()).status).toBe(200);
  expect((await latest()).card).toEqual(check);
  expect((await respond(check)).status).toBe(200);
  expect((await replay()).status).toBe(200);
  expect((await latest()).text).toContain("Draft opened");
  expect(selectCalls).toBe(1);
  expect(offers).toBe(1);
  expect(f.generations).toEqual([]);
});

it("defaults to confirmation only, persists dismissal by account and blocks pending draft choices", async () => {
  async function signIn(name, desktopDrafts = "confirm") {
    const email = name + "@example.test";
    await f.call("/code",null,{email});
    const auth = await f.call("/login",null,{client:"companion",email,otp:"12345678",desktopDrafts});
    expect(auth.status).toBe(200);
    const {token} = await auth.json();
    return (path,body) => fetch(f.url + "/api/" + path, {
      method:body ? "POST" : "GET", body:body && JSON.stringify(body),
      headers:{authorization:"Bearer " + token,"x-startupbot-transfer-source":"1","content-type":"application/json"},
    });
  }
  const alice = await signIn("alice");
  const prefs = "mobile-history/draft-prompts";
  const read = async api => (await api("mobile-history")).json();
  const scope = await read(alice);
  expect(scope).toMatchObject({account:"alice",draftPrompts:true});
  const {bots:[bot]} = await (await alice("bots")).json();
  const sendPath = "bots/" + bot.id + "/messages";
  const messages = "threads/" + bot.threadId + "/messages";
  const nextCard = async () => (await (await alice(messages)).json()).messages.at(-1).card;
  expect((await alice(sendPath,{threadId:bot.threadId,sendId:source,text:"Open Excel on my computer"})).status).toBe(200);
  const card = await nextCard();
  expect(card.options).toEqual(["Transfer draft to a computer","Cancel"]);
  expect(offers).toBe(0);
  const off = {...scope,draftPrompts:false};
  expect((await alice(prefs,{...off,account:"bob"})).status).toBe(409);
  expect((await alice(prefs,{...off,historyGeneration:-1})).status).toBe(409);
  expect((await alice(prefs,{...off,draftPrompts:"false"})).status).toBe(400);
  expect((await alice(prefs,off)).status).toBe(200);
  expect(await nextCard()).toBeUndefined();
  expect((await alice("threads/"+bot.threadId+"/respond",{
    requestId:card.requestId,message:card.options[0],behavior:"answer",
  })).status).toBe(409);
  expect(offers).toBe(0);
  const other = await signIn("alice");
  expect((await read(other)).draftPrompts).toBe(false);
  expect((await read(await signIn("bob"))).draftPrompts).toBe(true);
  expect((await other(prefs,scope)).status).toBe(200);
  expect((await read(alice)).draftPrompts).toBe(true);
  expect((await read(await signIn("alice","deny"))).draftPrompts).toBe(false);
  f.settings.mobileAccountChat = false;
  expect(await read(alice)).not.toHaveProperty("draftPrompts");
  expect((await alice(prefs,scope)).status).toBe(403);
  expect((await alice(sendPath,{threadId:bot.threadId,sendId:randomUUID(),text:"Open Excel on my computer"})).status).toBe(409);
  expect(offers).toBe(0);
});
