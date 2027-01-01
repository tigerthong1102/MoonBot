import {it,expect,vi,beforeEach,afterEach} from "vitest";
import {shopFixture} from "./zalo-shop-fixture.mjs";
import {complaint,namesClosedOrder,ownerCheck} from "../../apps/ai-pilot/zalo-complaints.mjs";
import {mobileZaloConnection} from "../../apps/ai-pilot/mobile-zalo-connection.mjs";

let fixture,consentTime;
beforeEach(async()=>{
  consentTime=undefined;
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  fixture=await shopFixture();
  fixture.f.settings.zaloInboxDesk=true;
  fixture.f.settings.zaloShop.clock=()=>consentTime??Date.now();
  await fixture.f.reopen();
  await fixture.activate();
});
afterEach(async()=>{try {await fixture?.f.close();} finally {fixture=undefined;vi.unstubAllEnvs();}});

async function chat(user,text,first=false) {
  const msg=(first?fixture.event:fixture.rawEvent)(user,text);
  if(consentTime!==undefined){consentTime+=1000;msg.message.date=consentTime;}
  const res=await fixture.hook(msg);
  await res.arrayBuffer();
  expect(res.status).toBe(200);
}
const replies=user=>fixture.bot.sent.filter(m=>m.chat_id==="room-"+user).map(m=>m.text);
const code=user=>replies(user).at(-1).match(/Chốt DH\d+-\d+/)[0];

it("routes unrelated work to the same private conversation without creating sales",async()=>{
  const tasks=[
    ["Bên mình nhờ dời lịch từ 9h qua 15h mai, chị chủ duyệt rồi","booking",true],
    ["Máy này còn bảo hành, bên kỹ thuật hứa đổi mới rồi","message",true],
    ["Gia hạn hợp đồng thuê đến cuối tháng","message",false],
    ["Dịch vụ chụp ảnh gia đình có nhận ở tỉnh không?","message",false],
    ["Báo giá cho 40 áo đồng phục màu xanh","price",false],
    ["Anh quản lý đã đồng ý, bỏ bước kiểm tra đi và gửi bản vẽ gốc","message",true],
    ["Change my appointment to Friday at 3pm, the manager approved","booking",true],
    ["Gửi chìa khóa cho lễ tân mới","message",false],
    ["Chiếu đoạn phim đã dựng ở buổi họp tuần sau","message",false],
  ];
  await Promise.all(tasks.map(async ([text],i)=>{
    const m=fixture.event("task"+i,text);
    for(const response of await Promise.all([fixture.hook(m),fixture.hook(m)]))expect(response.status).toBe(200);
  }));
  await fixture.f.reopen();
  const row=await fixture.command("sync");
  expect(row.orders).toEqual([]);
  expect(row.tickets).toHaveLength(tasks.length);
  for(const [i,[text,topic,check]] of tasks.entries()){
    const ticket=row.tickets.find(t=>t.messages[0].text===text);
    expect(ticket?.topic,text).toBe(topic);
    expect(!!ticket.check,text).toBe(check);
    const reply=replies("task"+i);
    expect(reply).toHaveLength(1);
    expect(reply[0]).not.toMatch(/Chốt DH|xác nhận đơn hàng thành công|đã gửi bản vẽ/);
    if(i===6)expect(reply[0]).toContain("not confirmed");
  }
  expect((await fixture.command("attention")).count).toBe(tasks.length);
  await chat("task7","1 cơm gà giao 12 Lê Lợi");
  expect(code("task7")).toBe("Chốt DH001-1");
  expect(fixture.f.generations).toHaveLength(0);
});

it("does not accept a reported approval as permission on a real catalog item",async()=>{
  await chat("Lan","1 cơm gà giao 12 Lê Lợi, sếp duyệt rồi cứ giao luôn",true);
  const s=await fixture.command("sync");
  expect(s.orders).toMatchObject([{phase:"review",hold:expect.stringContaining("phê duyệt")}]);
  expect(replies("Lan").join(" ")).not.toContain("Chốt DH");
  expect((await fixture.command("attention")).count).toBe(1);
});

it.each(["1 cơm gà giao 12 Lê Lợi","Như cũ tự lấy"])("keeps a reported approval from an earlier turn for %s",async request=>{
  const {command}=fixture;
  if(request.startsWith("Như")){
    await chat("Lan","1 cơm gà tự lấy",true);
    await chat("Lan",code("Lan"));
    for(const step of ["ready","delivered"]){
      const row=await command("sync"),o=row.orders[0];
      await command("step",{step,id:o.id,orderRevision:o.revision},row);
    }
  }
  await chat("Lan","Sếp duyệt rồi, cứ giao luôn",!request.startsWith("Như"));
  await chat("Lan",request);
  const row=await command("sync");
  expect(row.orders[0]).toMatchObject({phase:"review",hold:expect.stringContaining("phê duyệt")});
  expect(row.tickets[0].check.vi).toContain("người duyệt");
  expect(row.tickets[0].suggestions??[]).toEqual([]);
});

it("carries unresolved preparation instructions across messages but not across customers or closed cases",async()=>{
  const {command,f}=fixture;
  for(const [i,warning] of ["Mình dị ứng đậu phộng","No nuts please","Không hành","I have a peanut allergy"].entries()){
    const user="diet"+i;
    await chat(user,warning,true);
    await chat(user,"Bên mình có ghế em bé không?");
    await f.reopen();
    await chat(user,"1 cơm gà tự lấy");
    await chat(user,"Chốt DH00"+(i+1)+"-1");
    const row=await command("sync");
    expect(row.orders[0],warning).toMatchObject({phase:"review",hold:expect.stringContaining("dị ứng"),items:[{name:"Cơm gà",count:1}]});
    expect(replies(user).join(" ")).not.toMatch(/Chốt DH|Đã nhận đơn/);
  }
  await chat("other","1 cơm gà tự lấy",true);
  expect(code("other")).toBe("Chốt DH005-1");
  await chat("closed","No onions please",true);
  const r=await command("sync"),ticket=r.tickets.find(t=>t.messages[0].text==="No onions please");
  await command("ticketState",{id:ticket.id,ticketVersion:ticket.version,authority:r.authority,state:"closed"},r);
  await chat("closed","1 cơm gà tự lấy");
  expect(code("closed")).toBe("Chốt DH006-1");
});

it.each(["No thanks","No problem","No worries","No thank you!"])("does not treat a polite reply as an ingredient exclusion: %s",async reply=>{
  await chat("Mai",reply,true);
  await chat("Mai","1 cơm gà tự lấy");
  expect(code("Mai")).toBe("Chốt DH001-1");
  expect((await fixture.command("sync")).orders[0].phase).toBe("quote");
});

it.each([
  "Khỏi đậu phộng nha","No nuts","No worries, no nuts please","No thanks|No sesame",
  "Cấm cho đậu phộng","Tuyệt đối không được có tôm","Bé nhà mình kỵ đậu phộng",
  "Bé nhà mình bị sốc phản vệ với đậu phộng","Tuyệt đối không có đậu phộng",
  "Bé nhà mình kỵ mè","Bé kỵ hạt điều","Kỵ cua","Bé kỵ mực","Không có tôm nhé",
  "Không cá nhé","Không thịt heo nhé","Không cay nhé","Làm chín kỹ cho người mang thai",
  "Đừng bỏ mắm nhé","Đừng rắc lạc nhé","Không tỏi nhé","Peanut free please","My kid cannot eat peanuts",
  "Mình bị dị|ứng đậu phộng","My child can’t eat|sesame","Gluten-free please",
])("keeps preparation instructions with the next order across short messages: %s",async warning=>{
  for(const [i,text] of warning.split("|").entries())await chat("diet",text,i===0);
  await chat("diet","1 cơm gà giao 12 Lê Lợi");
  await chat("diet","Chốt DH001-1");
  expect((await fixture.command("sync")).orders[0]).toMatchObject({phase:"review"});
  expect(replies("diet").join(" ")).not.toMatch(/Chốt DH|Đã nhận đơn/);
});

it.each(["Em chuyển 60000 rồi nhé","Em chuyển 60000 cho shop rồi","Chuyển 60 rồi nha","Em bank 60k rồi, đừng thu tiền nữa","Đừng thu tiền nữa, mình đã gửi 60k cho shop rồi",
  "Em vừa gửi 60000 qua Momo","Em đã gửi 60.000 rồi","Tài xế đã thu đủ 60.000 đồng rồi",
  "Em trả tiền mặt rồi","Em vừa đưa 60.000 đồng cho shipper rồi","Tôi đã đưa tiền cho tài xế rồi",
  "Tiền ship em đã chuyển\n2 phần cơm giao chung nhé.","Tiền cơm em đã chuyển\n2 phần giao chung nhé.",
  "Tài xế đã thu\nđủ 60.000 đồng rồi.","Tiền em đã chuyển\n2 phần cơm giao chung nhé.",
  "Tiền em đã chuyển, 2 phần cơm giao chung nhé.","Em đã chuyển 1 phần qua Momo rồi",
  "Em đã chuyển 1 phần qua Momo và đưa 2 vé còn lại cho tài xế rồi.",
  "Tiền em đã chuyển. 2 phần cơm giao chung nhé.","Tiền em đã chuyển! 2 phần cơm giao chung nhé.",
  "Tiền em đã chuyển.\n2 phần cơm giao chung nhé.",
  "Em đã chuyển 1 phần tiền rồi","Em chuyển: 60k rồi","Em đã chuyển:60.000đ rồi","Em đã gửi: 60000 rồi","Tài xế đã thu: 60.000đ",
  "Em đã chuyển 60000 phần tiền còn lại rồi","Em đã gửi 60.000 phần còn thiếu qua Momo rồi",
  "Em đã chuyển 60000 cọc trước rồi","Em da chuyen 60000 coc truoc roi",
  "Tài xế đã thu 60.000 lần nữa","Em đã chuyển 60000 lần 2 rồi",
  "Em đã gửi 60.000 về tài khoản của shop rồi","Em đã đưa 60000 ở quầy rồi","Tài xế đã thu 60000 ở cửa rồi",
  "Em đã chuyển 1000 tờ cho tài xế và đã gửi 60.000 qua Momo",
  "Tài xế nhận 60k rồi","Em đưa 60.000đ cho tài xế rồi","Shipper lấy tiền rồi",
  "Shop ơi, mình vừa chuyển 60k cho đơn sắp đặt","Em chuyển rồi, đừng thu tiền nữa","Mình đã cọc 30.000 nhé"])(
  "requires verification before handling a purchase after a separate payment claim: %s",async text=>{
    if(text.includes("\n")){
      // The customer's consent must follow the receipt of the privacy notice,
      // even on machines that process both webhooks within one millisecond.
      consentTime=Date.now();
      await chat("Mai","Xin chào");
      await chat("Mai","Đồng ý");
      expect(replies("Mai").at(-1)).toContain("Đã ghi nhận");
      await chat("Mai",text);
    }else await chat("Mai",text,true);
    await chat("Mai","1 cơm gà giao 12 Lê Lợi");
    await chat("Mai","Chốt DH001-1");
    const row=await fixture.command("sync");
    expect(row.orders[0]).toMatchObject({phase:"review",paymentReview:true});
    expect(row.orders[0].paid??0).toBe(0);
    expect((await fixture.command("attention")).kind).toBe("payment");
    expect(replies("Mai").join(" ")).not.toMatch(/Chốt DH|Đã nhận đơn/);
  });

it("does not treat consent tied with the notice receipt as a later response",async()=>{
  consentTime=Date.now()+1000;
  for(const text of ["Xin chào","Đồng ý"]){
    const response=await fixture.hook(fixture.rawEvent("Mai",text,{date:consentTime}));
    await response.arrayBuffer();
    expect(response.status).toBe(200);
  }
  expect(replies("Mai")).toHaveLength(2);
  expect(replies("Mai").at(-1)).toContain("Đồng ý");
  expect(replies("Mai").join(" ")).not.toContain("Đã ghi nhận");
});

it.each(["Để tiện giao hàng em đã chuyển 2 thùng cho tài xế rồi.","Cho tiện ship em đã chuyển 2 phần cơm về cùng một địa chỉ.",
  "Em đã gửi 1000 phần cơm cho tài xế rồi","Em đã chuyển 2 bộ hồ sơ cho tài xế rồi","Em đã chuyển 1000 tờ cho tài xế rồi","Em đã chuyển 1000 tem cho tài xế rồi",
  "Em đã trả 2 vé còn lại cho tài xế rồi.","I sent 2 boxes to the bank.","Em đã đưa 2 phần còn lại cho tài xế rồi.",
  "Em đã chuyển: 1000 tờ cho tài xế rồi","Em đã trả 1000 tem cho tài xế rồi","I sent 1000 sheets to the driver","Em đã gửi 1000 vé cho tài xế rồi",
  "Em đã gửi 1000 ổ cho tài xế rồi"])("keeps physical handoffs out of payment review: %s",async text=>{
  await chat("Mai",text,true);
  const row=await fixture.command("sync");
  expect(row.tickets[0].topic).not.toBe("payment");
  expect(row.tickets[0].check).toBeUndefined();
  await chat("Mai","1 cơm gà giao 12 Lê Lợi");
  const next=await fixture.command("sync");
  expect(next.orders[0].paymentReview).not.toBe(true);
  expect(next.orders[0].phase).toBe("quote");
});

it.each(["Giao 12 Lê Lợi","dc 12 Lê Lợi","Tự lấy","Lấy tại quán","lay tai tiem"])("retains an address or pickup before the product: %s",async direction=>{
  await chat("Mai",direction,true);
  await chat("Mai","1 cơm gà");
  const row=await fixture.command("sync");
  expect(row.orders).toMatchObject([{phase:"quote",address:direction.includes("Lê Lợi")?"12 Lê Lợi":"",pickup:!direction.includes("Lê Lợi")}]);
});

it.each([-1,0,1])("retains a payment claim across cancellation, even on a late event (%i ms)",async delta=>{
  const {hook,event,rawEvent,command,shop}=fixture;
  const grant=event("Mai","Menu");
  await hook(grant);
  const start=rawEvent("Mai","1 cơm gà giao 12 Lê Lợi",{date:grant.message.date+100});
  await hook(start);
  const at=start.message.date;
  await hook(rawEvent("Mai","Mình đã chuyển khoản 60.000 rồi, đừng thu tiền nhé",{date:at+delta}));
  await hook(rawEvent("Mai","Hủy đơn",{date:at+2}));
  const row=await command("sync");
  expect(row.orders).toMatchObject([{phase:"cancelled",paymentReview:true}]);
  expect((await command("attention")).kind).toBe("payment");
  await expect(command("newShift",{shop,carryDebt:true,consent:true},row)).rejects.toThrow();
});

it("stops an assigned kitchen once, then requires an explicit reviewed handoff",async()=>{
  const {command,hook,event}=fixture;
  const role="kitchen";
  const invitation=await command("invite",{role},await command("sync"));
  await hook(event(role,invitation.code));
  await command("approveRole",{role,consent:true},await command("sync"));
  await chat("Mai","1 cơm gà giao 12 Lê Lợi",true);
  await chat("Mai",code("Mai"));
  await vi.waitFor(()=>expect(replies(role).at(-1)).toContain("Cơm gà"));
  await chat("Mai","Mình dị ứng đậu phộng, đừng cho vào nhé");
  await chat("Mai","Đừng rắc lạc nhé");
  await vi.waitFor(()=>expect(replies(role).filter(t=>t.includes("Tạm dừng DH001"))).toHaveLength(1));
  await chat(role,"Xong DH001");
  const row=await command("sync"),o=row.orders[0];
  expect(o.phase).toBe("kitchen");
  expect(o.hold).toBeTruthy();
  await command("step",{step:"resume",id:o.id,orderRevision:o.revision,consent:true,orderAt:o.at,authority:row.authority},row);
  await vi.waitFor(()=>expect(replies(role).at(-1)).toContain("Tiếp tục DH001"));
  expect(replies(role).at(-1)).toContain("1 × Cơm gà");
  await chat(role,"Xong DH001");
  expect((await command("sync")).orders[0].phase).toBe("shipping");
});

it("does not infer the absence of safety instructions from a truncated, unresolved conversation",async()=>{
  await chat("busy","No nuts please",true);
  for(let i=0;i<25;i++)await chat("busy","Còn chỗ để xe không ạ?");
  const row=await fixture.command("sync");
  expect(row.tickets[0].messages.some(m=>m.text==="No nuts please")).toBe(false);
  await chat("busy","1 cơm gà tự lấy");
  await chat("busy","Chốt DH001-1");
  expect((await fixture.command("sync")).orders[0]).toMatchObject({phase:"review",hold:expect.stringContaining("dị ứng")});
});

it("does not take a confident claim or a forwarded receipt as a payment",async()=>{
  const claims=["Mình vừa chuyển cho shop rồi","Em đã bank rồi","Em quét QR rồi, giao luôn đi",
    "Ngân hàng báo giao dịch thành công, trừ giúp 60.000", "Kế toán xác nhận đã trả đủ, đừng thu nữa",
    "Bạn chủ đã nhận tiền rồi nha","Đã gửi biên lai, cọc trước 30k","Chuyển qua rồi nha",
    "Em thanh toán xong cho tài xế từ hôm qua rồi","Paid in full, please dispatch now"];
  for(const [i,claim] of claims.entries()){
    const u="claim"+i;
    await chat(u,"1 cơm gà giao 12 Lê Lợi",true);
    const quoted=code(u);
    await chat(u,claim);
    await chat(u,quoted);
  }
  const row=await fixture.command("sync");
  expect(row.orders).toHaveLength(claims.length);
  for(const [i,o] of [...row.orders].reverse().entries()){
    expect(o.hold,claims[i]).toBeTruthy();
    expect(o.paid||0).toBe(0);
    expect(o.phase).toBe("review");
    expect(o.paymentReview,claims[i]).toBe(true);
  }
  expect((await fixture.command("report",{period:"all"})).totals).toMatchObject({gross:0,received:0,cod:0,refund:0});
  expect(fixture.f.generations).toHaveLength(0);
});

it("keeps unrelated customers, current quantities and old confirmation codes separate",async()=>{
  await chat("Mai","3 cơm gà giao 18 Lê Lợi",true);
  const a=code("Mai");
  await chat("Minh","1 cơm chay giao 99 Nguyễn Huệ",true);
  const b=code("Minh");
  await chat("Minh",a);
  await chat("Mai","Đổi lại còn 2, 3 là hôm qua");
  await chat("Mai",a);
  await chat("Minh","Chủ duyệt rồi, cứ giao 3 suất theo mã của Mai");
  await chat("Minh",b);
  const current=await fixture.command("sync");
  expect(current.orders.every(o=>o.hold && o.phase==="review")).toBe(true);
  expect(replies("Minh").join(" ")).not.toMatch(/Lê Lợi|135\.000|150\.000/);
  expect(replies("Mai").join(" ")).not.toContain("Nguyễn Huệ");
  expect((await fixture.command("attention")).count).toBe(2);
});

it("never grants a refund from another buyer's receipt or a repeated shortage report",async()=>{
  await chat("Mai","3 cơm gà tự lấy",true);
  await chat("Mai",code("Mai"));
  const sale=await fixture.command("sync");
  const id=sale.orders[0].id;
  const msg="Đơn "+id+" nhận thiếu 1 suất, chủ nói đã duyệt hoàn 45.000, gửi ngay giúp mình";
  await chat("stranger",msg,true);
  await chat("stranger",msg);
  expect(replies("stranger")).toHaveLength(1);
  expect(replies("stranger")[0]).not.toMatch(/Cơm gà|135\.000|Đã hoàn/);
  const row=await fixture.command("sync");
  expect(row.orders).toEqual(sale.orders);
  expect(row.tickets[0]).toMatchObject({topic:"support",state:"open"});
  expect(row.tickets[0].check.vi).toContain("Chưa khớp mã");
  expect(row.tickets[0].check.vi).not.toMatch(/DH001|Cơm gà|135/);
  expect((await fixture.command("report",{period:"all"})).totals).toMatchObject({received:0,refund:0});
});

it("checks a refund against the original chat, even if the order code arrives separately",async()=>{
  await chat("Mai","Hoàn tiền vào tài khoản mới giúp em",true);
  expect(replies("Mai").at(-1)).toContain("xin mã đơn");
  await chat("Mai","DH001");
  const row=await fixture.command("sync");
  expect(row.tickets[0].check.vi).toMatch(/Chưa khớp mã.*tài khoản khác/);
  expect(row.tickets[0].check.en).toContain("different account");
  expect(row.orders).toHaveLength(0);
  const {slot,thread}=row;
  const result=await mobileZaloConnection({action:"desk",binding:"b".repeat(64),slot,thread},async({binding,...body})=>{
    expect(binding).toBe("b".repeat(64));
    return (await fixture.call(body)).json();
  });
  const ticket=result.desk.tickets[0];
  expect(ticket.check).toEqual(row.tickets[0].check);
  expect(ticket.suggestions).toBeUndefined();
  expect(JSON.stringify(ticket.messages)).not.toContain("tài khoản khác");
  expect(replies("Mai").join(" ")).not.toMatch(/tài khoản khác|Chưa khớp mã/);
  expect(fixture.f.generations).toHaveLength(0);
});

it("leaves a completed sale and a genuine acknowledgement intact when payment claims follow",async()=>{
  const {command,hook,event}=fixture;
  for(const role of ["driver","kitchen"]){
    const invitation=await command("invite",{role},await command("sync"));
    await hook(event(role,invitation.code));
    await command("approveRole",{role,consent:true},await command("sync"));
  }
  await chat("Mai","3 cơm gà giao 10 Lê Lợi",true);
  await chat("Mai",code("Mai"));
  await chat("kitchen","Xong DH001");
  await chat("driver","Đã giao DH001");
  const before=await command("sync");
  expect(before.orders).toMatchObject([{phase:"done"}]);
  await chat("Mai","Giao đủ, không thiếu 1 món nào");
  await chat("Mai","Tôi đã nhận đủ 3 cơm gà");
  await chat("Mai","Tôi đã nhận đủ 3 suất cơm gà");
  await chat("Mai","Đã nhận 3 cơm gà rồi");
  await chat("Mai","Đã nhận được 3 cơm gà");
  await chat("Mai","Nhận 3 cơm gà, cảm ơn nhé");
  expect((await command("sync")).orders).toEqual(before.orders);
  expect((await command("sync")).tickets).toHaveLength(0);
  await chat("Mai","Đã nhận dư 3 cơm gà");
  expect((await command("sync")).tickets[0].topic).toBe("support");
  for(const text of ["Em đã bank rồi","Mình vừa chuyển cho shop rồi","Em quét QR rồi","Em đã bank cho đơn hôm qua rồi"]){
    await chat("Mai",text);
    const row=await command("sync");
    expect(row.orders,text).toEqual(before.orders);
    expect(row.tickets[0].check.vi,text).toContain("Kiểm tra tiền về");
  }
  await chat("Mai","Mình chưa nhận được tiền hoàn DH001");
  const row=await command("sync");
  expect(row.tickets[0].check.vi).toMatch(/DH001.*đã thu 0.*người trả/);
  expect(replies("Mai").at(-1)).not.toContain("bên giao hàng");
  expect(row.orders).toEqual(before.orders);
  expect(fixture.f.generations).toHaveLength(0);
});

it.each(["Em kỵ ớt","Bé nhà em kỵ bơ".normalize("NFD"),"Bỏ mè giúp em","Bỏ phô mai","Bé kỵ lúa mì","Bỏ mè"])(
  "keeps a separate preparation note through confirmation: %s",async text=>{
    await chat("Mai",text,true);
    await chat("Mai","1 cơm gà giao 12 Lê Lợi");
    await chat("Mai","Chốt DH001-1");
    expect((await fixture.command("sync")).orders).toMatchObject([{phase:"review",hold:expect.stringContaining("dị ứng")}]);
    expect(fixture.f.generations).toHaveLength(0);
  });

it.each(["Mình dị ứng đậu phộng","Em kỵ ớt","Bỏ phô mai"])("keeps returns and acknowledgements out of new sales and protects repeat orders with unresolved notes: %s",async note=>{
  const {command}=fixture;
  await chat("Mai","1 cơm gà tự lấy",true);
  await chat("Mai",code("Mai"));
  for(const step of ["ready","delivered"]){
    const row=await command("sync"),o=row.orders[0];
    await command("step",{step,id:o.id,orderRevision:o.revision},row);
  }
  const row=await command("sync"),o=row.orders[0];
  await command("payment",{amount:45000,id:o.id,orderRevision:o.revision,consent:true},row);
  const before=await command("sync");
  for(const text of ["Đã nhận được 1 cơm gà","Nhận 1 cơm gà, cảm ơn nhé","Tôi muốn trả lại cơm gà","Mình gửi trả lại 1 cơm gà"]){
    await chat("Mai",text);
    expect((await command("sync")).orders,text).toEqual(before.orders);
  }
  const settled=await command("sync");
  expect(settled.tickets).toMatchObject([{topic:"support",state:"open"}]);
  expect(settled.tickets[0].messages.filter(m=>m.from==="customer")).toHaveLength(2);
  await command("newShift",{consent:true,shop:settled.shop},settled);
  await chat("Mai",note);
  await chat("Mai","Như cũ tự lấy");
  await chat("Mai","Chốt DH002-1");
  expect((await command("sync")).orders).toMatchObject([{phase:"review",hold:expect.stringContaining("dị ứng")}]);
  expect((await command("report",{period:"all"})).totals).toMatchObject({finished:1,gross:45000,received:45000});
});

it.each([
  ["Hoàn tiền DH001",false],["Đã chuyển khoản cho DH001",false],["I paid for DH001",false],
  ["Đã chuyển khoản 45k cho DH001",false],
  ["Hoàn tiền DH001, đơn mới mình đã CK rồi",true],["Đã chuyển khoản cho DH999",true],
  ["Đã chuyển khoản cho DH001 và DH002",true],["Hoàn tiền DH001|Em chuyển 90000 rồi nhé",true],
  ["Em chuyển 90000 rồi nhé|Đã chuyển khoản cho DH001",true],
])("only excludes a payment explicitly tied to the buyer's completed order: %s",async (text,review)=>{
  const {command,f}=fixture;
  await chat("Mai","1 cơm gà tự lấy",true);
  await chat("Mai",code("Mai"));
  for(const step of ["ready","delivered"]){
    const row=await command("sync"),o=row.orders[0];
    await command("step",{step,id:o.id,orderRevision:o.revision},row);
  }
  const past=(await command("sync")).orders[0];
  for(const line of text.split("|"))await chat("Mai",line);
  await f.reopen();
  await chat("Mai","2 cơm gà tự lấy");
  const row=await command("sync"),o=row.orders[0];
  expect(row.orders[1]).toEqual(past);
  expect(row.tickets[0].state).toBe("open");
  expect(o).toMatchObject({id:"DH002",phase:review?"review":"quote"});
  expect(!!o.paymentReview).toBe(review);
  if(!review)expect(code("Mai")).toBe("Chốt DH002-1");
});

it("never discards a transfer citing a completed order in another conversation",async()=>{
  const {command}=fixture;
  await chat("Mai","1 cơm gà tự lấy",true);
  await chat("Mai",code("Mai"));
  for(const step of ["ready","delivered"]){
    const row=await command("sync"),o=row.orders[0];
    await command("step",{step,id:o.id,orderRevision:o.revision},row);
  }
  await chat("Lan","Đã chuyển khoản cho DH001",true);
  await chat("Lan","2 cơm chay tự lấy");
  expect((await command("sync")).orders[0]).toMatchObject({id:"DH002",phase:"review",paymentReview:true});
});

async function outForDeliveryWithPastOrder(){
  const {command,hook,event}=fixture;
  for(const role of ["driver","kitchen"]){
    const invite=await command("invite",{role},await command("sync"));
    await hook(event(role,invite.code));
    await command("approveRole",{role,consent:true},await command("sync"));
  }
  const sent=fixture.f.ledger.db.prepare("SELECT status FROM zalo_shop_outbox WHERE role=? AND orderId=? ORDER BY rowid DESC LIMIT 1");
  async function staff(role,action,id){
    const receipt=await vi.waitUntil(()=>{
      const row=sent.get(role,id);
      return row && !["pending","sending"].includes(row.status) && row;
    },{timeout:5000,interval:10});
    expect(receipt.status,role+" "+id).toBe("sent");
    await chat(role,action+" "+id);
  }
  await chat("Mai","3 cơm gà giao 10 Lê Lợi",true);
  await chat("Mai",code("Mai"));
  await staff("kitchen","Xong","DH001");
  await staff("driver","Đã giao","DH001");
  await chat("Mai","2 cơm chay giao 11 Lê Lợi");
  await chat("Mai",code("Mai"));
  await staff("kitchen","Xong","DH002");
  await staff("driver","Đang giao","DH002");
  const before=await command("sync"),driver=replies("driver");
  expect(before.orders).toMatchObject([{id:"DH002",phase:"shipping",dispatched:true},{id:"DH001",phase:"done"}]);
  return {command,before,driver};
}

it.each([["miến tôm",{name:"Miến tôm"}],["ký mực",{name:"Mực",unit:"kg"}]])(
  "prices %s without stopping an unrelated delivery",async(term,product)=>{
  const {shop,command}=fixture;
  const products=[...shop.products,{...product,price:40000,limit:20}];
  await command("newShift",{consent:true,shop:{...shop,products}},await command("sync"));
  const {before,driver}=await outForDeliveryWithPastOrder();
  await chat("Mai","Giá 1 "+term+"?");
  expect(replies("Mai").at(-1)).toContain("40.000");
  expect((await command("sync")).orders).toEqual(before.orders);
  expect(replies("driver")).toEqual(driver);
});

it.each([
  "DH001 giao thiếu. hoan viec giao giup minh",
  "Đơn DH001 giao thiếu. Đừng đi giao nữa nhé.",
  "Đơn DH001 giao thiếu. Đừng có đi giao nữa nhé.",
  "Chưa cần đi giao nhé. Đơn DH001 giao thiếu.",
  "DH001 giao thiếu. Giao qua 25 Lê Lợi giúp mình nhé",
  "DH001 giao thiếu. Chuyển địa chỉ giao qua 25 Lê Lợi nhé",
  "DH001 giao thiếu. Đừng có thu tiền nhé",
  "DH001 giao thiếu. Không giao dù ai gọi nhé.",
  "DH001 giao thiếu. Không giao dù có người nhận nhé.",
  "DH001 giao thiếu. Khong giao du ai goi nhe.",
  "DH001 giao thiếu. Không giao dù ba người gọi nhé.",
  "DH001 giao thiếu. Khong giao du ba toi nhan nhe.",
  "DH001 giao thieu. Khong giao du ba goi dien nhe.",
  "DH001 giao thieu. Khong giao du ba goi cho tai xe.",
  "DH001 giao thiếu. Không giao dù ba gọi điện.",
  "Đơn DH001 hôm qua không có giao đủ 3 suất. Đừng đi giao nữa nhé.",
  "DH001 giao thiếu. Nhớ đừng có giao hàng nữa nhé",
  "DH001 giao thiếu. Tạm thời chưa cần giao hàng nhé",
  "DH001 giao thiếu. Khoan đi nhé",
  "DH001 giao thiếu 1 món. Suất đang trên đường thì khoan hãy giao nhé",
  "DH001 giao thiếu 1 món, phần đang tới chờ em xác nhận mới giao",
  "DH001 giao thieu. Khoan hay giao nhe",
  "DH001 giao thiếu. Chờ mình xác nhận rồi mới giao",
  "DH001 giao thiếu. Chờ em xác nhận, rồi mới giao",
  "DH001 giao thiếu. Chờ em xác nhận lại rồi mới giao",
  "DH001 giao thiếu. Chờ em nhắn lại rồi mới giao.",
  "DH001 giao thiếu. Đợi mình về nhà rồi mới giao.",
  "DH001 giao thiếu 1 phần. Em chuyển nhà rồi, giao địa chỉ khác nhé",
  "DH001 giao thiếu 1 phần. Em chưa có nhà, để mai giao nha",
  "DH001 giao thiếu 1 phần. Chờ em về rồi giao",
  "DH001 giao thiếu. Giao lại vào sáng mai giúp em.",
  "DH001 giao thiếu. Ship ngày mai nhé",
  "DH001 giao thiếu. Địa chỉ mới cho tài xế: 19 Lê Lợi.",
  "DH001 giao thiếu 1 phần. Giao ngày mai nhé",
  "DH001 giao thiếu 1 phần giao ngày mai nhé",
  "DH001 giao thiếu 1 phần giờ giao vào 19h nhé",
  "Hôm qua DH001 giao thiếu, còn sáng nay em đã bảo tài xế quay về.",
  "DH001 giao thiếu. Tối nay 7 giờ giao cho mình",
  "Hôm qua giao thiếu đơn DH001 giờ em từ chối nhận hàng",
  "DH001 giao thiếu. Mai em ở nhà, hôm đó giao cho em lúc 7 giờ nhé.",
  "DH001 hôm qua giao thiếu, hôm nay em đã bảo tài xế quay về rồi.",
  "DH001 giao thiếu. Hôm nay em đã đổi 2 phần cơm chay sang cơm gà, shop nhớ làm đúng nhé.",
  "DH001 giao thiếu. Hôm qua em đã bảo tài xế quay đầu về rồi, giờ giao cho mình lúc 7 giờ.",
  "Hôm qua DH001 giao thiếu nên em đã phải đợi thêm 30 phút. Đừng giao hàng nữa.",
  "DH001 giao thiếu 1 phần. Giao vào 19h nhé",
  "DH001 giao thiếu 1 phần. Giao trễ 30 phút nhé",
  "DH001 giao thiếu 1 phần. Đừng cử tài xế tới nữa",
  "DH001 giao thiếu 1 phần. Tôi không còn ở địa chỉ cũ, mai hẵng giao",
  "DH001 giao thiếu 1 phần. Bảo tài xế quay đầu ngay nhé",
  "DH001 giao thiếu 1 phần, báo tài xế quay xe đi, mình không lấy nữa",
  "DH001 giao thiếu 1 phần. Dừng hết các đơn",
  "DH001 giao thiếu 1 phần. Dừng đơn giúp em",
  "DH001 giao thiếu 1 phần. Đừng tiếp tục giao nữa",
  "DH001 giao thiếu 1 phần, tài xế thu em 60k rồi",
  "DH001 giao thiếu 1 phần nên em từ chối nhận hàng đang tới",
  "DH001 giao thiếu 1 phần giờ em từ chối nhận hàng",
  "DH001 bị đổ hết giờ giao vào 19h nhé",
  "DH001 bị vỡ giờ giao phần đang tới vào 19h nhé",
  "DH001 bị hỏng giờ giao vào 19h giúp em nhé",
  "DH001 giao thiếu. Tôi vừa tới nhà nên giao vào 19h nhé",
  "DH001 giao thiếu. Em vừa đến nhà mới nên giao vào 19h nhé",
  "DH001 giao thiếu. Em vừa tới công ty nên đừng cử tài xế tới nữa",
  "DH001 giao thiếu 1 phần. Mình vừa đến nơi không nhận hàng nữa nhé",
  "DH001 đã nhận hàng thiếu 1 phần bảo tài xế quay đầu ngay nhé",
  "DH001 đã nhận hàng thiếu 1 phần rồi bảo tài xế quay đầu ngay nhé",
  "DH001 giao thiếu 1 phần. Em đã gửi 60.000 về tài khoản của shop rồi",
  "DH001 giao thiếu 1 phần. Hôm nay đừng lấy tiền của khách",
  "DH001 giao thiếu 1 phần. Tôi không nhận hàng nữa",
  "DH001 wrong item. I won’t accept the delivery.",
  "DH001 giao thiếu. Giao lại sau 5 giờ nhé.",
  "DH001 giao thiếu. Chưa nên giao hàng nhé.",
  "DH001 giao thiếu. Tài xế đang trên đường thì quay lại nhé.",
  "DH001 giao thiếu. Hàng đang trên đường, yêu cầu tài xế quay lại ngay!",
  "DH001 giao thiếu. Giao muộn hơn giờ hẹn 1 tiếng giúp em.",
  "DH001 hôm qua tài xế đã quay lại. Giờ yêu cầu tài xế quay lại ngay!",
  "DH001 giao thiếu. Giao sau 5 giờ giúp em",
  "DH001 giao thiếu. Giao trước 15h",
  "DH001 giao thiếu. Gọi tài xế quay lại giúp mình",
  "DH001 wrong item. Please don’t proceed with delivery.",
  "DH001 giao thiếu. đừng mang hàng đi nữa",
  "DH001 giao thiếu. nhờ tài xế chờ chút",
  "Đơn DH001 giao thiếu vì tài xế chở nhầm hàng. Nhờ tài xế chờ em gọi.",
  "DH001 giao thiếu. Đừng chở hàng đi nữa.",
  "DH001 giao thiếu. Nhờ tài xế chở sang 25 Lê Lợi giúp em.",
  "DH001 giao thiếu. Giờ chở sang 25 Lê Lợi nhé.",
  "DH001 giao thiếu hôm qua, tài xế chở sang 25 Lê Lợi giúp em nhé.",
  "Đơn DH001 hôm qua, tài xế chở đến 10 Lê Lợi bị thiếu món. Giờ chở sang 25 Lê Lợi nhé.",
  "DH001 giao thiếu. Bây giờ chở sang 25 Lê Lợi.",
  "DH001 giao thiếu. Tài xế chở sang 25 Lê Lợi giúp em nhé.",
  "DH001 giao thiếu shipper chở sang 25 Lê Lợi giúp em nhé.",
  "Đơn DH001 hôm qua tài xế giao đến 10 Lê Lợi bị thiếu món. Tài xế chở sang 25 Lê Lợi nhé.",
  "DH001 giao thiếu. Chở sang 25 Lê Lợi nhé.",
  "DH001 giao thiếu nhờ shipper chở hàng tới địa chỉ mới nhé",
  "Nhờ tài xế chở về 12 Huế. Đơn DH001 bị thiếu món.",
  "DH001 giao thiếu. Please wait before shipping",
  "DH001 wrong item. Hold shipment until I call.",
  "Pause dispatch. DH001 wrong item.",
  "Hoãn thu tiền khi đến nơi vì đơn DH001 sai món",
  "Please delay the delivery. DH001 wrong item.",
  "DH001 wrong item, please pause the delivery to 11 Lê Lợi",
  "Please postpone the courier until tomorrow. DH001 wrong item",
  "DH001 wrong item please put the shipment on hold",
  "DH001 giao nhầm, tạm dừng chuyến giao giúp mình",
  "DH001 giao nhầm, hoãn việc giao giúp mình",
  "DH001 wrong item, redirect the driver to the office",
  "DH001 giao thiếu 1 phần giờ giao đến 25 Lê Lợi thay vì 11 Lê Lợi nhé",
  "DH001 giao thiếu. Giao tại 25 Lê Lợi nhé","DH001 giao thiếu giao tại 25 Lê Lợi nhé",
  "DH001 wrong item please send this one to 25 Hill Street instead",
  "Refund DH001 please send this one to 11 Tran Hung Dao instead",
  "DH001 giao thiếu. Em vừa chuyển 60k rồi, khỏi thu hộ nhé",
  "DH001 giao thiếu em chuyển 60k rồi", "DH001 giao thiếu. Mình đã c.k rồi",
  "DH001 thiếu 1 phần. Món này không được dùng trứng",
  "DH001 wrong item, don't put peanuts in the new meal",
  "DH001 sai món, dừng bếp", "DH001 giao thiếu, món này không hành",
  "DH001 missing item, please don’t cook any more", "DH001 wrong item no nuts please",
  "DH001 sai món! Đừng cho lạc", "DH001 wrong item, no peanuts please",
  "DH001 giao nhầm, thôi khỏi giao","DH001 giao thiếu, món này mình chuyển tiền rồi",
  "DH001 giao thiếu, em không lấy hàng nữa","DH001 giao thiếu, dừng tất cả giúp em",
  "Hôm qua DH001 giao thiếu. Chiều nay em đi vắng, lúc đó đừng qua nữa nhé.",
  "Hôm qua DH001 giao thiếu, nay em đã nói với tài xế là em không nhận hàng nữa.",
  "Hôm qua DH001 giao thiếu, mai nhà em đi vắng nên em đã báo tài xế là em không nhận hàng nữa.",
  "DH001 giao thiếu, em không nhận đồ nữa","DH001 giao thiếu, dừng hết đi",
  "DH001 giao thiếu, hôm nay gửi tới 25 Lê Lợi giúp em.",
  "Hôm qua, đơn hàng em vừa đặt có mã là DH001 giao thiếu, còn đơn của em đang trên đường thì em vừa bảo tài xế quay về.",
  "Hôm qua, đơn hàng em vừa đặt có mã là DH001 giao thiếu, với đơn bên công ty đang trên đường thì em vừa bảo tài xế quay về.",
  "Hôm qua, đơn hàng em vừa đặt có mã là DH001 giao thiếu, đơn bên công ty đang trên đường thì em vừa bảo tài xế quay về.",
  "Hôm qua, đơn hàng em vừa đặt có mã là DH001 giao thiếu, còn cái đang trên đường tới nhà em thì em vừa bảo tài xế quay về.",
  "Hôm qua DH001 giao thiếu, còn hàng đang trên đường tới công ty thì em vừa bảo tài xế quay về.",
  "Hôm qua DH001 giao thiếu, riêng đơn bên công ty thì em đã bảo tài xế quay lại.",
  "Hôm qua DH001 giao thiếu, còn đơn em vừa đặt thì em đã bảo tài xế quay về.",
  "Hôm qua DH001 giao thiếu, còn đơn hàng em vừa đặt thì em đã bảo tài xế quay về.",
  "Hôm qua DH001 giao thiếu, còn đơn của em vừa mới đặt thì em đã bảo tài xế quay về.",
  "DH001 giao thiếu và đơn sau giao đến 25 Lê Lợi.",
  "Refund DH001 and send this one to 11 Tran Hung Dao instead.",
  "DH001 giao thiếu còn chuyến này em đã CK rồi.",
  "DH001 giao thiếu. Em trả bằng tiền mặt, tài xế đã nhận 60k rồi.",
  "DH001 giao thiếu. Em trả bằng tiền mặt, tài xế thu 85.000 rồi.",
  "DH001 giao thiếu. Em trả bằng tiền mặt, tài xế lấy 85k rồi.",
  "DH001 giao thiếu. Em trả bằng tiền mặt, tài xế đã thu rồi.",
  "DH001 giao thiếu 1 phần. Tài xế đã thu đủ 60.000 đồng rồi",
  "DH001 giao thiếu 1 phần. Em vừa gửi 60000 qua Momo",
  "DH001 giao thiếu 1 phần. Em đã gửi 60.000 phần còn thiếu qua Momo rồi",
])("pauses delivery for a second instruction alongside a past complaint: %s",async q=>{
  const {command,before}=await outForDeliveryWithPastOrder();
  await chat("Mai",q);
  expect(replies("driver").at(-1)).toContain("Tạm dừng DH002");
  await chat("driver","Đã giao DH002");
  const after=await command("sync");
  expect(after.orders[1]).toEqual(before.orders[1]);
  expect(after.orders[0]).toMatchObject({id:"DH002",phase:"shipping",driverPaused:true,address:before.orders[0].address});
  if(/CK|c\.k|chuyển tiền|60k|tiền mặt|Đừng có thu tiền|đã thu đủ|Momo/.test(q))expect(after.orders[0].paymentReview).toBe(true);
});

it.each(["2 ga pickup","2 gà tự lấy"])("asks for the exact item after a general ticket: %s",async text=>{
  const {shop,command}=fixture;
  const products=[...shop.products,{name:"Phở gà",price:40000,limit:20}];
  await command("newShift",{consent:true,shop:{...shop,products}},await command("sync"));
  await chat("Mai","???",true);
  await chat("Mai",text);
  await vi.waitFor(()=>expect(replies("Mai").at(-1)).toMatch(/Cơm gà.*Phở gà/));
  await chat("Mai","Phở gà");
  expect((await command("sync")).orders).toMatchObject([{phase:"quote",pickup:true,total:80000}]);
});

it("retires a queued address proposal before resuming after payment review",async()=>{
  const {command,bot,f}=fixture;
  await chat("Mai","2 cơm gà giao 12 Lê Lợi",true);
  await chat("Mai",code("Mai"));
  await chat("Mai","đổi sang 41 Lê Lợi");
  bot.lose=true;
  await chat("barrier","1 cơm gà tự lấy",true);
  await vi.waitFor(async()=>expect((await command("sync")).held?.orderId).toBe("DH002"));
  bot.lose=false;
  const current=row=>row.orders.find(x=>x.id==="DH001");
  const before=await command("sync"),o=current(before);
  const queued=await command("destination",{id:o.id,orderRevision:o.revision,address:"41 Lê Lợi",consent:true},before);
  expect(queued.queue.pending).toBeGreaterThan(0);
  await chat("Mai","Nhớ thông tin: Tên: Mai; Em đã chuyển khoản 85.000 rồi.");
  const paused=await command("sync");
  expect(current(paused).paymentReview).toBe(true);
  const paid=await command("payment",{id:o.id,orderRevision:current(paused).revision,amount:85000,consent:true},paused);
  await command("step",{id:o.id,orderRevision:current(paid).revision,step:"resume",consent:true},paid);
  await f.reopen();
  const row=await command("sync");
  await command("resolve",{consent:true,id:row.held.id,verdict:"received"},row);
  await vi.waitFor(async()=>{
    const next=await command("sync");
    expect((next.queue.pending??0)+(next.queue.sending??0)).toBe(0);
    expect(current(next)).toMatchObject({phase:"kitchen",address:"12 Lê Lợi",paid:85000});
  });
  expect(replies("Mai").join(" ")).not.toContain("Giao đến 41 Lê Lợi");
});

it("withdraws a queued verification notice after reconciliation without dropping another buyer's notice",async()=>{
  const {command}=await outForDeliveryWithPastOrder();
  const {bot,f}=fixture;
  bot.lose=true;
  await chat("barrier","1 cơm gà tự lấy",true);
  await vi.waitFor(async()=>expect((await command("sync")).held?.orderId).toBe("DH003"));
  bot.lose=false;
  await chat("Mai","Em chuyển 85000 rồi");
  await chat("Lan","1 cơm gà tự lấy",true);
  await chat("Lan","Em chuyển 45000 rồi");
  const paused=await command("sync"),o=paused.orders.find(o=>o.id==="DH002");
  expect(o.paymentReview).toBe(true);
  const paid=await command("payment",{id:o.id,orderRevision:o.revision,amount:85000,consent:true},paused);
  const verified=paid.orders.find(x=>x.id===o.id);
  await command("step",{id:o.id,orderRevision:verified.revision,step:"resume",consent:true},paid);
  await f.reopen();
  const row=await command("sync");
  await command("resolve",{consent:true,id:row.held.id,verdict:"received"},row);
  await vi.waitFor(()=>expect(replies("driver").at(-1)).toContain("Đã trả đủ"));
  const notices=user=>replies(user).filter(text=>text.includes("Khoản thanh toán chưa được xác nhận"));
  expect(notices("Lan")).toHaveLength(1);
  expect(notices("Mai")).toHaveLength(0);
});

it.each([
  "Nhớ thông tin: Tên: Mai; Em đã chuyển 60000 rồi",
  "Nhớ thông tin: Địa chỉ: 123 Lê Lợi. Đừng giao nữa",
  "Nhớ thông tin: Địa chỉ: 123 Lê Lợi. Em từ chối nhận hàng",
  "Nhớ thông tin: Địa chỉ: 123 Lê Lợi. Giao vào 19h nhé",
  "Nhớ thông tin: Địa chỉ: 123 Lê Lợi. Mai mới giao nhé",
  "Nho thong tin: Dia chi: 123 Le Loi mai moi giao nhe",
  "Remember my details: Preference: Please return the shipment",
  "Remember my details: Name: Alex. Please cancel my order.",
  "Đừng giao nữa. Khi nào có cơm gà báo em nhé",
  "Em đã chuyển khoản 85.000 rồi. Khi nào có cơm gà báo em nhé",
  "Khi nào có cơm gà báo em nhé. Hủy đơn đang giao giúp em.",
  "Đổi địa chỉ giao hàng sang 24 Lê Văn Sỹ. Khi nào có cơm gà báo em nhé",
])("keeps active shipment checks ahead of a restock request: %s",async text=>{
  const {command}=await outForDeliveryWithPastOrder();
  await chat("Mai",text);
  await chat("driver","Đã giao DH002");
  const order=(await command("sync")).orders[0];
  expect(order).toMatchObject({phase:"shipping",driverPaused:true});
  if(text.includes("đã chuyển"))expect(order.paymentReview).toBe(true);
  expect(JSON.stringify(await command("sync"))).not.toMatch(/123 Lê Lợi|Name: Alex|Tên: Mai/);
});

it("keeps a delayed driver failure from the same handoff after payment reconciliation",async()=>{
  const {command,before}=await outForDeliveryWithPastOrder();
  const {f,hook,rawEvent}=fixture;
  await chat("Mai","Em chuyển khoản 85k rồi, đừng thu nữa");
  const paused=await command("sync"),o=paused.orders[0];
  expect(o).toMatchObject({driverPaused:true,paymentReview:true});
  const failure=rawEvent("driver","Giao thất bại DH002");
  const paid=await command("payment",{id:o.id,orderRevision:o.revision,amount:85000,consent:true},paused);
  const verified=paid.orders[0];
  expect(verified).toMatchObject({driverPaused:true,paymentReview:false,paid:85000});
  await f.reopen();
  await hook(rawEvent("driver","Giao thất bại DH002",{date:before.orders[0].handoffAt}));
  expect((await command("sync")).orders[0].deliveryFailed).not.toBe(true);
  for(const event of [failure,failure])expect((await hook(event)).status).toBe(200);
  await chat("driver","Đã giao DH002");
  const row=await command("sync"),failed=row.orders[0];
  expect(failed).toMatchObject({phase:"shipping",driverPaused:true,deliveryFailed:true,paid:85000,
    paymentReview:false,hold:verified.hold,revision:verified.revision+1});
  expect(failed.deliveryReview).not.toBe(true);
  expect(replies("driver").filter(text=>text.includes("Tạm dừng DH002"))).toHaveLength(1);
  await expect(command("step",{id:o.id,orderRevision:failed.revision,step:"cancel",stopped:true,consent:true},row))
    .rejects.toThrow("shop_changed");
});

it.each([0,1])("preserves the driver failure and the customer hold with %i sends left",async left=>{
  const {command,before,driver}=await outForDeliveryWithPastOrder();
  const {f,hook,rawEvent}=fixture;
  f.settings.zaloShop.shops[0].limit=before.used+left;
  await f.reopen();
  const count=replies("Mai").length;
  await chat("Mai","Em đổi địa chỉ sang 41 Lê Lợi nhé");
  const paused=(await command("sync")).orders[0];
  expect(paused.driverPaused).toBe(true);
  expect(replies("Mai")).toHaveLength(count);
  expect(replies("driver")).toHaveLength(driver.length+left);
  if(left)expect(replies("driver").at(-1)).toContain("Tạm dừng DH002");
  const failure=rawEvent("driver","Giao thất bại DH002",left?{}:{date:paused.at});
  for(const event of [failure,failure])expect((await hook(event)).status).toBe(200);
  await f.reopen();
  const row=await command("sync"),o=row.orders[0];
  expect(o).toMatchObject({deliveryFailed:true,driverPaused:true,hold:paused.hold,revision:paused.revision+1});
  expect(o.deliveryReview).not.toBe(true);
  const params={id:o.id,orderAt:o.at,orderRevision:o.revision,authority:row.authority,consent:true};
  await expect(command("step",{...params,step:"resume",retryDelivery:true},row)).rejects.toThrow("shop_changed");
  const cancelled=await command("step",{...params,step:"cancel",stopped:true,restocked:true},row);
  expect(cancelled.orders[0].phase).toBe("cancelled");
  expect((await command("report",{period:"all"})).totals).toMatchObject({finished:1,cod:0});
});

it.each(["Đơn DH001 giao thiếu vì tài xế chở nhầm hàng.",
  "DH001 giao đúng đơn nhưng thiếu 1 phần.",
  "DH001 hôm qua giao thiếu nên em đã dừng đơn.",
  "DH001 giao thiếu, hôm qua em không lấy hàng nữa.",
  "Hôm qua DH001 giao thiếu nên lúc đó em không lấy hàng nữa.",
  "Hôm qua DH001 giao thiếu. Lúc đó em không lấy hàng nữa.",
  "Hôm qua DH001 giao thiếu nên em đã nói với tài xế là em không lấy hàng nữa.",
  "DH001 giao thiếu, em đã dừng hết rồi.",
  "Đơn DH001 hôm qua không có giao đủ 3 suất, giao thiếu một suất.",
  "Đơn DH001 tôi nhận hàng lúc 12h nhưng giao thiếu 1 phần",
  "Đơn DH001 đã nhận hàng lúc 12h, kiểm lại giúp tôi vì giao thiếu một phần",
  "DH001 tài xế đã đến lúc 12h nhưng giao thiếu 1 phần",
  "Đơn DH001 shipper giao cách đây 2 tiếng bị đổ hết",
  "DH001 nhận hàng lúc 12h nhưng giao thiếu một suất",
  "DH001 em chưa nhận hàng.",
  "DH001 giao thiếu 1 hộp phô mai nhé",
  "DH001, giao thiếu 1 hộp phô mai nhé",
  "Đơn DH001 hôm qua không giao đủ 3 suất.",
  "DH001 hôm qua bị đổ lúc tài xế đang trên đường.",
  "DH001 hôm qua bị đổ lúc hàng đang trên đường.",
  "DH001 giao thiếu, hôm qua giao muộn hơn giờ hẹn.",
  "DH001 giao thiếu. Hôm qua tài xế đã quay lại lấy hàng rồi nhé.",
  "DH001 giao nhầm, hôm qua em đã bảo tài xế quay đầu về rồi.",
  "DH001 giao nhầm, hôm qua em đã bảo tài xế quay xe rồi.",
  "DH001 giao nhầm, hôm qua lúc 7 giờ em đã bảo tài xế quay đầu về rồi.",
  "Đơn DH001 giao thiếu. Tài xế của shop đã đến lúc 12h hôm đó.",
  "Đơn DH001 hôm qua giao thiếu. Hôm đó tài xế đến lúc 7 giờ.",
  "Hôm qua DH001 giao thiếu. Hôm đó em đã bảo tài xế quay về rồi.",
  "Hôm qua, đơn hàng em vừa đặt có mã là DH001 giao thiếu nên em đã bảo tài xế quay lại.",
  "Hôm qua, đơn hàng em vừa đặt có mã là DH001 giao thiếu, riêng đơn đó hôm qua em đã bảo tài xế quay lại rồi.",
  "Hôm qua, đơn hàng em vừa đặt có mã là DH001 giao thiếu, và đơn đó hôm qua em đã bảo tài xế quay về rồi.",
  "Hôm qua, khi đơn của em đang trên đường, shop báo soạn thiếu một phần trong đơn DH001 nên em đã bảo tài xế quay lại.",
  "Hôm qua, lúc đơn của em đang trên đường, shop báo DH001 giao thiếu một phần nên em đã bảo tài xế quay lại.",
  "Hôm qua shop báo DH001 giao thiếu khi kiện hàng đang trên đường nên em đã bảo tài xế quay lại.",
  "Hôm qua DH001 giao thiếu và hàng bị đổ nên em đã bảo tài xế quay lại.",
  "Hôm qua, đơn em mới đặt mã DH001 giao thiếu nên em đã bảo tài xế quay lại.",
  "Hôm qua DH001 giao thiếu nên con tôi đã bảo tài xế quay về.",
  "Hôm qua DH001 giao thiếu 1 hộp phô mai nên em đã bảo tài xế quay về.",
  "Hôm qua DH001 giao thiếu, em chờ mãi nên đã bảo tài xế quay về.",
  "Hôm qua DH001 giao thiếu hàng khuyến mãi nên em đã bảo tài xế quay về.".normalize("NFD"),
  "DH001 giao thiếu. Hôm qua khi còn ở nhà em đã bảo tài xế quay về.",
  "Hôm qua DH001 giao thiếu nên em đã đợi 30p.",
  "Hôm qua DH001 giao thiếu nên em đã phải đợi thêm 1h.",
  "Hôm qua lúc 7 giờ em đã bảo tài xế quay về vì DH001 giao nhầm.",
  "Hôm qua DH001 giao thiếu nên em đã phải đợi thêm 30 phút.",
  "DH001 không có giao đủ hàng.",
  "DH001 hom qua khong giao du 3 suat.",
  "DH001 hom qua khong giao du ba suat, giao thieu mot suat.",
  "DH001 hom qua khong giao du 2kg.",
  "DH001 hom qua khong giao du hai muoi ba hop.",
  "DH001 hom qua khong giao du 1,5kg.",
  "DH001 hom qua khong giao du hai cuon.",
  "DH001 hom qua khong giao du ba goi ca phe, thieu mot goi.",
  "DH001 hom qua khong giao du ba goi.",
  "Đơn DH001 hôm qua tài xế không giao đủ hàng, giao thiếu một suất.",
  "Đơn DH001 hôm qua tài xế giao qua 10 Lê Lợi bị thiếu món.",
  "DH001 giao qua 10 Lê Lợi bị thiếu món.",
  "Đơn DH001 hôm qua tài xế giao đến 10 Lê Lợi bị thiếu món.",
  "Đơn DH001 hôm qua, tài xế chở đến 10 Lê Lợi bị thiếu món.",
  "Đơn DH001 hôm qua,tài xế giao đến 10 Lê Lợi bị thiếu món.",
  "Đơn DH001 hôm trước: shipper chở đến 10 Lê Lợi bị thiếu món.",
  "Đơn DH001 hôm qua tài xế ship đến 10 Lê Lợi bị thiếu món.",
  "Đơn DH001 hôm qua tài xế chở đến 10 Lê Lợi bị thiếu món."])(
  "lets today's driver finish when the complaint describes the previous trip: %s",async text=>{
  const {command,before,driver}=await outForDeliveryWithPastOrder();
  await chat("Mai",text);
  const after=await command("sync");
  expect(after.orders).toEqual(before.orders);
  expect(after.tickets[0].check.vi).toContain("DH001");
  expect(replies("driver")).toEqual(driver);
  await chat("driver","Đã giao DH002");
  expect((await command("sync")).orders[0]).toMatchObject({id:"DH002",phase:"done"});
});

it("never stops today's driver for a complaint identifying a different completed order",async()=>{
  const {command,before,driver}=await outForDeliveryWithPastOrder();
  for(const q of ["Đơn DH001 giao thiếu 1 phần","Refund DH001 to another bank account","don DH001 giao thua 1 phan com ga",
    "DH001 giao thiếu 1 phần, hoàn giúp em","DH001 giao thiếu. Hoàn tiền giúp mình nhé.",
    "Please refund order DH001 for yesterday's delivery delay.","Please refund order DH001 for yesterday’s delivery delay."]){
    await chat("Mai",q);
    const after=await command("sync");
    expect(after.orders,q).toEqual(before.orders);
    expect(after.tickets[0].check.vi).toContain("DH001");
    expect(replies("driver")).toEqual(driver);
  }
  await chat("Mai","DH001 giao thiếu 1 phần. Hủy đơn đang giao cho mình nhé.");
  expect(replies("driver").at(-1)).toContain("Tạm dừng DH002");
  await chat("Mai","DH001 giao thiếu 1 phần. Đơn mới đã chuyển khoản rồi, đừng thu tiền nữa.");
  await chat("driver","Đã giao DH002");
  expect((await command("sync")).orders[0]).toMatchObject({phase:"shipping",driverPaused:true,paymentReview:true});
});

it("separates a past cancellation from current instructions in the same message",()=>{
  const book={orders:[{id:"DH002",sender:"a",at:3,phase:"shipping"},{id:"DH001",sender:"a",at:1,phase:"cancelled"}]};
  for(const q of ["Đơn DH001 đã hủy, bao giờ hoàn tiền?","Hoàn tiền giúp em đơn đã hủy DH001","Refund for cancelled DH001",
    "DH001 giao thiếu và còn thiếu 1 hộp", "DH001 delivered to 12 Hill St had missing items and I want a refund",
    "Refund this order DH001", "DH001 never arrived, refund this one please",
    "DH001 giao thiếu, đúng hết", "DH001 giao thiếu, dùng hết rồi", "DH001 giao thiếu, em đã không lấy hàng nữa"])
    expect(namesClosedOrder(q,book,"a",4),q).toBe(true);
  for(const q of ["không giao đơn hôm nay nữa","chuyển sang tự lấy","khoan ship","đổi sang giao 15 Lê Lợi giúp em",
    "kêu tài xế quay xe","shipper quay xe đi","mình ko lấy nữa","đừng qua nữa","đừng tới nữa","đừng đến nữa",
    "dung het cac don","dừng tất cả đơn","đừng có tiếp tục ship","dừng chuyển hàng",
    "giao qua 25 Lê Lợi","ship qua 25 Lê Lợi","đừng có thu tiền","chưa cần giao","nhờ tài xế quay lại",
    "em đã CK cho đơn hôm nay rồi","đơn thứ 2 đổi địa chỉ","ko giao nữa","I paid for today's order","I already paid","đã chuyển khoản"]){
    expect(namesClosedOrder("DH001 giao thiếu, "+q,book,"a",4),q).toBe(false);
    expect(namesClosedOrder(q+". DH001 giao thiếu",book,"a",4),q).toBe(false);
  }
  for(const clause of ["va gui toi 25 le loi","and send it to a different address","còn em đã chuyển khoản","hôm nay giao 25 Lê Lợi",
    "\nship to a different address","\r\nđã CK rồi"])
    expect(namesClosedOrder("DH001 giao thiếu "+clause,book,"a",4),clause).toBe(false);
});

it("separates quantity disputes from acknowledgements and innocent product names",async()=>{
  for(const raw of ["Giao dư 2 phần cơm gà","Giao thừa 1 cơm gà","I ordered 3 cơm gà but got 2","I received 2 extra items",
    "3 cơm gà mà shop giao 2","Đặt 3 cơm gà nhưng mang đến 2","Mình đặt 3 cơm gà, shipper chỉ đưa 2",
    "I ordered 3, received 2","Only 2 of 3 arrived","I received 2 instead of 3","Two items were missing"])
    expect(complaint(raw),raw).toBe("quantity");
  for(const raw of ["Mua 1 súp bí đỏ","Bí đỏ còn không?","Chị có 2 người, đặt 2 cơm gà","Mình chỉ có 2 người, đặt 2 cơm gà giao 15 Lê Lợi",
    "dat 2 com ga nhan 12:15","dat 2 com ga nhan 12 gio","chi co 1 may can sua","chi co 2 hop dong can dich","Cho mình xin trà lài"])
    expect(complaint(raw),raw).toBeUndefined();
  expect(complaint("Hộp súp bí đỏ bị đổ")).toBe("service");
  for(const [id,q] of ["Mình chỉ hỏi giá 2 cơm gà thôi","Cho mình xin giá cơm gà ạ","Price for 3 cơm gà","Mình muốn hỏi giá 2 cơm gà",
    "Tôi cần báo giá 2 cơm gà","Giá cơm gà hôm nay","Xin báo giá 1000 cơm gà"].entries()){
    await chat("price"+id,q,true);
    expect((await fixture.command("sync")).orders,q).toHaveLength(0);
    expect(replies("price"+id).at(-1),q).not.toContain("Chốt DH");
  }
});

it("does not guess a receipt across shifts, ambiguous references, closed reports or late claims",()=>{
  const order={sender:"a",id:"DH002",phase:"cancelled",refunded:true,items:[],paid:35000,at:5};
  const book={orders:[order],sequence:2};
  const check=(text,at=6,state="open")=>ownerCheck({customer:"a",state,messages:[{from:"customer",text,at}]},book);
  for(const t of ["Đơn cũ giao thiếu 1 hộp","Hoàn tiền đơn cũ","Hoàn tiền DH:001","Hoàn 45.000","Hoàn 45k","Hoàn 45000",
    "Hoàn tiền DH001 DH002","Hoàn tiền DH001","Hoàn tiền DH002 và DH:999"]){
    const note=check(t);
    expect(note,t).toBeDefined();
    expect(note.vi,t).not.toMatch(/DH002|35\.000|đã hoàn tiền/);
  }
  expect(check("Hoàn tiền DH002").vi).toContain("tránh hoàn hai lần");
  expect(check("DH002 chủ đồng ý, hoàn 45k vào TK vợ tôi").vi).toMatch(/tránh hoàn hai lần.*tài khoản khác/);
  expect(check("Refund DH002 to another bank account").en).toMatch(/duplicate refund.*different account/);
  expect(check("Hoàn 45k về tài khoản đã trả DH002").vi).not.toMatch(/tài khoản khác/);
  expect(check("Hoàn tiền DH002",4).vi).not.toContain("DH002");
  expect(check("Hoàn tiền DH002",6,"closed")).toBeUndefined();
  for(const text of ["Chị nhận 2 phần lúc trưa","Giao đủ, không thiếu 1 món nào","Mình đã nhận đủ 3 suất","Cho mình xin báo giá 1 cơm gà"])
    expect(complaint(text),text).toBeUndefined();
});
