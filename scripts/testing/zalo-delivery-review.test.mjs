import {mobileZaloConnection} from "../../apps/ai-pilot/mobile-zalo-connection.mjs";
import { it,expect,beforeEach,afterEach,vi } from "vitest";
import { shopFixture } from "./zalo-shop-fixture.mjs";

let fixture;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{try {await fixture?.f.close();} finally {fixture=undefined;vi.unstubAllEnvs();}});
async function open(cfg) {fixture=await shopFixture(cfg);return fixture;}

async function linkRole(role) {
  const {command,hook,event}=fixture;
  const invite=await command("invite",{role},await command("sync"));
  await hook(event(role,invite.code));
  return command("approveRole",{role,consent:true},await command("sync"));
}

it("stops outstanding COD instructions and only releases stock after the owner verifies the driver stopped",async()=>{
  const {activate,command,hook,event,bot,f}=await open();
  await activate();await linkRole("driver");await linkRole("kitchen");
  const send=(id,text)=>hook(event(id,text));
  await send("one","1 cơm gà giao 23 Lê Lợi");
  await send("one","Chốt DH001-1");
  await send("kitchen","Xong DH001");
  const driver=()=>bot.sent.filter(m=>m.chat_id==="room-driver").map(m=>m.text);
  expect(driver().at(-1)).toContain("Thu hộ 60.000");
  const stop=event("one","hủy đơn");
  await Promise.all([hook(stop),hook(stop)]);
  expect(driver()).toHaveLength(2);
  expect(driver().at(-1)).toContain("Tạm dừng DH001");
  expect(driver().at(-1)).not.toContain("Lê Lợi");
  await send("driver","Đang giao DH001");
  await f.reopen();
  const state=await command("sync"),o=state.orders[0];
  expect(o.phase).toBe("shipping");
  expect(o.hold).toBeTruthy();
  expect(o.dispatched).not.toBe(true);
  const input={id:o.id,orderRevision:o.revision,step:"cancel",consent:true};
  await expect(command("step",input,state)).rejects.toThrow("shop_changed");
  await command("step",{...input,stopped:true},state);
  expect(driver().at(-1)).toContain("Đã hủy DH001");
  expect(driver().at(-1)).not.toContain("Lê Lợi");
  await send("driver","Đã giao DH001");
  expect((await command("sync")).orders[0].phase).toBe("cancelled");
  expect((await command("report",{period:"all"})).totals).toMatchObject({gross:0,unsettled:0,cod:0});
  expect((await command("newShift",{shop:fixture.shop,consent:true},await command("sync"))).orders).toHaveLength(0);
});

it("resumes one delivery after review but blocks cancellation once the driver has left",async()=>{
  const {activate,command,hook,event,bot}=await open();
  await activate();await linkRole("driver");await linkRole("kitchen");
  for(const [id,text] of [["one","1 cơm gà giao 23 Lê Lợi"],["one","Chốt DH001-1"],
    ["kitchen","Xong DH001"],["one","mình chuyển đầy đủ rồi"],["one","mình chuyển rồi"]])await hook(event(id,text));
  const driver=()=>bot.sent.filter(m=>m.chat_id==="room-driver").map(m=>m.text);
  const act=async(action,opts)=>{
    const row=await command("sync"),o=row.orders[0];
    return command(action,{id:o.id,orderRevision:o.revision,consent:true,...opts},row);
  };
  expect(driver()).toHaveLength(2);
  await act("payment",{amount:60000});
  expect(driver()).toHaveLength(2);
  await act("step",{step:"resume"});
  expect(driver()).toHaveLength(3);
  expect(driver().at(-1)).toContain("Đã trả đủ");
  await hook(event("driver","Đang giao DH001"));
  expect((await command("sync")).orders[0].dispatched).toBe(true);
  await expect(act("step",{step:"cancel",stopped:true})).rejects.toThrow("shop_changed");
});

it("still requires a return check after resuming a failed delivery with no dispatch message",async()=>{
  const {activate,command,hook,event}=await open();
  await activate();await linkRole("driver");await linkRole("kitchen");
  for(const [role,text] of [["one","1 cơm gà giao 23 Lê Lợi"],["one","Chốt DH001-1"],
    ["kitchen","Xong DH001"],["driver","Giao thất bại DH001"]])await hook(event(role,text));
  const row=await command("sync");
  const resumed=await command("step",{id:"DH001",step:"resume",orderRevision:row.orders[0].revision,consent:true},row);
  const input={id:"DH001",step:"cancel",orderRevision:resumed.orders[0].revision,consent:true,stopped:true};
  await expect(command("step",input,resumed)).rejects.toThrow("shop_changed");
  await hook(event("driver","Khách không nhận DH001"));
  expect((await command("sync")).orders[0].hold).toBeTruthy();
});

it("requires an owner to verify returned stock after a driver reports a refusal",async()=>{
  const {activate,command,hook,event,bot,f}=await open();
  await activate();await linkRole("driver");await linkRole("kitchen");
  const say=(who,text)=>hook(event(who,text));
  await say("one","1 cơm gà giao 23 Lê Lợi");
  await say("one","Chốt DH001-1");
  await say("kitchen","Xong DH001");
  await say("driver","Đang giao DH001");
  await say("kitchen","Khách không nhận DH001");
  expect((await command("sync")).orders[0].hold).toBeFalsy();
  const failed=event("driver","Khách không nhận DH001");
  await Promise.all([hook(failed),hook(failed)]);
  await say("driver","Đã giao DH001");
  await f.reopen();
  const row=await command("sync"),o=row.orders[0];
  expect(o).toMatchObject({phase:"shipping",dispatched:true,deliveryFailed:true});
  expect(o.hold).toContain("giao không thành công");
  expect((await command("attention")).id).toBe(o.id);
  expect((await command("report",{period:"all"})).totals).toMatchObject({gross:0,received:0,refund:0});
  const input={binding:"b".repeat(64),slot:row.slot,thread:row.thread,revision:row.revision,authority:row.authority,
    action:"step",step:"cancel",orderAt:o.at,orderRevision:o.revision,id:o.id,consent:true,stopped:true};
  const mobile=extra=>mobileZaloConnection({...input,...extra},async({binding,...body})=>{
    expect(binding).toBe(input.binding);
    const response=await fixture.call(body);
    if(!response.ok)throw Error((await response.json()).error.code);
    return response.json();
  });
  expect((await mobile({action:"desk",revision:undefined})).desk.orders[0].deliveryFailed).toBe(true);
  await expect(mobile({stopped:false})).rejects.toThrow("invalid_request");
  await expect(mobile({})).rejects.toThrow("shop_changed");
  await expect(mobile({restocked:true,orderAt:o.at+1})).rejects.toThrow("shop_changed");
  expect((await mobile({restocked:true})).desk.orders[0].phase).toBe("cancelled");
  await expect(mobile({restocked:true})).rejects.toThrow("shop_changed");
  expect(bot.sent.filter(x=>x.chat_id==="room-driver" && x.text.includes("Tạm dừng"))).toHaveLength(1);
  expect(bot.sent.filter(x=>x.chat_id==="room-one" && x.text.includes("Đã hủy"))).toHaveLength(1);
});

it.each(["retry","loss"])("lets the owner resolve a failed delivery on mobile exactly once (%s)",async mode=>{
  const {activate,command,hook,event,bot,f}=await open();
  await activate();await linkRole("driver");await linkRole("kitchen");
  const initial=await command("sync");
  await command("inventory",{operation:"enable",consent:true,authority:initial.authority},initial);
  for(const [role,text] of [["one","2 cơm gà giao 23 Lê Lợi"],["one","Chốt DH001-1"],
    ["kitchen","Xong DH001"],["driver","Đang giao DH001"],["driver","Giao thất bại DH001"]])await hook(event(role,text));
  await f.reopen();
  if(mode==="retry"){
    await hook(event("one","giao lai di shop"));
    await hook(event("one","Em nghe máy rồi, giao lại giúp mình"));
  }
  const row=await command("sync"),o=row.orders[0];
  expect(row.inventory.rows[0]).toMatchObject({available:158,onHand:160,held:2});
  const input={binding:"b".repeat(64),slot:row.slot,thread:row.thread,revision:row.revision,authority:row.authority,
    action:"step",orderAt:o.at,orderRevision:o.revision,id:o.id,consent:true};
  const mobile=extra=>mobileZaloConnection({...input,...extra},async({binding,...body})=>{
    expect(binding).toBe(input.binding);
    const response=await fixture.call(body);
    if(!response.ok)throw Error((await response.json()).error.code);
    return response.json();
  });
  expect((await mobile({action:"desk",revision:undefined})).desk.orders[0]).toMatchObject({canRetryDelivery:true,canWriteOff:true});
  const loss={step:"cancel",stopped:true,writeOff:true};
  await expect(mobile({...loss,restocked:true})).rejects.toThrow("invalid_request");
  await expect(mobile({...loss,orderAt:o.at+1})).rejects.toThrow("shop_changed");
  await expect(mobile({step:"resume"})).rejects.toThrow("invalid_request");
  const choice=mode==="loss"?loss:{step:"resume",retryDelivery:true};
  const after=(await mobile(choice)).desk.orders[0];
  await expect(mobile(choice)).rejects.toThrow("shop_changed");
  await f.reopen();
  const checked=await command("sync"),moves=checked.inventory.entries.filter(t=>t.type==="out");
  expect(checked.inventory.rows[0]).toMatchObject({available:158,held:mode==="loss"?0:2,onHand:mode==="loss"?158:160,sold:0});
  expect((await command("report",{period:"all"})).totals).toMatchObject({gross:0,received:0,refund:0});
  if(mode==="loss"){
    expect(after).toMatchObject({phase:"cancelled",writtenOff:true});
    expect(moves).toMatchObject([{order:"DH001",lines:[{count:-2}]}]);
  }else{
    expect(after).toMatchObject({phase:"shipping",hold:false,driverDelivery:"pending"});
    expect((await mobile({action:"desk",revision:undefined})).desk.orders[0].driverDelivery).toBeUndefined();
    expect(moves).toHaveLength(0);
    expect(bot.sent.filter(m=>m.chat_id==="room-driver" && m.text.includes("Tiếp tục DH001"))).toHaveLength(1);
    await hook(event("driver","Đã giao DH001"));
    expect((await command("sync")).inventory.rows[0]).toMatchObject({available:158,onHand:158,sold:2,held:0});
  }
});

async function queuedRedelivery(dispatched=true){
  const {activate,command,hook,event,f}=await open();
  let now=Date.now();
  f.settings.zaloShop.clock=()=>now;
  await f.reopen();
  await activate();await linkRole("driver");await linkRole("kitchen");
  for(const [role,text] of [["one","1 cơm gà giao 23 Lê Lợi"],["one","Chốt DH001-1"],
    ["kitchen","Xong DH001"]])await hook(event(role,text));
  if(dispatched)await hook(event("driver","Đang giao DH001"));
  await hook(event("driver","Giao thất bại DH001"));
  const step=async (step,fields={})=>{
    const row=await command("sync"),o=row.orders.find(o=>o.id==="DH001");
    return command("step",{step,id:o.id,orderAt:o.at,orderRevision:o.revision,authority:row.authority,consent:true,...fields},row);
  };
  return {step,advance(minutes){now+=minutes*60000;return now;}};
}

it("keeps the kitchen paused until the owner resolves a lost stop receipt",async()=>{
  const {activate,command,hook,event,bot,f}=await open();
  await activate();await linkRole("kitchen");
  await hook(event("one","1 cơm gà giao 23 Lê Lợi"));
  await hook(event("one","Chốt DH001-1"));
  bot.lose=true;
  await hook(event("one","Hủy đơn"));
  bot.lose=false;
  const pending=await command("sync"),o=pending.orders[0];
  expect(pending.held).toMatchObject({role:"kitchen",orderId:o.id});
  expect(o).toMatchObject({phase:"kitchen",kitchenPaused:true,canResume:false});
  const resume={id:o.id,orderAt:o.at,orderRevision:o.revision,authority:pending.authority,step:"resume",consent:true};
  await expect(command("step",resume,pending)).rejects.toThrow("shop_changed");
  await expect(command("destination",{id:o.id,orderRevision:o.revision,address:"12 Lê Lợi"},pending)).rejects.toThrow("shop_changed");
  await command("resolve",{consent:true,id:pending.held.id,verdict:"cancel"},await command("sync"));
  await f.reopen();
  const reviewed=await command("sync");
  expect(reviewed.orders[0]).toMatchObject({phase:"kitchen",kitchenPaused:true,hold:o.hold,canResume:true});
  const instructions=()=>bot.sent.filter(m=>m.chat_id==="room-kitchen").map(m=>m.text);
  expect(instructions().at(-1)).toContain("Tạm dừng DH001");
  await command("step",{...resume,orderRevision:reviewed.orders[0].revision},reviewed);
  await vi.waitFor(()=>expect(instructions().filter(text=>text.startsWith("Tiếp tục DH001"))).toHaveLength(1));
  await hook(event("kitchen","Xong DH001"));
  expect((await command("sync")).orders[0].phase).toBe("shipping");
});

it.each(["privacy","remove"])("keeps failed delivery on hold when a retry cannot reach the driver (%s)",async mode=>{
  const {step}=await queuedRedelivery();
  const {command,hook,rawEvent,bot,f}=fixture;
  if(mode==="privacy")await hook(rawEvent("one","Dừng bot"));
  else await command("removeRole",{role:"driver",consent:true},await command("sync"));
  const before=(await command("sync")).orders[0];
  expect(before).toMatchObject({phase:"shipping",deliveryFailed:true,driverPaused:true,dispatched:true,canResume:false});
  if(mode==="privacy")expect(before).toMatchObject({contactExpired:true,address:""});
  await expect(step("resume")).rejects.toThrow("shop_changed");
  await expect(step("resume",{retryDelivery:true})).rejects.toThrow("shop_changed");
  await f.reopen();
  expect((await command("sync")).orders[0]).toEqual(before);
  expect((await command("report",{period:"all"})).totals.cod).toBe(0);
  expect(bot.sent.some(m=>m.chat_id==="room-driver" && m.text.startsWith("Tiếp tục DH001"))).toBe(false);
  const returned=await step("cancel",{stopped:true,restocked:true});
  expect(returned.orders[0].phase).toBe("cancelled");
});

it("blocks resume behind a lost stop receipt even after the previous retry arrived",async()=>{
  const {step}=await queuedRedelivery();
  const {command,hook,event,rawEvent,bot,f}=fixture;
  await step("resume",{retryDelivery:true});
  await vi.waitFor(()=>expect(bot.sent.at(-1).text).toContain("Tiếp tục DH001"));
  bot.lose=true;
  await hook(rawEvent("one","Hủy đơn"));
  await f.reopen();
  const held=await command("sync");
  expect(held.held).toMatchObject({orderId:"DH001",role:"driver"});
  await expect(step("resume")).rejects.toThrow("shop_changed");
  bot.lose=false;
  await hook(event("driver","Khách không nhận DH001"));
  const failed=await command("sync");
  await command("resolve",{consent:true,id:held.held.id,verdict:"cancel"},failed);
  expect((await command("sync")).orders[0]).toMatchObject({phase:"shipping",deliveryFailed:true,driverPaused:true});
  expect((await command("report",{period:"all"})).totals.cod).toBe(0);
  expect(bot.sent.filter(m=>m.text.includes("Tiếp tục DH001"))).toHaveLength(1);
});

it.each(["assigned","replacement","new assignment"])("checks the latest driver handoff after an unsent stop expires (%s)",async mode=>{
  const {activate,command,hook,event,rawEvent,bot,f}=await open();
  let now=Date.now();
  f.settings.zaloShop.clock=()=>now;
  await f.reopen();
  await activate();await linkRole("driver");await linkRole("kitchen");
  for(const [role,text] of [["one","1 cơm gà giao 23 Lê Lợi"],["one","Chốt DH001-1"],
    ["kitchen","Xong DH001"],["driver","Đang giao DH001"]])await hook(event(role,text));
  const cfg=f.settings.zaloShop.shops[0],limit=cfg.limit;
  cfg.limit=(await command("sync")).used;
  await f.reopen();
  await hook(event("one","Hủy đơn"));
  if(mode==="new assignment"){
    const held=await command("sync");
    await command("step",{id:"DH001",step:"resume",orderRevision:held.orders[0].revision,consent:true},held);
    await hook(event("one","Thôi, ngừng giao giúp mình"));
  }
  const stop=()=>f.ledger.db.prepare("SELECT status,length(content) bytes,receipt,contact,expires,expiredDriverStop FROM zalo_shop_outbox "+
    "WHERE role='driver' AND orderId='DH001' ORDER BY rowid DESC LIMIT 1").get();
  expect(stop().status).toBe("pending");
  expect((await command("sync")).orders[0]).toMatchObject({driverPaused:true,dispatched:true});
  now+=16*60000;
  cfg.limit=limit;
  await f.reopen();
  await hook(event("other","Menu",{date:now}));
  expect(stop()).toEqual({status:"cancelled",bytes:0,receipt:null,contact:null,expires:null,
    expiredDriverStop:mode==="new assignment"?null:1});
  await f.reopen();
  if(mode==="replacement"){
    await command("removeRole",{role:"driver",consent:true},await command("sync"));
    const invite=await command("invite",{role:"driver"},await command("sync"));
    await hook(rawEvent("replacement",invite.code,{date:++now}));
    await command("approveRole",{role:"driver",consent:true},await command("sync"));
  }
  const before=await command("sync");
  expect(before.orders[0].deliveryFailed).not.toBe(true);
  const failure=rawEvent(mode==="replacement"?"replacement":"driver","Failed DH001",{date:++now});
  await hook(failure);await hook(failure);
  const after=await command("sync"),order=after.orders[0];
  expect(order.hold).toBe(before.orders[0].hold);
  expect(!!order.deliveryFailed).toBe(mode==="assigned");
  expect(order.revision).toBe(before.orders[0].revision+(mode==="assigned"?1:0));
  expect(bot.sent.filter(m=>m.chat_id==="room-driver")).toHaveLength(1);
  if(mode==="assigned"){
    const cancel={step:"cancel",id:order.id,orderRevision:order.revision,consent:true,stopped:true};
    await expect(command("step",cancel,after)).rejects.toThrow("shop_changed");
    expect((await command("step",{...cancel,restocked:true},after)).orders[0].phase).toBe("cancelled");
  }
});

it("keeps a later dispatch and COD when an earlier unsent retry expires",async()=>{
  const {step,advance}=await queuedRedelivery(false);
  const {command,f,hook,event,bot}=fixture;
  const shop=f.settings.zaloShop.shops[0],limit=shop.limit;
  shop.limit=(await command("sync")).used;
  await f.reopen();
  const queued=await step("resume",{retryDelivery:true});
  expect(queued.queue.pending).toBeGreaterThan(0);
  const dispatched=await step("dispatch");
  expect(dispatched.orders[0].dispatched).toBe(true);
  const date=advance(16);
  shop.limit=limit;
  await f.reopen();
  await hook(event("other","Menu",{date}));
  const current=await command("sync"),o=current.orders[0];
  expect(o.dispatched).toBe(true);
  expect(o.deliveryFailed).not.toBe(true);
  expect(o.hold).toBeFalsy();
  expect((await command("report",{period:"all"})).totals.cod).toBe(60000);
  await expect(step("cancel",{stopped:true,writeOff:true})).rejects.toThrow("shop_changed");
  expect(bot.sent.filter(m=>m.text.includes("Tiếp tục DH001"))).toHaveLength(0);
});

it.each([false,true])("refreshes delivery status after a blocked retry, expired=%s",async expired=>{
  const {step,advance}=await queuedRedelivery();
  const {command,hook,event,rawEvent,bot}=fixture;
  bot.lose=true;
  await hook(event("other","Menu"));
  const held=await command("sync");
  expect(held.held.role).toBe("customer");
  bot.lose=false;
  await step("resume",{retryDelivery:true});
  const date=advance(14);
  await hook(rawEvent("one","Đơn tới đâu rồi?",{date}));
  const waiting=await command("sync");
  expect(waiting.queue.pending).toBe(2);
  const offset=bot.sent.length;
  const release=advance(expired?2:0);
  await command("resolve",{consent:true,id:held.held.id,verdict:"received"},waiting);
  await vi.waitFor(async()=>{
    const {queue}=await command("sync");
    expect((queue.pending??0)+(queue.sending??0)).toBe(0);
  });
  const sent=bot.sent.slice(offset);
  if(expired){
    expect((await command("sync")).orders[0].driverPaused).toBe(true);
    expect(sent).toHaveLength(0);
    await hook(rawEvent("one","Đơn tới đâu rồi?",{date:release+1}));
    expect(bot.sent.at(-1).text).toContain("đang được cửa hàng kiểm tra");
  }else{
    expect(sent.map(m=>m.chat_id)).toEqual(["room-driver","room-one"]);
    expect(sent[1].text).toContain("Đang trên đường giao");
  }
});

it.each(["cancel","privacy","pause","remove","expiry"])("recovers an unsent retry after %s",async mode=>{
  const {activate,command,hook,event,rawEvent,bot,f}=await open();
  let now=Date.now();
  f.settings.zaloShop.clock=()=>now;
  await f.reopen();
  await activate();await linkRole("driver");await linkRole("kitchen");
  for(const [role,text] of [["one","1 cơm gà giao 23 Lê Lợi"],["one","Chốt DH001-1"],
    ["kitchen","Xong DH001"],["driver","Đang giao DH001"],["driver","Giao thất bại DH001"]])await hook(event(role,text));
  const prior=await command("sync"),first=prior.orders[0];
  expect(first.deliveryFailed).toBe(true);
  const shop=f.settings.zaloShop.shops[0],limit=shop.limit;
  shop.limit=prior.used;
  await f.reopen();
  const queued=await command("step",{id:first.id,step:"resume",retryDelivery:true,consent:true,
    authority:prior.authority,orderAt:first.at,orderRevision:first.revision},prior);
  expect(queued.queue.pending).toBeGreaterThan(0);
  if(mode==="cancel" || mode==="privacy")await hook(rawEvent("one",mode==="cancel"?"Hủy đơn giúp mình luôn nhé":"Dừng bot"));
  if(mode==="remove")await command("removeRole",{role:"driver",consent:true},queued);
  if(mode==="pause")await command("reconnect",{consent:true},await command("pause",{},queued));
  if(mode==="expiry")now+=16*60000;
  shop.limit=limit;
  await f.reopen();
  await hook(event("other","Menu"));
  const current=await command("sync"),order=current.orders[0];
  expect(bot.sent.filter(m=>m.chat_id==="room-driver" && m.text.includes("Tiếp tục DH001"))).toHaveLength(0);
  expect(order).toMatchObject({deliveryFailed:true,driverPaused:true,phase:"shipping",dispatched:true});
  if(mode==="privacy")expect(order).toMatchObject({contactExpired:true,address:""});
  const params={id:order.id,orderAt:order.at,orderRevision:order.revision,authority:current.authority,consent:true,step:"cancel",stopped:true};
  await expect(command("step",params,current)).rejects.toThrow("shop_changed");
  const loss=mode==="remove"||mode==="privacy";
  const final=await command("step",{...params,restocked:!loss,writeOff:loss},current);
  expect(final.orders[0].phase).toBe("cancelled");
  expect(!!final.orders[0].writtenOff).toBe(loss);
});

it("does not queue a retry behind a stop notice awaiting verification",async()=>{
  const {activate,command,hook,event,bot}=await open();
  await activate();await linkRole("driver");await linkRole("kitchen");
  for(const [role,text] of [["one","1 cơm gà giao 23 Lê Lợi"],["one","Chốt DH001-1"],
    ["kitchen","Xong DH001"],["driver","Đang giao DH001"]])await hook(event(role,text));
  bot.lose=true;
  await hook(event("driver","Giao thất bại DH001"));
  const held=await command("sync"),o=held.orders[0];
  const retry={id:o.id,step:"resume",retryDelivery:true,consent:true,authority:held.authority,orderAt:o.at,orderRevision:o.revision};
  await expect(command("step",retry,held)).rejects.toThrow("shop_changed");
  bot.lose=false;
  const reviewed=await command("resolve",{consent:true,id:held.held.id,verdict:"cancel"},held);
  expect(reviewed.orders[0]).toMatchObject({deliveryFailed:true,driverPaused:true,revision:o.revision,hold:o.hold});
  await command("step",retry,reviewed);
  await hook(event("driver","Đã giao DH001"));
  expect((await command("sync")).orders[0].phase).toBe("done");
  expect(bot.sent.filter(m=>m.chat_id==="room-driver" && m.text.includes("Tiếp tục DH001"))).toHaveLength(1);
});

it.each(["received","retry","return","loss","payment"])("reconciles an unconfirmed driver retry after dispatch without resending it (%s)",async mode=>{
  const {activate,command,hook,event,bot,f}=await open();
  await activate();await linkRole("driver");await linkRole("kitchen");
  for(const [role,text] of [["one","1 cơm gà giao 23 Lê Lợi"],["one","Chốt DH001-1"],
    ["kitchen","Xong DH001"],["driver","Đang giao DH001"],["driver","Giao thất bại DH001"]])await hook(event(role,text));
  const row=await command("sync"),o=row.orders[0];
  const target={binding:"c".repeat(64),slot:row.slot,thread:row.thread};
  const mobile=extra=>mobileZaloConnection({...target,...extra},async({binding,...body})=>{
    expect(binding).toBe(target.binding);
    const response=await fixture.call(body);
    expect(response.ok).toBe(true);
    return response.json();
  });
  bot.lose=true;
  const retry=await mobile({action:"step",step:"resume",retryDelivery:true,consent:true,authority:row.authority,
    revision:row.revision,id:o.id,orderAt:o.at,orderRevision:o.revision});
  expect(retry.desk.orders[0]).toMatchObject({dispatched:true,hold:false,driverDelivery:"pending"});
  await f.reopen();
  const next=await mobile({action:"desk"});
  expect(next.desk.orders[0]).toMatchObject({dispatched:true,hold:false,driverDelivery:"unknown"});
  const held=await command("sync");
  expect(held.held).toMatchObject({role:"driver",orderId:o.id});
  const attempts=()=>bot.sent.filter(m=>m.chat_id==="room-driver" && m.text.includes("Tiếp tục DH001"));
  bot.lose=false;
  if(mode==="payment")await hook(event("one","Em chuyển khoản 60k rồi"));
  const resolve={consent:true,id:held.held.id,verdict:mode==="received"?"received":"cancel"};
  await command("resolve",resolve,await command("sync"));
  await f.reopen();
  const current=await command("sync"),order=current.orders[0];
  await expect(command("resolve",resolve,current)).rejects.toThrow("shop_changed");
  const desk=(await mobile({action:"desk"})).desk.orders[0];
  expect(attempts()).toHaveLength(1);
  if(mode==="received"){
    expect(desk.hold).toBe(false);
    expect(desk.canRetryDelivery).not.toBe(true);
    expect(desk.canWriteOff).not.toBe(true);
    await hook(event("driver","Đã giao DH001"));
    expect((await command("sync")).orders[0].phase).toBe("done");
    return;
  }
  expect(desk).toMatchObject({driverDelivery:"cancelled",hold:true,deliveryFailed:true,canWriteOff:true});
  expect(order).toMatchObject({dispatched:true,driverPaused:true,phase:"shipping"});
  await hook(event("driver","Đã giao DH001"));
  expect((await command("sync")).orders[0]).toEqual(order);
  const params={id:o.id,orderAt:order.at,orderRevision:order.revision,authority:current.authority,consent:true};
  const again={...params,step:"resume",retryDelivery:true};
  if(mode==="payment"){
    expect(desk.paymentReview).toBe(true);
    expect(desk.canRetryDelivery).not.toBe(true);
    await expect(command("step",again,current)).rejects.toThrow("shop_changed");
    return;
  }
  expect(desk.canRetryDelivery).toBe(true);
  await expect(command("step",{...params,step:"cancel",stopped:true},current)).rejects.toThrow("shop_changed");
  const action=mode==="retry"?again:{...params,step:"cancel",stopped:true,restocked:mode==="return",writeOff:mode==="loss"};
  await command("step",action,current);
  await expect(command("step",action,current)).rejects.toThrow("shop_changed");
  if(mode==="retry")await hook(event("driver","Đã giao DH001"));
  const final=await command("sync");
  expect(final.orders[0].phase).toBe(mode==="retry"?"done":"cancelled");
  expect(!!final.orders[0].writtenOff).toBe(mode==="loss");
  expect(attempts()).toHaveLength(mode==="retry"?2:1);
});

it("distinguishes a Vietnamese street name from a missing parcel",async()=>{
  const {activate,hook,event,bot}=await open();
  await activate();
  await hook(event("one","1 cơm gà giao 12 Hàng Đậu, Hà Nội"));
  expect(bot.sent.at(-1).text).toContain("Chốt DH001-1");
});

it("keeps complaints out of sales and never turns an order quantity into proof of delivery",async()=>{
  const {activate,command,hook,event,rawEvent,bot,f}=await open();
  f.settings.zaloInboxDesk=true;await f.reopen();await activate();
  await linkRole("kitchen");await linkRole("driver");
  const cases=["Tôi đặt 3 mà chỉ nhận được 2","giao thieu 1 hop com ga","Đồ ăn dở quá, quán tệ vãi",
    "Shop lừa đảo","đm mày","Tao sẽ bóc phốt","Ship báo đã giao nhưng tôi không nhận được",
    "I only received 2 of 3","You sent the wrong item","Tôi đặt 3 cơm gà mà giao có 2",
    "thiếu cơm gà","cơm gà bị ôi thiu","đặt 3, nhận 2","giao sai địa chỉ"];
  const ids=cases.map((_,i)=>"c"+i);
  for(const id of ids){
    await hook(event(id,"3 cơm gà giao 12 Lê Lợi"));
    const quote=bot.sent.find(m=>m.chat_id==="room-"+id).text.match(/Chốt (DH\d+)-\d+/);
    await hook(rawEvent(id,quote[0]));
    await hook(event("kitchen","Xong "+quote[1]));
    await hook(event("driver","Đã giao "+quote[1]));
  }
  const before=await command("report",{period:"all"});
  expect(before.totals.finished).toBe(ids.length);
  const offset=bot.sent.length;
  for(const [i,c] of cases.entries()){
    const msg=rawEvent(ids[i],c);
    await Promise.all([hook(msg),hook(msg)]);
  }
  const replies=bot.sent.slice(offset);
  expect(replies).toHaveLength(ids.length);
  expect(replies[0].text).toContain("Phiếu DH001 ghi 3 × Cơm gà");
  expect(replies[0].text).toContain("thực nhận");
  expect(replies[7].text).toContain("what you received");
  expect(replies.at(-1).text).toContain("bàn giao");
  expect(replies.every(m=>m.chat_id.startsWith("room-c") && !/Chốt |đã giao đủ|đã hoàn tiền|Lê Lợi/i.test(m.text))).toBe(true);
  expect((await command("attention")).count).toBe(ids.length);
  await hook(event("stranger","DH001 giao thiếu 1 suất"));
  expect(bot.sent.at(-1).text).not.toMatch(/DH001|Cơm gà|Lê Lợi/);
  await f.reopen();
  expect((await command("sync")).orders).toHaveLength(ids.length);
  expect((await command("report",{period:"all"})).totals).toEqual(before.totals);
  expect(f.generations).toHaveLength(0);
});
