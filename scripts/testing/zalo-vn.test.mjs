import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import { it,expect,afterEach,beforeEach,vi } from "vitest";
import { shopFixture } from "./zalo-shop-fixture.mjs";
import { catalogFor,trades } from "./zalo-vn-scenarios.mjs";
import { confirmation,editOrder,newOrderBook,receiveOrder,stepOrder,settle,used } from "../../shared/zalo-orders.ts";
import { shiftReport } from "../../shared/zalo-shift.ts";

const message=(b,text,n=1,sender="qa")=>receiveOrder(b,{text,sender,customer:"Khách",id:String(n),at:n});
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(()=>vi.unstubAllEnvs());

for(const trade of trades) for (const pickup of [true,false]) it(trade[0]+(pickup?" · tự lấy":" · giao hàng"),()=>{
  const b=newOrderBook(catalogFor(trade));
  const o=message(b,trade[4]+(pickup?" tự lấy":" giao 12 Lê Lợi, Quận 1"));
  const fee=pickup?0:17000;
  expect(o).toMatchObject({phase:"quote",total:trade[5]+fee,fee,pickup});
  expect(o.question).toContain(trade[3]);
  message(b,confirmation(o),2);
  expect(stepOrder(b,o.id,o.revision,"ready")).toBe(true);
  expect(shiftReport(b).cod).toBe(pickup?0:trade[5]+fee);
  expect(stepOrder(b,o.id,o.revision,"delivered")).toBe(true);
  expect(settle(b,o,o.total-1)).toBe(false);
  expect(settle(b,o,o.total)).toBe(true);
  expect(settle(b,o,o.total)).toBe(false);
  expect(shiftReport(b)).toMatchObject({gross:trade[5]+fee,fees:fee,goods:trade[5],verified:trade[5]+fee,unsettled:0});
});

it.each([
  [5,"1,000kg xoài cát"],[5,"1,5 thùng xoài cát"],[5,"1/2 kg xoài cát"],[5,"0kg xoài cát"],
  [6,"-2kg cải thìa"],[8,"1 bao gạo ST25"],[10,"1 chai nước suối 500ml"],[11,"2 thùng bột giặt 3kg"],
  [12,"2 áo thun đen size S"],[13,"đổi 1 đôi giày trắng size 39"],[16,"1.5 quyển vở ô ly 96 trang"],
  [17,"100 tờ in A4 màu giảm 20%"],[19,"Giặt sấy khoảng 5kg"],[20,"Cáp USB C 15"],[21,"1 lọ kem dưỡng miễn phí"],
  [0,"2 suất cơm gà đã chuyển khoản"],[0,"Đặt lịch 3 giờ mai"],[2,"1 ly cà phê sữa đá ít ngọt"],
  [23,"2 lần thay dầu hẹn 9h"],[23,"giá thay dầu 50k nhé"],[26,"1 bộ quà tết 2027 đã cọc 100k"],
])("holds ambiguity in business %i · %s",(i,text)=>{
  const b=newOrderBook(catalogFor(trades[i]));
  const o=message(b,text+" tự lấy");
  expect(o.phase).toBe("review");
  expect(b.notes.some(n=>["customer","kitchen","driver"].includes(n.to))).toBe(false);
});

it("preserves exact stock, rejects fractional dong and never changes the amount after a mismatched unit",()=>{
  const cfg=catalogFor(trades[5]);
  cfg.products[0].limit=1;
  const b=newOrderBook(cfg);
  for(let i=1;i<=10;i++) {
    const o=message(b,"100g xoài cát tự lấy",1,"p"+i);
    expect(o.total).toBe(4800);
    message(b,confirmation(o),2,"p"+i);
    expect(o.phase).toBe("kitchen");
  }
  expect(used(b,"Xoài cát")).toBe(1);
  expect(message(b,"100g xoài cát tự lấy").phase).toBe("review");
  cfg.products[0].price=49999;
  expect(message(newOrderBook(cfg),"0,5 kg xoài cát tự lấy").phase).toBe("review");
});

it("calculates mixed quantity, delivery once, prepayment and COD from the verified catalog",()=>{
  const cfg=catalogFor(trades[5]);
  cfg.products.push(...catalogFor(trades[6]).products);
  const b=newOrderBook(cfg);
  const o=message(b,"1,5 kg xoài cát và 250g cải thìa giao 12 Lê Lợi");
  expect(o.total).toBe(98000);
  message(b,"Mình đã chuyển 30000",2);
  expect(o.paid).toBeUndefined();
  expect(editOrder(b,o.id,o.revision,o.items,o.address,false,"",98001)).toBe(false);
  expect(editOrder(b,o.id,o.revision,o.items,o.address,false,"",30000)).toBe(true);
  message(b,confirmation(o),3);
  expect(stepOrder(b,o.id,o.revision,"ready")).toBe(true);
  expect(shiftReport(b)).toMatchObject({advances:30000,cod:68000,verified:0});
  expect(stepOrder(b,o.id,o.revision,"delivered")).toBe(true);
  expect(shiftReport(b)).toMatchObject({verified:30000,unsettled:68000,gross:98000,goods:81000,fees:17000});
});

it("keeps customer, order, audit, receipts, agent and money scoped to two channels on one owner",async()=>{
  const {f,command,call,west,event,hook,bot,shop}=await shopFixture({label:"Bếp chính"},true);
  const run=(slot,action,params={},row)=>command(action,{slot,...params},row);
  const read=slot=>run(slot,"sync");
  const send=(target,text)=>hook(event("same",text),target.secret,target);
  try {
    const initial=await command("overview");
    expect(initial.accounts.map(a=>a.assistant)).toEqual(["ken","ken"]);
    for(const slot of ["main","west"]) {
      const {id,accountId}=await run(slot,"begin");
      await run(slot,"activate",{id,accountId,termsVersion,consent:true,automation:true});
    }
    await send(bot,"2 cơm gà tự lấy");
    await send(west,"1 cơm chay giao 12 Lê Lợi");
    await send(bot,"Chốt DH001-1");
    await send(west,"Chốt DH001-1");
    const first=await read("main"),second=await read("west");
    expect(first.orders[0].total).toBe(90000);
    expect(second.orders[0].total).toBe(50000);
    expect(first.thread).not.toBe(second.thread);
    await expect(run("west","pause",{},first)).rejects.toThrow("shop_changed");
    await expect(run("main","audit",{},second)).rejects.toThrow("not_found");
    expect((await call({action:"pause",thread:first.thread,revision:first.revision})).status).toBe(404);
    const mainAudit=await run("main","audit",{},first);
    expect(JSON.stringify(mainAudit)).not.toContain("Lê Lợi");
    expect(mainAudit.receipts.every(r=>r.receipt && r.status==="sent")).toBe(true);
    for (const slot of ["main","west"]) {
      for (const step of ["ready","delivered"]) {
        const r=await read(slot);
        await run(slot,"step",{step,id:"DH001",orderRevision:r.orders[0].revision},r);
      }
    }
    const done=await read("main");
    const paid=await run("main","payment",{amount:90000,id:"DH001",orderRevision:done.orders[0].revision,consent:true},done);
    const totals={gross:140000,goods:125000,fees:15000,verified:90000,unsettled:50000,finished:2};
    expect((await command("overview")).totals).toMatchObject(totals);
    await run("main","newShift",{consent:true,shop},paid);
    const westRow=await read("west");
    await run("west","assign",{assistant:"marketing",consent:true},westRow);
    await send(west,"2 cơm gà tự lấy");
    expect((await read("west")).orders[0].phase).toBe("review");
    expect((await read("main")).assistant).toBe("ken");
    await f.reopen();
    const hub=await command("overview");
    expect(hub.totals).toMatchObject(totals);
    const report=await command("report");
    expect(report.totals).toMatchObject(totals);
    expect(report.accounts[0].orders).toMatchObject([{id:"DH001",phase:"done",total:90000,items:[{name:"Cơm gà",count:2}]}]);
    expect(report.accounts[0].orders[0].shift).not.toBe("Ca hiện tại");
    expect(JSON.stringify(report)).not.toMatch(/room-|Lê Lợi|avatar|sender|instruction/);
    expect(hub.accounts.map(a=>a.assistant)).toEqual(["ken","marketing"]);
    expect(f.generations).toHaveLength(0);
  } finally {await f.close();}
},60000);
