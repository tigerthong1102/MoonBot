import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync,realpathSync,rmSync,chmodSync,statSync,readFileSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {companionSettings,companionServer} from "./live-companion.mjs";
import {liveShopLedger,botRequests} from "./live-zalo.mjs";
import {shopFixture} from "../../../scripts/testing/zalo-shop-fixture.mjs";
import {termsVersion} from "../zalo-authorization.js";

const supportsOwnership=typeof process.getuid==="function";
const mobileOrigin="https://mobile.example.test";
const config={origin:"https://billing.example.test",accounts:"https://account.example.test",mobileOrigin};
function setup(t) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"zalo-live-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={STARTUPBOT_LIVE_MOBILE_ORIGIN:mobileOrigin,STARTUPBOT_LIVE_ZALO:"1",STARTUPBOT_LIVE_ZALO_DIR:dir,
    STARTUPBOT_ZALO_STORE_KEY:randomBytes(32).toString("base64"),STARTUPBOT_ZALO_SELF_SERVICE_LIMIT:"25",
    STARTUPBOT_ZALO_OFFICIAL_PILOT:"1",STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT:"1"};
  return {env,dir,settings:companionSettings(config,env,8719)};
}
test("Zalo stays closed by default and requires a private, key-bound, issuer-bound store",t=>{
  const {env,dir,settings}=setup(t);
  assert.equal(companionSettings(config,{...env,STARTUPBOT_LIVE_ZALO:undefined},8719).zalo,undefined);
  for(const extra of [{STARTUPBOT_LIVE_ZALO:"yes"},{STARTUPBOT_ZALO_OFFICIAL_PILOT:"0"},
    {STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT:"0"},{STARTUPBOT_LIVE_ZALO_DIR:"relative"},
    {STARTUPBOT_AI_ENCRYPTION_KEY:env.STARTUPBOT_ZALO_STORE_KEY}])
    assert.throws(()=>companionSettings(config,{...env,...extra},8719));
  if(!supportsOwnership){
    // The live host requires POSIX ownership checks, independently of client OS.
    assert.throws(()=>liveShopLedger(settings),/live_zalo_configuration/);
    assert.deepEqual(readdirSync(dir),[]);
  }else{
    chmodSync(dir,0o755);
    assert.throws(()=>liveShopLedger(settings));
    chmodSync(dir,0o700);
    liveShopLedger(settings).db.close();
    assert.equal(statSync(join(dir,"zalo.sqlite")).mode&0o777,0o600);
    assert.throws(()=>liveShopLedger({...settings,accountOrigin:"https://different.example.test"}));
    assert.throws(()=>liveShopLedger(companionSettings(config,{...env,STARTUPBOT_ZALO_STORE_KEY:randomBytes(32).toString("base64")},8719)));
  }
  const request=botRequests(()=>assert.fail("unexpected egress"));
  for(const path of ["https://accounts.example.test/bot17/getMe","https://bot-api.zaloplatforms.com/bot17/getUpdates"])
    assert.throws(()=>request(path,{method:"POST",redirect:"error"}),/forbidden/);
});
const hostCase=!supportsOwnership
  ?"a host without POSIX ownership rejects live shop startup before creating a ledger or contacting a provider"
  :"mobile browser, signed desktop and native session see one shop, receipts and orders after restart";
test(hostCase,async t=>{
  const {dir,settings}=setup(t);
  for(const name of ["STARTUPBOT_ZALO_OFFICIAL_PILOT","STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT"]) {
    const saved=process.env[name];
    process.env[name]="1";
    t.after(()=>{if(saved===undefined)delete process.env[name];else process.env[name]=saved;});
  }
  if(!supportsOwnership){
    const denied=()=>assert.fail("unexpected provider call");
    const commercial={usage:denied,draft:denied,work:denied,shopActive:denied};
    await assert.rejects(companionServer(settings,commercial,denied),/live_zalo_configuration/);
    assert.deepEqual(readdirSync(dir),[]);
    return;
  }
  const {f,bot,event,shop}=await shopFixture();
  let server,base,active=true;
  const commercial={usage:()=>undefined,draft:()=>assert.fail(),work:()=>assert.fail(),shopActive:owner=>owner==="alice"&&active};
  const call=(path,body,cookie,headers={})=>fetch(base+path,{method:body?"POST":"GET",headers:{
    origin:mobileOrigin,"content-type":"application/json",...(cookie?{cookie}:{}),...headers},body:body&&JSON.stringify(body)});
  const hook=body=>call(new URL(bot.url).pathname,body,null,{"x-bot-api-secret-token":bot.secret});
  const receipt=Promise.withResolvers();
  t.after(()=>receipt.resolve());
  const original=f.behavior.zalo;
  f.behavior.zalo=async(url,body,init)=>{
    if(url.pathname.endsWith("/setWebhook")){
      bot.url=body.url;bot.secret=body.secret_token;
      assert.equal(new URL(bot.url).origin,mobileOrigin);
      const ok=(await hook({event_name:"verification"})).status===200;
      return Response.json({ok:true,result:{url:bot.url,verification:{ok,url:bot.url}}});
    }
    if(url.pathname.endsWith("/sendMessage"))await receipt.promise;
    return original(url,body,init);
  };
  const start=async()=>{
    server=await companionServer(settings,commercial,f.http);
    server.server.listen(0,"127.0.0.1");
    await once(server.server,"listening");
    base="http://127.0.0.1:"+server.server.address().port;
  };
  const stop=async()=>{
    if(!server)return;
    await new Promise(done=>server.server.close(done));
    server.dispose();
    server=undefined;
  };
  t.after(async()=>{await stop();await f.close();});
  const login=async(account,client)=>{
    const email=account+"@example.test";
    assert.equal((await call("/mobile/code",{email,client})).status,200);
    const r=await call("/mobile/login",{email,otp:"12345678",client});
    assert.equal(r.status,200);
    return client?(await r.json()).token:r.headers.get("set-cookie").split(";")[0];
  };
  const cmd=(cookie,action,extra={},account="alice")=>call("/mobile/zalo-shop",{account,historyGeneration:0,action,...extra},cookie);
  await start();
  for(const file of ["","/app.js","/skin.css","/zalo-mark.mjs","/zalo-shop-ui.js","/clipboard-write.js"]) {
    const r=await call("/mobile"+file);
    assert.equal(r.status,200,file);
    assert.ok((await r.text()).length>50);
  }
  for(const path of ["/mobile/send","/mobile/provider/connect","/mobile/transfer","/mobile/history/erase","/wallet","/api/opc"])
    assert.equal((await call(path,{})).status,404);
  assert.equal((await call("/mobile/login",{client:"untrusted"})).status,400);
  const web=await login("alice"),bad=await login("bob"),native=await login("alice","companion");
  const token="17:synthetic-only";
  assert.equal((await cmd(bad,"begin",{token},"bob")).status,403);
  assert.equal((await cmd(bad,"sync")).status,409);
  const desktop=(await call("/mobile/login",{client:"desktop-account",email:"alice@example.test",account:"alice"},null,
    {authorization:"Bearer "+[...f.tokens.keys()][0]})).headers.get("set-cookie").split(";")[0];
  const candidate=await (await cmd(web,"begin",{token})).json();
  assert.equal(candidate.state,"candidate");
  assert.ok(!JSON.stringify(candidate).includes(token));
  const approval={id:candidate.id,accountId:candidate.accountId,automation:true,consent:true,shop,termsVersion};
  assert.equal((await cmd(desktop,"activate",approval)).status,409);
  const linked=await (await cmd(web,"activate",approval)).json();
  assert.equal(linked.phase,"active");
  const order=event("buyer","2 cơm gà giao 12 Lê Lợi, Quận 1");
  assert.equal((await hook(order)).status,200);
  const pending=await (await cmd(desktop,"sync")).json();
  assert.equal(pending.orders[0].delivery.customer,"sending");
  assert.equal((await hook(order)).status,200);
  assert.equal(bot.sent.length,0);
  assert.equal((await (await cmd(web,"report",{period:"all"})).json()).totals.gross,0);
  receipt.resolve();
  const cursor={thread:pending.thread,revision:pending.revision};
  let row;
  const until=Date.now()+5000;
  do {
    row=await (await cmd(desktop,"sync",cursor)).json();
    if(!row.unchanged&&row.orders[0].delivery.customer==="sent")break;
    await new Promise(resolve=>setTimeout(resolve,25));
  }while(Date.now()<until);
  assert.equal(row.orders?.[0]?.delivery.customer,"sent");
  assert.equal(row.orders.length,1);
  assert.deepEqual((await (await cmd(web,"sync")).json()).orders,row.orders);
  assert.equal(row.orders[0].total,105000);
  const fromPhone=await call("/api/zalo-shop",{action:"sync",account:"alice",historyGeneration:0},null,
    {authorization:"Bearer "+native,"x-startupbot-client":"companion"});
  assert.equal(fromPhone.status,200);
  assert.deepEqual((await fromPhone.json()).orders,row.orders);
  assert.equal((await (await call("/mobile/threads",null,web)).json()).zaloThread,row.thread);
  assert.equal(bot.sent.length,1);
  await stop();
  assert.ok(!readFileSync(join(dir,"zalo.sqlite")).includes(token));
  await start();
  assert.equal((await cmd(web,"sync")).status,401);
  const next=await login("alice");
  assert.equal((await hook(order)).status,200);
  assert.deepEqual((await (await cmd(next,"sync")).json()).orders,row.orders);
  active=false;
  assert.equal((await hook(event("second","1 cơm gà tự lấy"))).status,200);
  const held=await (await cmd(next,"sync")).json();
  assert.equal(held.phase,"paused");
  assert.equal(held.orders.length,1);
  assert.equal((await cmd(next,"reconnect",{consent:true})).status,403);
  assert.equal((await cmd(next,"disconnect",{consent:true,thread:held.thread,revision:held.revision})).status,200);
  assert.equal(bot.sent.length,1);
  assert.equal(f.generations.length,0);
});
