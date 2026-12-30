import {expect,it,vi} from "vitest";
import {mobileZaloConnection} from "../../apps/ai-pilot/mobile-zalo-connection.mjs";
import {shopFixture} from "./zalo-shop-fixture.mjs";

it("flags a lost auto-reply receipt without exposing the conversation, looking up a ticket or replaying",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  let fixture;
  try{
    fixture=await shopFixture();
    const {activate,command,hook,event,bot,f}=fixture;
    f.settings.zaloInboxDesk=true;
    await f.reopen();
    const {thread,slot}=await activate();
    const row=await command("sync");
    await command("answers",{authority:row.authority,text:"Mấy giờ mở cửa = Mở cửa từ 8h đến 18h.",automatic:true,consent:true},row);
    bot.lose=true;
    const question="Shop ơi, mấy giờ mở cửa ạ?";
    await hook(event("private-buyer",question));
    await vi.waitFor(async()=>expect((await command("sync")).held?.orderId).toBe("answers"));
    const binding="a".repeat(64);
    const invalid={action:"answers",slot,thread,binding,revision:row.revision,authority:row.authority,consent:true,text:"Thiếu dấu bằng",automatic:false};
    expect(await mobileZaloConnection(invalid,async()=>({phase:"invalid_answers",privateData:"hidden"}))).toEqual({phase:"invalid_answers"});
    await expect(mobileZaloConnection({action:"desk",slot,thread,binding},async()=>({phase:"invalid_answers"}))).rejects.toThrow("shop_changed");
    const attention=()=>mobileZaloConnection({action:"attention",binding},request=>command(request.action));
    const mobile=await attention();
    expect(mobile.attention).toEqual({count:1,kind:"question",topic:"answerReview",id:expect.stringMatching(/^YC-held-/),thread});
    const desk=async()=>mobileZaloConnection({action:"desk",binding,slot,thread,focusTicket:mobile.attention.id},async request=>{
      expect(request.action).toBe("sync");
      expect(request).not.toHaveProperty("focusTicket");
      return command("sync");
    });
    await f.reopen();
    const held=await command("sync");
    const blocked=await desk();
    expect(blocked.desk).toMatchObject({answerReview:true,orders:[],tickets:[]});
    const other={id:"YC-other",state:"open",version:1,messages:[]};
    const readDesk=fields=>mobileZaloConnection({action:"desk",binding,slot,thread},async()=>({
      ...held,tickets:[other,{...other,id:"YC-sending",delivery:"unknown"},{...other,id:"YC-closed",state:"closed"}],...fields
    }));
    for(const change of [{},{held:undefined,providerPlan:false,limit:10,used:10}]){
      const {desk:{tickets}}=await readDesk(change);
      expect(tickets[0]).toMatchObject({canReply:false,draftOnly:true});
      for(const ticket of tickets.slice(1)){
        expect(ticket.canReply).toBe(false);
        expect(ticket.draftOnly).toBeUndefined();
      }
    }
    const paused=await readDesk({held:{role:"driver",orderId:"DH002"}});
    expect(paused.desk.sendingPaused).toBe(true);
    expect(paused.desk.answerReview).toBeUndefined();
    expect(paused.desk.tickets[0].draftOnly).toBe(true);
    const restored=await readDesk({held:undefined,providerPlan:false,limit:10,used:8});
    expect(restored.desk.sendingPaused).toBeUndefined();
    expect(restored.desk.tickets[0].canReply).toBe(true);
    expect(restored.desk.tickets[0].draftOnly).toBeUndefined();
    for(const privateValue of [question,"private-buyer",held.held.id])expect(JSON.stringify(blocked)).not.toContain(privateValue);
    await command("resolve",{id:held.held.id,verdict:"received",consent:true},held);
    expect((await desk()).desk).not.toHaveProperty("answerReview");
    expect((await attention()).attention).toBeUndefined();
    expect(bot.sent).toHaveLength(1);
  }finally{await fixture?.f.close();vi.unstubAllEnvs();}
});

it.each(["hold","cancel","failed"])("preserves an unconfirmed driver stop on mobile after %s without replay",async mode=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  let fixture;
  try{
    fixture=await shopFixture();
    const {activate,command,hook,event,bot,f}=fixture;
    const {thread,slot}=await activate();
    const desk=async()=>{
      const result=await mobileZaloConnection({binding:"a".repeat(64),slot,thread,action:"desk"},
        async b=>command(b.action,{slot:b.slot,thread:b.thread}));
      expect(result.desk).not.toHaveProperty("answerReview");
      return result.desk.orders[0];
    };
    for(const role of ["driver","kitchen"]){
      const invite=await command("invite",{role},await command("sync"));
      await hook(event(role,invite.code));
      await command("approveRole",{role,consent:true},await command("sync"));
    }
    for(const [who,text] of [["guest","1 cơm gà giao 23 Lê Lợi"],["guest","Chốt DH001-1"],["kitchen","Xong DH001"]])
      await hook(event(who,text));
    await vi.waitFor(async()=>expect((await command("sync")).orders[0].delivery.driver).toBe("sent"));
    expect((await desk()).driverDelivery).toBeUndefined();
    if(mode==="failed")await hook(event("driver","Đang giao DH001"));
    bot.lose=true;
    if(mode==="hold")await hook(event("guest","hủy đơn"));
    else if(mode==="failed")await hook(event("driver","Giao thất bại DH001"));
    else{
      const row=await command("sync"),order=row.orders[0];
      await command("step",{step:"cancel",id:order.id,orderRevision:order.revision,stopped:true,consent:true},row);
    }
    await vi.waitFor(async()=>expect((await desk()).driverDelivery).toBe("unknown"));
    await f.reopen();
    const blocked=await desk();
    expect(blocked).toMatchObject({id:"DH001",phase:mode==="cancel"?"cancelled":"shipping",
      hold:mode!=="cancel",driverDelivery:"unknown"});
    expect(blocked.canRetryDelivery).not.toBe(true);
    if(mode==="failed"){
      expect(blocked).toMatchObject({deliveryFailed:true,dispatched:true,canWriteOff:true});
      bot.lose=false;
      const row=await command("sync");
      await command("resolve",{id:row.held.id,verdict:"received",consent:true},row);
      expect((await desk()).canRetryDelivery).toBe(true);
      await command("removeRole",{role:"driver",consent:true},await command("sync"));
      const unlinked=await desk();
      expect(unlinked).toMatchObject({hold:true,deliveryFailed:true,canWriteOff:true});
      expect(unlinked.canRetryDelivery).not.toBe(true);
    }
    expect(bot.sent.filter(m=>m.chat_id==="room-driver")).toHaveLength(2);
  }finally{await fixture?.f.close();vi.unstubAllEnvs();}
});
