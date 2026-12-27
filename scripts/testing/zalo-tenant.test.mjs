import {it,expect,vi} from "vitest";
import {randomBytes} from "node:crypto";
import {shopCommand,tag} from "../../apps/ai-pilot/zalo-edge/tenant-auth.mjs";
import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import {shopStore} from "../../apps/ai-pilot/zalo-shop-store.mjs";
import {shopFixture} from "./zalo-shop-fixture.mjs";

it("uses the verified account and device session from the private binding only",async()=>{
  const action=vi.fn(()=>Response.json({ok:true}));
  const getByName=vi.fn(()=>({action}));
  const limit=vi.fn(async()=>({success:true}));
  const env={ORIGIN:"https://shops.example.test",STORE_KEY:randomBytes(32).toString("base64"),SHOPS:{getByName},ACCESS:{limit},LOGIN:{limit}};
  const body={action:"sync",tenant:"bob",owner:"bob",session:"injected"};
  expect((await shopCommand(env,"","one",body)).status).toBe(401);
  expect((await shopCommand(env,"alice","",body)).status).toBe(401);
  expect(action).not.toHaveBeenCalled();
  for(const [account,session] of [["alice","one"],["alice","two"],["bob","one"]]){
    expect((await shopCommand(env,account,session,body)).status).toBe(409);
    const id=await (await shopCommand(env,account,session,{action:"identity"},account+"@example.test")).json();
    body.binding=id.binding;
    expect((await shopCommand(env,account,session,body)).ok).toBe(true);
    expect(getByName).toHaveBeenLastCalledWith(tag(env,"owner",account));
    expect(action).toHaveBeenLastCalledWith(tag(env,"owner",account),tag(env,"session",account,session),body,account);
  }
  limit.mockResolvedValueOnce({success:false});
  expect((await shopCommand(env,"alice","one",body)).status).toBe(429);
  expect(action).toHaveBeenCalledTimes(3);
});

it("requires separate owner approval for a shop-specific sending allowance",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  let fixture;
  try{
    fixture=await shopFixture({shop:undefined,limit:1000,defaultLimit:12});
    const {command,call,bot}=fixture;
    const candidate=await command("begin");
    expect(candidate).toMatchObject({limit:12,maxLimit:1000});
    const b={action:"activate",id:candidate.id,accountId:candidate.accountId,termsVersion,consent:true,inboxOnly:true,automation:false};
    for(const extra of [{dailyLimit:100},{acceptLimit:true,dailyLimit:1001},{acceptLimit:true,dailyLimit:0},{acceptLimit:true,dailyLimit:1.5}]){
      expect((await call({...b,...extra})).status).toBe(409);
    }
    expect(bot.calls).not.toContain("setWebhook");
    const row=await command("activate",{...b,acceptLimit:true,dailyLimit:150});
    expect(row.limit).toBe(150);
    expect((await command("sync")).limit).toBe(150);
  }finally{await fixture?.f.close();vi.unstubAllEnvs();}
});

it("checks staff handoffs with both Cloudflare SQLite and local SQLite receipts",()=>{
  let item;
  const db={
    exec(){},
    prepare:sql=>({
      run:(endpoint,id,orderId,role,content)=>{
        if(sql.startsWith("INSERT INTO zalo_shop_outbox"))item={id,content,status:"sent",attempted:100};
      },
      get:()=>item,all:()=>[],iterate:()=>[],
    }),
  };
  const row={owner:"owner",slot:"main",bot:"17",endpoint:"inbox",data:{limit:12}};
  const store=shopStore({db,tx:fn=>fn()},randomBytes(32),()=>100,row.slot,{});
  store.enqueue(row,"privacy-qa","customer","paired","Please confirm");
  const confirms=at=>store.acknowledged(row,"privacy-qa","customer","paired",at);
  expect(confirms(110)).toBe(false);
  item.sentAt=120;
  expect(confirms(119)).toBe(false);
  expect(confirms(120)).toBe(false);
  expect(confirms(121)).toBe(true);
  item.status="resolved";
  expect(confirms(121)).toBe(false);
  for(const role of ["kitchen","driver"]){
    store.enqueue(row,"DH001",role,"paired","DH001");
    const content=Uint8Array.from(item.content);
    for(const blob of [content,content.buffer]){
      item.content=blob;
      expect(store.acknowledged(row,"DH001",role,"paired",101)).toBe(true);
      expect(store.acknowledged(row,"DH001",role,"other",101)).toBe(false);
      expect(store.acknowledged(row,"DH001",role,"paired",99)).toBe(false);
    }
    item.content=new ArrayBuffer(0);
    expect(store.acknowledged(row,"DH001",role,"paired",101)).toBe(false);
  }
});

it("allows offline ledger reconciliation only through the owner role",async()=>{
  const {allowedAction}=await import("../../apps/ai-pilot/zalo-edge/store.mjs");
  expect(allowedAction("admin","reconcileOffline")).toBe(true);
  for(const role of ["web","desktop","iphone",undefined])expect(allowedAction(role,"reconcileOffline")).toBe(false);
});

it("requires an explicit plan confirmation for a new direct enrollment on a plan-only worker",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  let fixture;
  try{
    fixture=await shopFixture({shop:undefined,limit:12,ownerPlan:true});
    const {command,call,bot}=fixture;
    const {id,accountId,providerPlan}=await command("begin");
    expect(providerPlan).toBe(true);
    const b={action:"activate",id,accountId,termsVersion,consent:true,inboxOnly:true,automation:false};
    expect((await call(b)).status).toBe(409);
    expect((await call({...b,providerPlan:true})).status).toBe(409);
    expect(bot.calls).not.toContain("setWebhook");
    expect(await command("activate",{...b,providerPlan:true,acceptLimit:true})).toMatchObject({providerPlan:true});
  }finally{await fixture?.f.close();vi.unstubAllEnvs();}
});

it("timestamps dedicated webhook requests before routing and ignores caller-supplied arrival times",async()=>{
  vi.doMock("cloudflare:workers",()=>({DurableObject:class{}}));
  try{
    const {default:worker,Merchant}=await import("../../apps/ai-pilot/zalo-edge/worker.mjs");
    const store={fetch:vi.fn(async()=>Response.json({ok:true}))};
    const merchant=Object.assign(Object.create(Merchant.prototype),{store});
    const origin="https://shop.example.test";
    const env={ORIGIN:origin,STORE_ID:"shop",MERCHANT:{getByName:()=>merchant}};
    const req=new Request(origin+"/hooks/zalo-shop/"+"x".repeat(32),{method:"POST",body:"{}",
      headers:{"content-type":"application/json","x-startupbot-received-at":"1"}});
    const before=Date.now();
    expect((await worker.fetch(req,env)).status).toBe(200);
    expect(store.fetch.mock.calls[0][1]).toBeGreaterThanOrEqual(before);
    expect(store.fetch.mock.calls[0][1]).toBeLessThanOrEqual(Date.now());
  }finally{vi.doUnmock("cloudflare:workers");}
});
