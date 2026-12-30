import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {serviceAnswer} from "../../shared/zalo-orders.ts";
import {catalogPage} from "../../shared/zalo-spoken.ts";
import {shopFixture} from "./zalo-shop-fixture.mjs";

let fixture;
const products=Array.from({length:50},(_,i)=>({
  name:"Sản phẩm S"+String(i).padStart(2,"0")+" phiên bản thử nghiệm đặc biệt",price:99000+i,limit:10,
}));
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{
  try {await fixture?.f.close();} finally {fixture=undefined;vi.unstubAllEnvs();vi.restoreAllMocks();}
});

it.each([false,true])("keeps whole price lines on either side of the page limit, English %s",english=>{
  const first="A".repeat(1700),last="B".repeat(47);
  const exact=catalogPage([first,last],1,english);
  expect(exact.startsWith(first+" · "+last+". ")).toBe(true);
  const lines=[first,last+"₫"];
  expect(catalogPage(lines,1,english)).toContain("1/2\n"+first+". ");
  expect(catalogPage(lines,2,english)).toContain("2/2\n"+last+"₫. ");
});

it("holds an oversized answer without sending an automatic message in manual mode",async()=>{
  const items=products.slice(0,42).map((p,i)=>({...p,name:"Sản phẩm S"+i+" phiên bản đặc biệt loại mới",limit:1}));
  fixture=await shopFixture({shop:{products:items,fee:0}});
  const {event,hook,activate,bot,command,f}=fixture;
  f.settings.zaloInboxDesk="manual";
  await f.reopen();
  await activate();
  const text="Giá "+items.map(p=>"2 "+p.name).join(", ");
  expect(text.length).toBeLessThan(2000);
  const response=serviceAnswer({orders:[],shop:{products:items,fee:0}},text);
  expect(response.length).toBeGreaterThan(2000);
  expect((await hook(event("buyer",text))).status).toBe(200);
  const s=await command("sync");
  expect(s.tickets).toMatchObject([{state:"open",topic:"price"}]);
  expect(s.orders).toHaveLength(0);
  expect(bot.sent).toHaveLength(0);
  expect(f.generations).toHaveLength(0);
});

it("returns a single bounded page per request, even during an order, without losing SKUs",async()=>{
  fixture=await shopFixture({shop:{products,fee:0}});
  const {event,hook,activate,bot,command,f}=fixture;
  await activate();
  for(const text of ["Xin chào","Bang gia trang 2","Hello","Price list page 2"]){
    expect((await hook(event("buyer",text))).status).toBe(200);
  }
  expect(bot.sent).toHaveLength(4);
  const replies=bot.sent.map(r=>r.text);
  for(const text of replies)expect(text.length).toBeLessThanOrEqual(2000);
  expect(replies[0]).toContain("Bảng giá trang 2");
  expect(replies[2]).toContain("Price list page 2");
  expect(replies[3]).not.toContain("Gửi số lượng");
  for(const offset of [0,2]){
    const pair=replies.slice(offset,offset+2).join("\n");
    for(const item of products)expect(pair.split(item.name)).toHaveLength(2);
  }
  expect((await command("sync")).orders).toHaveLength(0);
  const active={shop:{products},orders:[{phase:"kitchen",items:[{name:products[0].name,count:10}]}]};
  expect(serviceAnswer(active,"Bảng giá")).not.toContain(products[0].name);
  expect(serviceAnswer(active,"Bảng giá trang 99")).toContain(products[49].name);
  expect(f.generations).toHaveLength(0);
});

it("saves Zalo sends for another customer without coalescing their order or a different question",async()=>{
  fixture=await shopFixture({limit:3});
  const {event,hook,activate,bot,command}=fixture;
  await activate();
  for(const text of ["Giá cơm gà?","gia com ga","giá cơm gà?","giá cơm chay?"]){
    expect((await hook(event("one",text))).status).toBe(200);
  }
  await hook(event("two","1 cơm gà tự lấy"));
  expect(bot.sent.map(r=>r.chat_id)).toEqual(["room-one","room-one","room-two"]);
  expect(bot.sent[1].text).toContain("35.000");
  expect(bot.sent[2].text).toContain("Chốt DH001");
  expect((await command("sync")).queue).toEqual({sent:3});
});

it("does not silence another buyer, a different shop, or the next request after the window",async()=>{
  const realNow=Date.now;
  let elapsed=0;
  vi.spyOn(Date,"now").mockImplementation(()=>realNow()+elapsed);
  fixture=await shopFixture({},true);
  fixture.f.settings.zaloInboxDesk=true;await fixture.f.reopen();
  const {event,hook,bot,west,command}=fixture;
  for(const slot of ["main","west"]){
    const {id,accountId}=await command("begin",{slot});
    await command("activate",{slot,id,accountId,termsVersion,consent:true,automation:true,shop:fixture.shop});
  }
  for(const customer of ["one","two","two"])await hook(event(customer,"Phí giao?"));
  await hook(event("one","Phí giao?"),west.secret,west);
  expect(bot.sent).toHaveLength(2);
  expect(west.sent).toHaveLength(1);
  elapsed=11000;
  await hook(event("two","Phí giao?"));
  expect(bot.sent).toHaveLength(3);
});
