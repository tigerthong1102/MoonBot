import {startMobileFixture} from "./mobile-chat-fixture.mjs";
import {shopCommand} from "../../apps/ai-pilot/zalo-edge/tenant-auth.mjs";
import {it,expect,vi} from "vitest";
import {randomBytes,randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {storeFor} from "../../apps/ai-pilot/zalo-edge/store.mjs";
import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";

function fixture(allowPlan=false,defaultLimit=12,limit=1000){
  const db=new DatabaseSync(":memory:");
  const sql={exec(text,...fields){
    const rows=!fields.length&&!/^(?:SELECT|PRAGMA|WITH)/i.test(text)?(db.exec(text),[]):
      db.prepare(text).all(...fields.map(f=>f instanceof ArrayBuffer?new Uint8Array(f):f));
    return {toArray:()=>rows,one:()=>rows[0],[Symbol.iterator]:()=>rows[Symbol.iterator]()};
  }};
  const ctx={storage:{sql,getAlarm:async()=>null,setAlarm:async()=>{},transactionSync(fn){
    db.exec("BEGIN");
    try{const result=fn();db.exec("COMMIT");return result;}catch(error){db.exec("ROLLBACK");throw error;}
  }},waitUntil(){}};
  const env={STORE_KEY:randomBytes(32).toString("base64"),ORIGIN:"https://example.test",STORE_ID:"qa",INBOX_MODE:"direct"};
  const hooks=new Map(),sends=[];
  const provider=async(raw,init)=>{
    const [,bot,op]=/\/bot(\d+):fixture\/(\w+)$/.exec(raw);
    const ok=result=>Response.json({ok:true,result});
    const body=JSON.parse(init.body);
    if(op==="getMe")return ok({id:bot,account_name:"Store "+bot});
    if(op==="getWebhookInfo")return ok({url:hooks.get(bot)?.url??""});
    if(op==="setWebhook"){hooks.set(bot,body);return ok({url:body.url,verification:{ok:true,url:body.url}});}
    if(op==="testWebhook")return ok({ok:true,url:hooks.get(bot)?.url});
    if(op==="deleteWebhook"){hooks.delete(bot);return ok({url:""});}
    if(op==="sendMessage"){sends.push({bot,...body});return ok({message_id:randomUUID()});}
    throw Error(op);
  };
  const create=()=>storeFor(ctx,env,provider,{allowPlan,limit,defaultLimit,parallel:2,rate:20,bind:async()=>{},release:async()=>{}});
  let service=create();
  const cmd=async(action,body={},status=200)=>{
    const r=await service.command("test",{action,...body}),data=await r.json();
    expect(r.status,action+" "+data?.error?.code).toBe(status);
    return data;
  };
  async function enroll(slot,bot,price){
    const {id,accountId}=await cmd("begin",{slot,token:bot+":fixture"});
    return cmd("activate",{slot,id,accountId,termsVersion,consent:true,automation:true,shop:{
      products:[{name:"Cơm gà",unit:"suất",price,limit:10}],fee:0,
    }});
  }
  async function inbound(bot,text,who="same",auth=bot){
    const r=await service.fetch(new Request(hooks.get(bot).url,{method:"POST",
      headers:{"content-type":"application/json","x-bot-api-secret-token":hooks.get(auth).secret_token},
      body:JSON.stringify({event_name:"message.text.received",message:{message_id:randomUUID(),date:Date.now(),from:{id:who,is_bot:false},
        chat:{id:"chat-"+who,chat_type:"PRIVATE"},text:"Đồng ý cho bot xử lý đơn: "+text}})}));
    return r.status;
  }
  return {cmd,enroll,inbound,sends,restart(){service.shutdown();service=create();},close(){service.shutdown();db.close();}};
}

it("keeps two bots under one owner separate across alerts, replies, duplicate order numbers, totals and disconnect",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture(),{cmd,enroll,inbound,sends}=f;
  try{
    expect(await cmd("sync")).toMatchObject({phase:"off",slot:"main"});
    const first=await enroll("main","17",45000);
    expect(first).toMatchObject({phase:"active",addSlot:"shop2"});
    const other=await enroll(first.addSlot,"18",60000);
    expect(other).toMatchObject({phase:"active",slot:"shop2"});
    expect((await cmd("sync")).accounts.map(x=>x.bot)).toEqual(["17","18"]);
    expect(await inbound("17","kiểm tra","same","18")).toBe(403);
    expect(await inbound("18","Cho hỏi có chỗ đậu xe không?","guest")).toBe(200);
    const note=await cmd("attention");
    expect(note).toMatchObject({thread:other.thread,kind:"question",count:1});
    const t=await cmd("sync",{thread:note.thread});
    expect(t.slot).toBe("shop2");
    expect((await cmd("sync",{slot:"main"})).ticketTotal).toBe(0);
    const reply={id:note.id,thread:t.thread,ticketVersion:t.tickets[0].version,authority:t.authority,text:"Chỗ đậu xe ở sân sau.",consent:true};
    await cmd("ticketReply",{...reply,slot:"main"},409);
    await cmd("ticketReply",{...reply,slot:"shop2"});
    await vi.waitFor(()=>expect(sends.some(x=>x.bot==="18"&&x.chat_id==="chat-guest"&&x.text.includes("sân sau"))).toBe(true));
    expect(sends.some(x=>x.bot==="17"&&x.chat_id==="chat-guest")).toBe(false);
    expect(sends.at(-1).text).toBe(reply.text);
    for(const [slot,bot,total] of [["main","17",90000],["shop2","18",120000]]){
      expect(await inbound(bot,"2 cơm gà tự lấy")).toBe(200);
      expect(await inbound(bot,"Chốt DH001-1")).toBe(200);
      let r=await cmd("sync",{slot});
      expect(r.orders[0]).toMatchObject({id:"DH001",total,phase:"kitchen"});
      for(const step of ["ready","delivered"])r=await cmd("step",{slot,step,id:"DH001",thread:r.thread,revision:r.revision,orderAt:r.orders[0].at,orderRevision:r.orders[0].revision,authority:r.authority});
    }
    await vi.waitFor(()=>expect(sends.some(x=>x.bot==="17"&&x.text.includes("90.000"))).toBe(true));
    expect(sends.some(x=>x.bot==="18"&&x.text.includes("90.000"))).toBe(false);
    const report=await cmd("report",{period:"all"});
    expect(report.totals).toMatchObject({gross:210000,received:0});
    expect(report.accounts.map(a=>a.summary.gross).sort((a,b)=>a-b)).toEqual([90000,120000]);
    f.restart();
    expect((await cmd("overview")).totals.gross).toBe(210000);
    const r=await cmd("sync",{slot:"main"});
    await cmd("disconnect",{slot:"main",thread:r.thread,revision:r.revision,consent:true});
    expect(await cmd("sync")).toMatchObject({slot:"shop2",phase:"active"});
    expect((await cmd("report",{period:"all"})).totals.gross).toBe(210000);
    expect(await inbound("18","Xin hỏi có chỗ đậu xe không?","new")).toBe(200);
    expect((await cmd("attention")).thread).toBe(other.thread);
  }finally{f.close();vi.unstubAllEnvs();}
});

it("allocates only the next slot, restores bots beyond the personal history cap and reuses vacancies safely",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture();
  try{
    let next="main";
    for(let i=0;i<100;i++){
      expect(next).toBe(i?"shop"+(i+1):"main");
      next=(await f.enroll(next,String(i+17),50000)).addSlot;
    }
    expect(next).toBe("shop101");
    f.restart();
    expect(await f.inbound("116","Xin hỏi về chỗ đỗ xe","guest")).toBe(200);
    const overview=await f.cmd("sync");
    expect(overview.accounts).toHaveLength(100);
    expect(overview.addSlot).toBe(next);
    const snapshot=(await f.cmd("overview")).snapshot;
    expect(await f.cmd("overview",{snapshot})).toMatchObject({unchanged:true});
    expect(await f.inbound("17","Xin hỏi có chỗ đỗ xe","new")).toBe(200);
    expect((await f.cmd("overview",{snapshot})).snapshot).not.toBe(snapshot);
    expect(overview.accounts.at(-1)).toMatchObject({slot:"shop100",bot:"116",messages:1});
    expect((await f.cmd("attention")).count).toBe(2);
    await f.cmd("begin",{slot:"shop999999",token:"125:fixture"},404);
    await f.cmd("disconnect",{consent:true},404);
    await f.cmd("sync",{thread:"not-a-linked-account"},409);
    const stale=await f.cmd("sync",{slot:"shop9"});
    await f.cmd("disconnect",{slot:stale.slot,thread:stale.thread,revision:stale.revision,consent:true});
    expect((await f.cmd("overview")).addSlot).toBe("shop9");
    const replacement=await f.enroll("shop9","127",52000);
    expect(replacement.thread).not.toBe(stale.thread);
    await f.cmd("sync",{slot:"shop9",thread:stale.thread},409);
    expect((await f.cmd("overview")).accounts).toHaveLength(100);
    await vi.waitFor(()=>expect(f.sends.some(m=>m.bot==="116"&&m.text.endsWith("— Ken"))).toBe(true));
  }finally{f.close();vi.unstubAllEnvs();}
},30000);

it("uses the approved Zalo plan beyond 12 sends without changing another shop's chosen cap",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture(true,12,12);
  try{
    for(const [slot,bot] of [["main","31"],["shop2","32"]]){
      const {id,accountId,allowPlan,maxLimit}=await f.cmd("begin",{slot,token:bot+":fixture"});
      expect(allowPlan).toBe(true);
      expect(maxLimit).toBe(12);
      const a={slot,id,accountId,termsVersion,consent:true,inboxOnly:true,automation:false};
      await f.cmd("activate",{...a,providerPlan:true},409);
      await f.cmd("activate",{...a,providerPlan:true,dailyLimit:1,acceptLimit:true},409);
      await f.cmd("activate",{...a,acceptLimit:true,...(slot==="main"?{providerPlan:true}:{dailyLimit:1})});
    }
    f.restart();
    for(let i=0;i<13;i++)expect(await f.inbound("31","Còn chỗ không?","a"+i)).toBe(200);
    for(let i=0;i<2;i++)expect(await f.inbound("32","Có chỗ đỗ xe?","b"+i)).toBe(200);
    await vi.waitFor(()=>expect(f.sends.filter(e=>e.bot==="31")).toHaveLength(13));
    expect(f.sends.filter(e=>e.bot==="32")).toHaveLength(1);
    expect(await f.cmd("sync",{slot:"main"})).toMatchObject({providerPlan:true,used:13});
    expect(await f.cmd("sync",{slot:"shop2"})).toMatchObject({limit:1,used:1,queue:{pending:1}});
  }finally{f.close();vi.unstubAllEnvs();}
});

it("settles a disconnected secondary shop after a cold start without contacting the former customer",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture();
  try{
    await f.enroll("main","17",40000);
    await f.enroll("shop2","18",45000);
    await f.inbound("18","2 cơm gà tự lấy");
    await f.inbound("18","Chốt DH001-1");
    await vi.waitFor(async()=>expect((await f.cmd("sync",{slot:"shop2"})).queue.sent).toBe(2));
    const shop=await f.cmd("sync",{slot:"shop2"});
    await f.cmd("disconnect",{slot:shop.slot,thread:shop.thread,revision:shop.revision,consent:true});
    f.restart();
    const before=(await f.cmd("statement",{period:"all"})).accounts.find(a=>a.slot==="shop2");
    const form={period:"all",book:before.book,id:"DH001",consent:true};
    const sold=await f.cmd("reconcileOffline",{...form,resolution:"delivered",amount:0,version:before.offline[0].version});
    expect(sold.totals).toMatchObject({gross:90000,received:0});
    const payment={...form,amount:90000,version:sold.accounts.find(a=>a.book===before.book).orders[0].version};
    f.restart();
    expect((await f.cmd("collect",payment)).totals).toMatchObject({gross:90000,received:90000});
    await f.cmd("collect",payment,409);
    expect(f.sends).toHaveLength(2);
  }finally{f.close();vi.unstubAllEnvs();}
});

it("connects through the mobile account without a web login and shows the same shop after reopening",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const app=await startMobileFixture(), shop=fixture(true);
  const limit=async()=>({success:true});
  const env={ORIGIN:"https://shops.example.test",STORE_KEY:randomBytes(32).toString("base64"),
    SHOPS:{getByName:()=>({action:async(_owner,_session,b)=>Response.json(await shop.cmd(b.action,b))})},
    ACCESS:{limit},LOGIN:{limit}};
  try{
    app.behavior.shopConnection=(body,user,session)=>shopCommand(env,user.id,session,body,user.email);
    const email="alice@example.test";
    await app.call("/code",null,{email});
    const {token}=await (await app.call("/login",null,{client:"companion",desktopDrafts:"deny",email,otp:"12345678"})).json();
    const post=(body,bearer=token)=>fetch(app.url+"/api/connections/zalo",{method:"POST",headers:{
      authorization:"Bearer "+bearer,"content-type":"application/json"},body:JSON.stringify(body)});
    const send=async b=>{
      const response=await post(b);
      const data=await response.json();
      expect(response.status,b.action+" "+data.error).toBe(200);
      expect(JSON.stringify(data)).not.toContain("17:fixture");
      return data;
    };
    expect((await post({action:"list"},"")).status).toBe(401);
    const {slot,binding,account,accounts}=await send({action:"list"});
    expect({account,accounts,slot}).toEqual({account:email,accounts:[],slot:"main"});
    expect((await post({action:"disconnect",slot,binding})).status).toBe(400);
    const candidate=await send({action:"begin",token:"17:fixture",slot,binding,language:"vi"});
    expect(candidate).toMatchObject({phase:"candidate",name:"Store 17",accountId:"17",termsVersion,providerPlan:true});
    expect(candidate.terms.join(" ")).toContain("quyền");
    expect((await shop.cmd("sync")).phase).toBe("off");
    const confirm={action:"activate",slot,binding,termsVersion,id:candidate.id,accountId:candidate.accountId,providerPlan:true};
    expect((await post(confirm)).status).toBe(400);
    expect((await shop.cmd("sync")).phase).toBe("off");
    const normal=app.behavior.shopConnection;
    app.behavior.shopConnection=()=>Response.json({error:{code:"shop_managed"}},{status:409});
    expect(await send({...confirm,consent:true})).toEqual({phase:"managed",slot});
    app.behavior.shopConnection=normal;
    expect((await shop.cmd("sync")).phase).toBe("off");
    const active=await send({...confirm,consent:true});
    expect(active).toMatchObject({phase:"active",slot});
    expect((await shop.cmd("sync")).authorization.mode).toBe("ready");
    const reopened=await send({action:"list"});
    expect(reopened.accounts).toEqual([expect.objectContaining({name:"Store 17",phase:"active"})]);
    expect(reopened.slot).toBe("shop2");
    expect(app.generations).toHaveLength(0);
  }finally{shop.close();await app.close();vi.unstubAllEnvs();}
});
