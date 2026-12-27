import {randomBytes} from "node:crypto";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {shopSettings} from "../../apps/ai-pilot/zalo-shop.mjs";
import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import {shopFixture} from "./zalo-shop-fixture.mjs";

let fixture;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{
  try {await fixture?.f.close();} finally {fixture=undefined;vi.unstubAllEnvs();}
});
async function open(keepAssigned=false) {
  fixture=await shopFixture();
  const settings=fixture.f.settings.zaloShop;
  if (!keepAssigned) settings.shops=[];
  settings.selfServiceLimit=103;
  await fixture.f.reopen();
  return fixture;
}
const token="17:synthetic-only";
const consent=({id,accountId})=>({id,accountId,termsVersion,consent:true,automation:false,inboxOnly:true});

it("requires an explicit sending limit and separate key even without a stores file",()=>{
  const key=randomBytes(32).toString("base64");
  expect(shopSettings({STARTUPBOT_ZALO_STORE_KEY:key})).toBeUndefined();
  const env={STARTUPBOT_ZALO_SELF_SERVICE_LIMIT:"100",STARTUPBOT_ZALO_STORE_KEY:key};
  expect(shopSettings(env)).toMatchObject({shops:[],selfServiceLimit:100});
  for(const limit of ["0","-1"," 5","10001","1.5","15messages"])
    expect(()=>shopSettings({...env,STARTUPBOT_ZALO_SELF_SERVICE_LIMIT:limit})).toThrow();
  expect(()=>shopSettings({...env,STARTUPBOT_PILOT_ENCRYPTION_KEY:key})).toThrow();
  expect(()=>shopSettings({...env,STARTUPBOT_ZALO_STORE_KEY:""})).toThrow();
});

it("lets a signed-in new owner connect, only after consent, and keeps the verified channel across restarts",async()=>{
  const {f,call,command,hook,event,bot}=await open();
  expect((await call({action:"sync"},null)).ok).toBe(false);
  expect(await command("sync")).toMatchObject({slot:"self",method:"token",phase:"off",limit:103});
  expect((await command("overview")).accounts).toMatchObject([{slot:"self",phase:"off",assistant:"ken"}]);
  const candidate=await command("begin",{token});
  expect(candidate).toMatchObject({state:"candidate",accountId:"17",accountName:"Bếp Mây"});
  expect(JSON.stringify(candidate)).not.toContain(token);
  const approve=consent(candidate);
  expect((await call({action:"activate",...approve,consent:false})).ok).toBe(false);
  expect((await call({action:"activate",...approve},await f.login("alice"))).ok).toBe(false);
  expect(bot.calls).not.toContain("setWebhook");
  const active=await command("activate",approve);
  expect(active).toMatchObject({phase:"active",slot:"self",limit:103,shop:{automatic:false,products:[]}});
  await hook(event("guest","2 cơm gà"));
  await f.reopen();
  const after=await command("sync");
  expect(after).toMatchObject({thread:active.thread,orders:[],phase:"active",assistant:"ken"});
  expect(JSON.stringify(after)).not.toContain(token);
  expect(bot.calls.filter(c=>c==="setWebhook")).toHaveLength(1);
  expect(f.generations).toHaveLength(0);
  delete f.settings.zaloShop.selfServiceLimit;
  await f.reopen();
  expect((await call({action:"sync"})).status).toBe(404);
  expect((await hook(event("guest","Menu"))).status).toBe(403);
});

it("never assigns a second user's self-service bot or exposes its inbox",async()=>{
  const {command,call,bot,f}=await open();
  const b=await f.login("bob");
  const other=body=>call({account:"bob",...body},b);
  const first=await command("begin",{token});
  const second=await (await other({action:"begin",token})).json();
  const active=await command("activate",consent(first));
  const sync=await (await other({action:"sync"})).json();
  expect(sync.phase).toBe("off");
  expect(JSON.stringify(sync)).not.toContain(active.thread);
  expect((await other({action:"audit",thread:active.thread})).ok).toBe(false);
  expect((await other({action:"activate",...consent(second)})).status).toBe(409);
  expect(bot.calls.filter(c=>c==="setWebhook")).toHaveLength(1);
  expect(bot.calls).not.toContain("deleteWebhook");
});

it("keeps explicit managed assignments and their reserved bot IDs exclusive",async()=>{
  const {f,call,command,bot}=await open(true);
  expect(await command("sync")).toMatchObject({slot:"main",method:"managed",limit:1000});
  expect((await call({action:"sync",slot:"self"})).status).toBe(404);
  const bob=await f.login("bob");
  const res=await call({account:"bob",action:"begin",token},bob);
  expect(res.status).toBe(409);
  expect((await res.json()).error.code).toBe("shop_mismatch");
  expect(bot.calls).not.toContain("setWebhook");
});
