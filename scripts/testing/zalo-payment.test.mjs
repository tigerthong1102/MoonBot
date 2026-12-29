import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import {shopCode} from "../../apps/ai-pilot/ledger-digest.mjs";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {paymentPhoto,paymentSettings,previewTransfer,renderTransfer,qrPng} from "../../apps/ai-pilot/zalo-payment.mjs";
import {shopFixture} from "./zalo-shop-fixture.mjs";

// Offline only. BIN 000000, account TESTONLY. Fixtures have independently calculated CRCs.
const prefix="00020101021138520010A000000727012200060000000108TESTONLY0208QRIBFTTA5303704";
const valid=prefix+"5802VN63046DEB";
const bits=renderTransfer(valid);
const cfg={enabled:true,consent:true,bits,note:"Bep may"};
let test;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{
  try{await test?.f.close();}finally{test=undefined;vi.unstubAllEnvs();}
});
it("validates native camera results just like uploaded QR bitmaps",()=>{
  expect(previewTransfer(undefined,valid)).toBe(bits);
  expect(previewTransfer(bits)).toBe(bits);
  for(const text of ["https://example.invalid",valid.slice(0,-1)+"A",prefix+"5405100005802VN6304B65A",prefix+"62060802AB5802VN63040D76"]){
    expect(()=>previewTransfer(undefined,text)).toThrow();
  }
  const damaged=Buffer.from(bits,"base64");
  damaged.fill(255,48*90,48*220);
  expect(()=>previewTransfer(damaged.toString("base64"))).toThrow();
});
it("validates static transfers, strips unrelated pixels and refuses unverified, fixed or prefilled codes",()=>{
  const extra=Buffer.from(bits,"base64");extra[0]=0;
  expect(paymentSettings({...cfg,bits:extra.toString("base64")})).toMatchObject({bits,note:cfg.note});
  expect(paymentSettings({...cfg,enabled:false})).toBeUndefined();
  for(const patch of [{consent:false},{note:"A\nB"},{note:"https://example.invalid"},{bits:"bad"},
      ...["https://example.invalid",valid.slice(0,-1)+"A",prefix+"5405100005802VN6304B65A",prefix+"62060802AB5802VN63040D76"].map(t=>({bits:renderTransfer(t)}))]){
    expect(()=>paymentSettings({...cfg,...patch})).toThrow();
  }
});
it("at send time rechecks ownership, balance including deposits, contact and payment configuration",()=>{
  const order={id:"DH001",paymentCode:shopCode("shop-one"),phase:"done",total:115000,paid:20000,settled:20000,sender:JSON.stringify(["A","B"])};
  function send(patch={},role="customer",dest="B",ref="one",payment={...cfg,id:"one"}){
    return paymentPhoto({thread:"shop-one",data:{payment,book:{orders:[{...order,...patch}]}}},{role,orderId:"DH001"},dest,ref,"Xong");
  }
  expect(send().caption).toContain("75.000 ₫");
  expect(send({replyLanguage:"en"}).caption).toMatch(/Amount due 75,000 VND.*Transfer reference: DH001 [A-F0-9]{10} Bep may.*do not pay again/s);
  expect(send({paymentCode:undefined}).caption).toContain("Nội dung chuyển khoản: DH001 Bep may\n");
  expect(send({paymentCode:"A1B2C3D4E5"}).caption).toContain("DH001 A1B2C3D4E5 Bep may");
  const forShop=thread=>paymentPhoto({thread,data:{payment:{...cfg,id:"one",note:""},book:{orders:[{...order,paymentCode:shopCode(thread)}]}}},
    {role:"customer",orderId:order.id},"B","one","Xong").caption;
  expect(forShop("shop-one")).toEqual(forShop("shop-one"));
  expect(forShop("shop-one")).not.toEqual(forShop("shop-two"));
  expect(forShop("shop-two")).not.toContain("shop-two");
  for(const patch of [{phase:"shipping"},{phase:"cancelled"},{skipQr:true},{hold:true},{contactExpired:true},{settled:95000},{total:500040000}]){
    expect(send(patch)).toBeUndefined();
  }
  for(const role of ["driver","kitchen","owner"])expect(send({},role)).toBeUndefined();
  expect(send({},"customer","X")).toBeUndefined();
  expect(send({},"customer","B","old")).toBeUndefined();
  expect(send({},"customer","B","one",null)).toBeUndefined();
});
async function finish(skipQr,lose) {
  test=await shopFixture({},true);
  const {command:raw,hook,event,bot,shop}=test;
  const command=(action,opts,row)=>raw(action,{slot:"main",...opts},row);
  const {id,accountId}=await command("begin");
  const first=await command("activate",{id,accountId,shop,termsVersion,consent:true,automation:true});
  expect(first.payment).toBeUndefined();
  expect(await command("previewPaymentQr",{bits},first)).toEqual({bits});
  expect((await command("sync")).payment).toBeUndefined();
  await hook(event("other","Menu"));
  const saved=await command("paymentQr",{...cfg,authority:first.authority},first);
  await expect(command("paymentQr",{...cfg,enabled:false,authority:first.authority},first)).rejects.toThrow("shop_changed");
  expect(saved.payment).toEqual({bits,note:cfg.note});
  expect((await command("sync",{slot:"west"})).payment).toBeUndefined();
  for(const text of ["2 cơm gà tự lấy","Chốt DH001-1"])expect((await hook(event("buyer",text))).status).toBe(200);
  for(const step of ["ready","delivered"]){
    const row=await command("sync"),o=row.orders[0];
    if(step==="delivered")bot.lose=lose;
    await command("step",{step,skipQr,id:o.id,authority:row.authority,orderAt:o.at,orderRevision:o.revision},row);
  }
  return {...test,command};
}
it("uploads one private PNG with the final message and no QR in the ledger or other shop",async()=>{
  const {command,bot}=await finish(false,false);
  await vi.waitFor(()=>expect(bot.sent.filter(x=>x.photo)).toHaveLength(1));
  const last=bot.sent.at(-1);
  expect(last.chat_id).toBe("room-buyer");
  expect(last.text).toContain("90.000 ₫");
  const {paymentCode}=await command("sync");
  expect(paymentCode).toMatch(/^[A-F0-9]{10}$/);
  expect(last.text).toContain("DH001 "+paymentCode+" Bep may");
  expect(Buffer.from(await last.photo.arrayBuffer())).toEqual(qrPng(bits));
  expect(JSON.stringify(await command("report",{period:"month"}))).not.toMatch(/Bep may|TESTONLY/);
  const s=await command("sync");
  const audit=await command("audit",{},s);
  expect(audit.turns.some(t=>t.answer.includes("Zalo đã nhận tin kèm QR"))).toBe(true);
  expect(JSON.stringify(audit)).not.toMatch(/TESTONLY|Bep may/);
  expect(JSON.stringify(audit)).not.toContain(bits);
  expect((await command("paymentQr",{enabled:false,consent:true},s)).payment).toBeUndefined();
});
it("can omit QR on one cash order while keeping it enabled",async()=>{
  const {command,bot}=await finish(true,false);
  await vi.waitFor(()=>expect(bot.sent.at(-1).text).toContain("hoàn tất"));
  expect(bot.sent.filter(x=>x.photo)).toHaveLength(0);
  expect((await command("sync")).payment.note).toBe(cfg.note);
});
it("holds ambiguous photo sends without retrying them",async()=>{
  const {command,bot}=await finish(false,true);
  await vi.waitFor(async()=>expect((await command("sync")).held?.orderId).toBe("DH001"));
  await command("sync");
  expect(bot.calls.filter(x=>x==="sendPhoto")).toHaveLength(1);
});
