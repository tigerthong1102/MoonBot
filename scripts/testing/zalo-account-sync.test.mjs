import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";
import { zaloSetupCommand } from "../../shared/zalo-command.mjs";

it("recognizes direct connection requests without hijacking questions or pasted material", () => {
  for (const text of ["Hãy cài đặt StartupBot vào Zalo", "ket noi zalo","Ken ơi, cài Zalo vào giúp mình nhé","Tôi muốn cài Zalo", "Tôi muốn StartupBot cài Zalo vào", "Ken ơi, hãy tự động cài Zalo cho mình nhé", "Hãy cài Zalo trên điện thoại","StartupBot cài Zalo vào","muon cai zalo vao startupbot","Cài giúp tôi Zalo","Ken, kết nối Zalo với StartupBot","Mình muốn cài đặt Ken vào Zalo", "Cài Startup Bot vào Zalo!", "Connect Zalo", "/zalo"]) expect(zaloSetupCommand(text),text).toBe(true);
  for (const text of ["Tại sao cài Zalo?","Ken ơi, đừng cài Zalo","Tôi muốn cài Zalo không?","Em cần biết cách cài Zalo","Cài Zalo rồi nhắn khách","cài Zalo vào 123:token", "Không kết nối Zalo", "Cách cài đặt StartupBot vào Zalo", "Kết nối Zalo\n123:dummy", "connect zalo?", "reinstall Zalo", "Đừng cài Zalo"]) expect(zaloSetupCommand(text),text).toBe(false);
});

it("syncs synthetic Zalo messages across three sessions, deduplicates, isolates owners and charges nothing", async () => {
  const fixture = await startMobileFixture();
  try {
    fixture.settings.mobileAccountChat = true;
    const account = "alice", web = await fixture.login(account);
    const bearer = randomUUID(), email = "alice@example.test";
    fixture.tokens.set(bearer,{ id:account,email,emailVerified:true });
    const login = await fixture.call("/login",null,{ client:"desktop-account",account,email },{ headers:{ authorization:"Bearer "+bearer } });
    expect(login.status).toBe(200);
    const desktop = login.headers.get("set-cookie").split(";")[0];
    const nativeLogin = async (name) => {
      const email = name + "@example.test";
      await fixture.call("/code",null,{email});
      const login = await fixture.call("/login",null,{client:"companion",desktopDrafts:"deny",email,otp:"12345678"});
      return (await login.json()).token;
    };
    const mobile = await nativeLogin(account);
    const request = (token,path,body) => fetch(fixture.url+path,{ method:body?"POST":"GET",
      headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:body && JSON.stringify(body) });
    const bot = (await (await request(mobile,"/api/bots")).json()).bots[0], thread = bot.threadId;
    const url = "/api/threads/"+thread+"/messages", sendUrl = "/api/bots/"+bot.id+"/messages";
    const load = async cookie => (await fixture.call("/sync",cookie,{account,thread})).json();
    const send = async (cookie,prompt,target=thread) => {
      const body = {account,thread:target,id:randomUUID(),save:true,prompt,language:"vi",provider:"managed"};
      const result = await fixture.call("/send",cookie,body);
      const event = await result.text();
      expect(result.status,event).toBe(200);
      expect(event).toContain("complete");
      return body;
    };
    await send(desktop,"Hãy cài đặt StartupBot vào Zalo");
    const first = await load(web);
    expect(first.turns[0].answer).toContain("giả lập");
    const alternate = {model:"fixture/alternate",maxOutput:37,maxPromptUsdPerMillion:0.5,maxOutputUsdPerMillion:2};
    fixture.config.mobileModels = [alternate];
    fixture.save();
    const {historyGeneration,threadInstance} = await (await request(mobile,url)).json();
    const nativeSend = {threadId:thread,sendId:randomUUID(),text:"Zalo thử: Tiệm mở đến mấy giờ?",model:alternate.model};
    const scoped = {...nativeSend,account,historyGeneration,threadInstance};
    const scopedUrl = "/api/bots/"+bot.id+"/scoped-messages";
    for(let i=0;i<2;i++) expect((await request(mobile,scopedUrl,scoped)).status).toBe(200);
    expect((await request(mobile,sendUrl,nativeSend)).status).toBe(200);
    expect((await request(mobile,scopedUrl,{...scoped,model:fixture.config.model})).status).toBe(409);
    expect((await request(mobile,sendUrl,{...nativeSend,text:"Zalo thử: Có giao hàng không?"})).status).toBe(409);
    const replay = {account,thread,id:nativeSend.sendId,save:true,prompt:nativeSend.text,model:nativeSend.model};
    expect((await fixture.call("/send",web,replay)).status).toBe(200);
    expect((await fixture.call("/send",web,{...replay,model:fixture.config.model})).status).toBe(409);
    const second=await load(desktop);
    expect(second.revision).not.toBe(first.revision);
    expect(second.turns).toHaveLength(2);
    expect(second.turns[1].answer).toContain("18 giờ");
    const third=await send(web,"Zalo thử: Có giao hàng không?");
    expect((await fixture.call("/send",web,third)).status).toBe(200);
    const last = await load(desktop);
    expect((await (await fixture.call("/sync",web,{account,thread,revision:last.revision})).json()).unchanged).toBe(true);
    expect((await fixture.call("/send",web,{...third,id:randomUUID(),prompt:"Zalo thử: token=demo"})).status).toBe(400);
    for (const prompt of ["Zalo thử: ", "Zalo thử: cơm gà\nhủy","Zalo thử: "+"x".repeat(501)]) {
      expect((await fixture.call("/send",web,{...third,id:randomUUID(),prompt})).status).toBe(400);
    }
    expect(last.turns).toHaveLength(3);
    expect((await load(web)).turns).toEqual(last.turns);
    const page=await (await request(mobile,url)).json();
    expect(page.messages.map(m=>m.text)).toEqual(last.turns.flatMap(t=>[t.prompt,t.answer]));
    expect(page.messages.at(-1).text).toContain("14 giờ");
    expect(last.zaloTrial).toBe(true);
    const click = { account, thread, save:true, id:randomUUID(), historyGeneration:last.historyGeneration };
    const reply = await fixture.call("/zalo-trial",desktop,click);
    expect(reply.status).toBe(200);
    expect(await reply.text()).toContain("Zalo Bot");
    expect((await load(web)).turns).toHaveLength(4);
    expect((await (await request(mobile,url)).json()).messages.at(-1).text).toContain("Zalo Bot");
    expect((await fixture.call("/zalo-trial",desktop,{...click,id:randomUUID(),save:false})).status).toBe(404);
    const fromPhone = async text => {
      const m={threadId:thread,sendId:randomUUID(),text:"Zalo thử: "+text};
      expect((await request(mobile,sendUrl,m)).status).toBe(200);
      expect((await request(mobile,sendUrl,m)).status).toBe(200);
    };
    await send(desktop,"Quản lý đơn hàng Zalo");
    expect((await load(web)).turns.at(-1).answer).toContain("Quầy đơn");
    await fromPhone("2 cơm gà");
    expect((await load(web)).turns.at(-1).answer).toContain("địa chỉ");
    await send(web,"Zalo thử: 12 Lê Lợi, Quận 1");
    expect((await load(desktop)).turns.at(-1).answer).toContain("105.000 ₫");
    await fromPhone("Chốt DH001-2");
    expect((await load(web)).turns.at(-1).answer).toContain("Bếp chính");
    await send(desktop,"Zalo thử: Bếp xong DH001");
    expect((await (await request(mobile,url)).json()).messages.at(-1).text).toContain("Thu hộ 105.000 ₫");
    await fromPhone("Đã giao DH001");
    expect((await load(desktop)).turns.at(-1).answer).toContain("hoàn tất");
    expect((await load(desktop)).turns).toEqual((await load(web)).turns);
    const other = await nativeLogin("bob");
    expect((await request(other,url)).status).toBe(404);
    expect((await request(other,sendUrl,nativeSend)).status).toBe(404);
    expect((await fixture.call("/sync",await fixture.login("bob"),{account,thread})).status).toBe(409);
    expect((await fixture.call("/send",web,{...third,prompt:"Zalo thử: khác"})).status).toBe(409);
    const shift=randomUUID();
    await send(web,"Zalo thử: Ca trưa 100 đơn",shift);
    await send(desktop,"Zalo thử: Chạy hết ca",shift);
    const report=await (await fixture.call("/sync",web,{account,thread:shift})).json();
    expect(report.turns.at(-1).answer).toContain("90 hoàn tất · 10 cần duyệt");
    expect(report.turns.at(-1).answer).toContain("9.225.000 ₫");
    await send(web,"Zalo thử: Nhắc khách",shift);
    await send(desktop,"Zalo thử: Sổ ca",shift);
    const after=await (await fixture.call("/sync",desktop,{account,thread:shift})).json();
    expect(after.turns.at(-1).answer).toContain("570 tin mẫu");
    expect(fixture.generations).toEqual([]);
    expect(fixture.behavior.keyCalls).toBe(0);
    expect((await fixture.call("/delete",web,{account,thread})).status).toBe(200);
    expect((await load(desktop)).turns).toEqual([]);
    expect((await request(mobile,url)).status).toBe(404);
  } finally { await fixture.close(); }
});
