import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeAccount } from "../../electron/native-mobile-account.mjs";
import { shopFixture } from "./zalo-shop-fixture.mjs";

let fixture;
beforeEach(() => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async () => {
  try { await fixture?.f.close(); } finally { fixture=undefined; vi.unstubAllEnvs(); }
});
async function open() {
  fixture = await shopFixture();
  const {f,activate} = fixture;
  const shop = await activate();
  const email = "alice@example.test";
  await f.call("/code", null, {email});
  const {token} = await (await f.call("/login", null, {email,otp:"12345678",client:"companion"})).json();
  const api = (path,body,method=body?"POST":"GET") => fetch(f.url+"/api/"+path,{
    method,headers:{authorization:"Bearer "+token,"content-type":"application/json"},
    ...(body ? {body:JSON.stringify(body)} : {}),
  });
  return {...fixture,shop,api};
}

it("keeps a bound shop read-only after the webhook feature is turned off", async () => {
  const {api,shop,bot,f,cookie} = await open();
  const {bots} = await (await api("bots")).json();
  const host = bots.find(b => b.tasks.some(t => t.threadId===shop.thread));
  expect(host).toBeDefined();
  const base = "bots/"+host.id+"/tasks";
  expect((await api(base,{title:"Personal"})).status).toBe(200);
  const remove = () => api(base+"/"+shop.thread,undefined,"DELETE");
  expect((await remove()).status).toBe(409);
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","0");
  expect((await remove()).status).toBe(409);
  await f.reopen();
  expect((await remove()).status).toBe(409);
  const scope = {thread:shop.thread,account:"alice"};
  expect((await f.call("/delete",cookie,scope)).status).toBe(409);
  expect((await f.call("/rename",cookie,{...scope,title:"New"})).status).toBe(409);
  expect((await api(base+"/"+shop.thread,{title:"New"},"PATCH")).status).toBe(409);
  expect(f.ledger.db.prepare("SELECT thread FROM zalo_shops WHERE owner=?").get("alice").thread).toBe(shop.thread);
  expect(bot.calls).not.toContain("deleteWebhook");
});

it("keeps a shop installed first readable without making it the Chief or the default chat", async () => {
  const {api,shop,command} = await open();
  const {bots} = await (await api("account-agents")).json();
  const chief = bots.find(b => b.chiefOfStaff);
  expect(chief.id).not.toBe(shop.thread);
  expect(chief.threadId).not.toBe(shop.thread);
  expect(chief.tasks.find(t=>t.threadId===shop.thread)?.shopReadOnly).toBe(true);
  expect(chief.tasks.find(t=>t.threadId===chief.threadId)?.shopReadOnly).toBeUndefined();
  const page = await api("threads/"+shop.thread+"/messages");
  expect(page.status).toBe(200);
  const {account,historyGeneration,threadInstance} = await page.json();
  const scope = {account,historyGeneration,threadInstance};
  const path = "bots/"+chief.id+"/scoped-messages";
  const body = {...scope,threadId:shop.thread,sendId:randomUUID(),text:"Keep this draft"};
  const stale = await api(path,{...body,threadInstance:randomUUID()});
  expect(stale.status).toBe(409);
  expect(await stale.json()).not.toHaveProperty("unadmitted");
  const refused = await api(path,body);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({unadmitted:{scope,sendId:body.sendId,threadId:shop.thread}});
  expect((await api("bots/"+chief.id+"/tasks/"+shop.thread,{})).status).toBe(409);
  expect((await api("bots/"+chief.id+"/tasks/"+chief.threadId,undefined,"DELETE")).status).toBe(409);
  const send = (threadId) => api("bots/"+chief.id+"/messages",{threadId,sendId:randomUUID(),text:"/zalo"});
  expect((await send(shop.thread)).status).toBe(409);
  const used = randomUUID();
  expect((await api("bots/"+chief.id+"/messages",{threadId:chief.threadId,sendId:used,text:"/zalo"})).status).toBe(200);
  const duplicate = await api(path,{...body,sendId:used});
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).not.toHaveProperty("unadmitted");
  const agent = await api("account-agents",{name:"Research",requestId:randomUUID()});
  expect(agent.status).toBe(201);
  const id = (await agent.json()).bot.id;
  const room = await api("account-groups",{name:"Room",memberIds:[chief.id,id],defaultResponderId:chief.id,requestId:randomUUID()});
  expect(room.status).toBe(201);
  expect((await command("disconnect",{consent:true},shop)).phase).toBe("off");
  const agents = await (await api("account-agents")).json();
  expect(agents.bots.find(b=>b.chiefOfStaff)).toMatchObject({id:chief.id,threadId:chief.threadId});
  expect(agents.bots.some(b=>b.id===shop.thread)).toBe(false);
});

it("marks persisted shop threads read-only on the first web request after removing the pilot", async () => {
  const {shop,f,cookie,api} = await open();
  delete f.settings.zaloShop;
  await f.reopen();
  const web = await (await f.call("/threads",cookie)).json();
  expect(web.threads.some(t=>t.id===shop.thread)).toBe(true);
  expect(web.zaloShop).not.toBe(true);
  expect(web.zaloThreads).toContain(shop.thread);
  expect(web.threads.find(t=>!web.zaloThreads.includes(t.id))?.id).not.toBe(shop.thread);
  const native = await (await api("bots")).json();
  expect(native.zaloShop).not.toBe(true);
  expect(native.zaloThreads).toContain(shop.thread);
  const origin = "https://mobile.example.test";
  const routes = [];
  const app = nativeAccount(origin,()=>{},(url,init)=>{
    if (new URL(url).origin !== origin) throw Error("Unexpected origin");
    routes.push(new URL(url).pathname);
    return fetch(f.url+url.slice(origin.length),init);
  });
  try {
    expect(await app.run("code",{email:"alice@example.test"})).toEqual({ok:true});
    expect(await app.run("login",{otp:"12345678",save:true})).toEqual({ok:true});
    const view = await app.run("read",{threadId:shop.thread});
    expect(view.zaloThreads).toContain(shop.thread);
    expect(view.zaloShop).not.toBe(true);
    expect(view.id).toBe(shop.thread);
    const count = routes.length;
    expect(await app.run("send",{viewId:view.viewId,threadId:view.id,text:"Example",consent:true})).toHaveProperty("error");
    expect(routes).toHaveLength(count);
  } finally { app.dispose(); }
});

it("keeps shop messages readable by ID without offering a switch to a non-chat search target", async () => {
  const {api,shop,hook,event,f} = await open();
  await hook(event("buyer","2 cơm gà"));
  const row=f.ledger.db.prepare("SELECT id,prompt,answer FROM mobile_turns WHERE owner=? AND thread=? AND state='zalo_shop' ORDER BY created DESC LIMIT 1").get("alice",shop.thread);
  expect(row).toBeDefined();
  const text = [row.prompt,row.answer].find(value=>value.trim().length>=2).trim().slice(0,20);
  const page = await api("threads/"+shop.thread+"/messages?around="+row.id);
  expect(page.status).toBe(200);
  expect((await page.json()).messages.some(m=>m.text.includes(text))).toBe(true);
  const result = await api("search?q="+encodeURIComponent(text));
  expect(result.status).toBe(200);
  expect((await result.json()).hits.some(h=>h.threadId===shop.thread)).toBe(false);
});
