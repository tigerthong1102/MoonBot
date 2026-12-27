import {it,expect,vi,afterEach,beforeEach} from "vitest";
import * as X from "xlsx";
import {shopFixture} from "./zalo-shop-fixture.mjs";
import {merchant,dongWords,slipItems} from "../../apps/ai-pilot/zalo-voucher.js";
import {orderReceipt} from "../../apps/ai-pilot/zalo-files-ui.js";
import {exportLedger} from "../../apps/ai-pilot/zalo-books.js";
import {exportXml} from "../../apps/ai-pilot/zalo-xml.js";
import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
let fixture;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{try{await fixture?.f.close();}finally{fixture=undefined;vi.unstubAllEnvs();}});
const seller={kind:"household",name:"Hộ kinh doanh Bếp Mẫu",address:"Số 1, đường Thử",tax:"0000000000",prefix:"HN01"};
it("uses owner API first, rejects stale terms and waits for customer permission before storing any order",async()=>{
  fixture=await shopFixture({token:undefined,qrAllowed:true});
  const {hook,rawEvent,bot,activate,command,call}=fixture;
  const c=await command("begin",{token:"17:synthetic-only"});
  expect(c.state).toBe("candidate");expect(bot.calls).not.toContain("request-login");
  expect((await call({action:"activate",id:c.id,accountId:c.accountId,consent:true,automation:true})).status).toBe(409);
  expect(bot.calls).not.toContain("setWebhook");
  const shop=await activate(c);
  expect(shop.authorization).toMatchObject({version:termsVersion,source:"bot-api"});
  const first=rawEvent("anon","2 cơm gà 444 Lê Riêng, Quận 1");
  await hook(first);await hook(first);
  expect((await command("sync")).orders).toEqual([]);
  expect(JSON.stringify(await command("audit",{},shop))).not.toContain("444 Lê Riêng");
  expect(bot.sent).toHaveLength(1);
  expect(bot.sent[0].text).toContain("Đồng ý");
  await hook(rawEvent("anon","Đồng ý"));
  await hook(rawEvent("anon","2 cơm gà tự lấy"));
  expect((await command("sync")).orders[0]).toMatchObject({phase:"quote",total:90000});
  await command("pause",{},await command("sync"));
  await hook(rawEvent("anon","Dừng bot"));
  const paused=await command("sync");
  expect(paused.messages).toEqual([]);
  expect(paused.orders[0].contactExpired).toBe(true);
  await command("reconnect",{consent:true},paused);
  const n=bot.sent.length;
  await hook(rawEvent("anon","Chốt DH001-1"));
  expect(bot.sent).toHaveLength(n);
  expect((await command("sync")).orders[0]).toMatchObject({contactExpired:true,address:""});
},60000);
it("cancels queued menu replies on withdrawal only for the requesting customer",async()=>{
  fixture=await shopFixture({limit:1});
  const {activate,hook,event,rawEvent,command}=fixture;
  await activate();
  for(const id of ["first","second","third"])await hook(event(id,"Menu"));
  expect((await command("sync")).queue.pending).toBe(2);
  await hook(rawEvent("second","Dừng bot"));
  expect((await command("sync")).queue.pending).toBe(1);
  await hook(rawEvent("third","Dừng bot"));
  expect((await command("sync")).queue.pending ?? 0).toBe(0);
},60000);
it("binds the original seller to the completed sale, and never includes a buyer from the conversation automatically",async()=>{
  fixture=await shopFixture();
  const {activate,command,event,hook}=fixture;
  const s=await activate();
  await command("seller",{consent:true,seller},s);
  for(const text of ["2 cơm gà tự lấy","Chốt DH001-1"])await hook(event("buyer",text));
  for(const step of ["ready","delivered"]){
    const r=await command("sync"),o=r.orders[0];
    await command("step",{step,id:o.id,authority:r.authority,orderAt:o.at,orderRevision:o.revision},r);
  }
  const changed=await command("seller",{consent:true,seller:{...seller,kind:"company",name:"Công ty thay thế"}},await command("sync"));
  const receipt=orderReceipt(changed,{...changed.orders[0],address:"Không xuất"});
  expect(receipt.slip).toMatchObject({number:"PBH-HN01-DH001",seller,words:"Chín mươi nghìn đồng",buyer:{name:""}});
  const xml=new TextDecoder().decode(exportXml(receipt));
  expect(xml).toContain("<amount>90000</amount>");
  expect(xml).not.toMatch(/Không xuất|Công ty thay thế|room-buyer/);
  expect(slipItems(receipt)[0][5]).toBe(90000);
  const sheet=X.read(exportLedger(X,receipt,"xlsx"),{type:"array"}).Sheets.Phieu;
  expect(X.utils.sheet_to_json(sheet,{header:1}).some(r=>r[5]===90000)).toBe(true);
  expect(JSON.stringify(await command("report",{period:"month"}))).not.toContain(seller.tax);
},60000);
it("spells VND precisely and never claims unsupported tax or payment status",()=>{
  for(const [n,s] of [[0,"Không đồng"],[115000,"Một trăm mười lăm nghìn đồng"],[1000001,"Một triệu không trăm lẻ một đồng"],[21000,"Hai mươi mốt nghìn đồng"],[72000,"Bảy mươi hai nghìn đồng"]])
    expect(dongWords(n)).toBe(s);
  expect(()=>dongWords(1.2)).toThrow();
  expect(()=>merchant({...seller,tax:"xxx"})).toThrow();
  const data=orderReceipt({slot:"main",seller:{...seller,kind:"company"}},{phase:"done",id:"DH009",fee:0,total:72000,items:[{name:"Xoài",unit:"kg",count:1.5,price:48000}]},{type:"delivery",buyer:{name:"Kho B"}});
  expect(data.slip.title).toBe("PHIẾU GIAO HÀNG");
  expect(slipItems(data)[0][5]).toBe(72000);
  expect(data.slip.signers).toContain("Người duyệt");
  expect(new TextDecoder().decode(exportLedger(X,data,"txt"))).toContain("Kho B");
  data.totals.goods=5;expect(()=>slipItems(data)).toThrow();
});

it("leaves the seller blank when the only name available belongs to the bot",()=>{
  const sale={phase:"done",id:"DH009",fee:0,total:72000,items:[{name:"Xoài",unit:"kg",count:1.5,price:48000}]};
  const slip=orderReceipt({slot:"main",name:"StartupBot"},sale);
  expect(slip.slip.seller.name).toBe("");
  expect(new TextDecoder().decode(exportXml(slip))).not.toMatch(/startupbot/i);
  expect(new TextDecoder().decode(exportLedger(X,slip,"txt"))).not.toMatch(/startupbot/i);
  const saved=orderReceipt({slot:"main",name:"StartupBot",seller},sale);
  expect(saved.slip.seller.name).toBe(seller.name);
  expect(saved.accounts[0].name).toBe(seller.name);
});

it("does not stamp an older completed order with a seller configured later",()=>{
  const order={phase:"done",completedAt:12345,id:"DH001",total:10000,fee:0,items:[{name:"Cacao",count:1,price:10000}]};
  const before=orderReceipt({slot:"main"},order);
  const after=orderReceipt({slot:"main",seller},order);
  expect(after.slip.number).toBe(before.slip.number);
  expect(after.slip.seller).toEqual(before.slip.seller);
});
