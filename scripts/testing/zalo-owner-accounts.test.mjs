import {startMobileFixture} from "./mobile-chat-fixture.mjs";
import {shopCommand} from "../../apps/ai-pilot/zalo-edge/tenant-auth.mjs";
import {it,expect,vi} from "vitest";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {storeFor} from "../../apps/ai-pilot/zalo-edge/store.mjs";
import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import {mobileZaloConnection} from "../../apps/ai-pilot/mobile-zalo-connection.mjs";

function fixture(allowPlan=false,defaultLimit=12,limit=1000,accountName=bot=>"Store "+bot){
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
    if(raw==="https://openapi.zalo.me/v2.0/oa/getoa"){
      expect(init.redirect).toBe("error");
      expect(init.method).toBe("GET");
      if(init.headers.access_token!=="oa-fixture")return Response.json({error:-1});
      return Response.json({error:0,data:{oaid:"88",name:"Cửa hàng mẫu"}});
    }
    const [,bot,op]=/\/bot(\d+):fixture\/(\w+)$/.exec(raw);
    const ok=result=>Response.json({ok:true,result});
    const body=JSON.parse(init.body);
    if(op==="getMe")return ok({id:bot,account_name:accountName(bot)});
    if(op==="getWebhookInfo")return ok({url:hooks.get(bot)?.url??""});
    if(op==="setWebhook"){hooks.set(bot,body);return ok({url:body.url,verification:{ok:true,url:body.url}});}
    if(op==="testWebhook")return ok({ok:true,url:hooks.get(bot)?.url});
    if(op==="deleteWebhook"){hooks.delete(bot);return ok({url:""});}
    if(op==="sendMessage"){sends.push({bot,...body});return ok({message_id:randomUUID()});}
    throw Error(op);
  };
  const create=()=>storeFor(ctx,env,provider,{active:async()=>true,allowPlan,limit,defaultLimit,parallel:2,rate:20,bind:async()=>{},release:async()=>{}});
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
  return {cmd,enroll,inbound,sends,execute:body=>service.command("test",body),restart(){service.shutdown();service=create();},close(){service.shutdown();db.close();}};
}

it("applies the mobile owner's chosen cap, checks fresh control permissions and disconnects only the selected bot",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture(true);
  try{
    const binding="a".repeat(64),slot="main";
    const send=body=>mobileZaloConnection({binding,slot,...body},async input=>{
      expect(input.binding).toBe(binding);
      const response=await f.execute(input);
      if(!response.ok)throw Error("rejected");
      return response.json();
    });
    const candidate=await send({action:"begin",token:"17:fixture",language:"vi"});
    expect(candidate).toMatchObject({allowPlan:true,providerPlan:true,limit:12,maxLimit:1000});
    const activate={action:"activate",termsVersion,id:candidate.id,accountId:candidate.accountId,consent:true,
      providerPlan:false,dailyLimit:5,acceptLimit:true};
    for(const extra of [{dailyLimit:0},{dailyLimit:1001},{dailyLimit:1.1},{acceptLimit:false},{providerPlan:true}])
      await expect(send({...activate,...extra})).rejects.toThrow();
    const {thread}=await send(activate);
    expect((await f.cmd("sync",{slot})).limit).toBe(5);
    await f.enroll("shop2","18",40000);
    const {desk}=await send({action:"desk",thread});
    expect(desk).toMatchObject({active:true,phase:"active",canManage:true});
    const control=(action,view)=>({action,thread,revision:view.revision,authority:view.authority,consent:true});
    const pause=control("pause",desk);
    for(const extra of [{consent:false},{slot:"shop2"},{thread:"stale"},{authority:desk.authority+1},{revision:0},
      {action:"reconnect"},{action:"disconnect",localOnly:true}])await expect(send({...pause,...extra})).rejects.toThrow();
    const readOnly=vi.fn(async()=>({...desk,canManage:false}));
    await expect(mobileZaloConnection({binding,slot,...pause},readOnly)).rejects.toThrow();
    expect(readOnly).toHaveBeenCalledTimes(1);
    expect(readOnly.mock.calls[0][0].action).toBe("sync");
    const {desk:paused}=await send(pause);
    expect(paused).toMatchObject({active:false,phase:"paused"});
    await expect(send(pause)).rejects.toThrow();
    const {desk:active}=await send(control("reconnect",paused));
    expect(active).toMatchObject({active:true,phase:"active"});
    await expect(send(control("disconnect",paused))).rejects.toThrow();
    expect(await send(control("disconnect",active))).toEqual({phase:"disconnected",slot,thread});
    expect((await f.cmd("overview")).accounts.map(a=>a.slot)).toEqual(["shop2"]);
  }finally{f.close();vi.unstubAllEnvs();}
});

it("reconciles a lost disconnect reply by listing the same owner's links without replay or exposing a replacement desk",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture(true);
  try{
    const binding="b".repeat(64),slot="main",actions=[];
    const {thread}=await f.enroll(slot,"17",45000);
    const identity={binding,account:"fixture@example.test"};
    const call=async input=>{
      actions.push(input.action);
      if(input.action==="identity")return identity;
      expect(input.binding).toBe(binding);
      const response=await f.execute(input);
      expect(response.ok).toBe(true);
      if(input.action==="disconnect")throw Error("lost response");
      return response.json();
    };
    const list=()=>mobileZaloConnection({action:"list"},call);
    const {desk}=await mobileZaloConnection({action:"desk",binding,slot,thread},call);
    expect((await list()).accounts).toMatchObject([{slot,thread}]);
    await expect(mobileZaloConnection({action:"disconnect",binding,slot,thread,
      revision:desk.revision,authority:desk.authority,consent:true},call)).rejects.toThrow("lost response");
    expect(await list()).toMatchObject({phase:"overview",binding,accounts:[]});
    const replacement=await f.enroll(slot,"18",40000);
    const fresh=await list();
    expect(fresh.accounts).toMatchObject([{slot,thread:replacement.thread}]);
    expect(replacement.thread).not.toBe(thread);
    expect(fresh).not.toHaveProperty("desk");
    expect(actions.slice(actions.indexOf("disconnect"))).toEqual(["disconnect","identity","overview","identity","overview"]);
    for(const accounts of [undefined,[{slot,phase:"active"}],[{thread,phase:"active"}]]){
      await expect(mobileZaloConnection({action:"list"},async b=>b.action==="identity"?identity:{phase:"overview",accounts}))
        .rejects.toMatchObject({status:503});
    }
  }finally{f.close();vi.unstubAllEnvs();}
});

it("opens a replyable question before a paused shop without dropping its count",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture();
  try{
    const first=await f.enroll("main","17",45000);
    const second=await f.enroll("shop2","18",60000);
    expect(await f.inbound("17","Cho hỏi có chỗ đậu xe không?","guest")).toBe(200);
    let row;
    await vi.waitFor(async()=>{
      row=await f.cmd("sync",{thread:first.thread});
      expect((row.queue.pending??0)+(row.queue.sending??0)).toBe(0);
    });
    await f.cmd("pause",{slot:row.slot,thread:row.thread,revision:row.revision,authority:row.authority,consent:true});
    expect(await f.cmd("attention")).toMatchObject({thread:first.thread,count:1});
    expect(await f.inbound("18","Cho hỏi có chỗ đậu xe không?","other")).toBe(200);
    expect(await f.cmd("attention")).toMatchObject({thread:second.thread,count:2,kind:"question"});
  }finally{f.close();vi.unstubAllEnvs();}
});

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

it("matches paper codes only for ambiguous shop names and keeps them stable after restart",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture(false,12,1000,id=>({"17":"Bếp Mây","18":"BẾP  MÂY","19":"Tiệm An"})[id]);
  try{
    await f.enroll("main","17",45000);
    await f.enroll("shop2","18",60000);
    await f.enroll("shop3","19",70000);
    const {accounts}=await f.cmd("overview");
    const codes=accounts.map(a=>a.shopCode);
    expect(codes).toEqual([...accounts.slice(0,2).map(a=>
      createHash("sha256").update(a.thread).digest("hex").slice(0,10).toUpperCase()),undefined]);
    expect(codes[0]).not.toBe(codes[1]);
    f.restart();
    for (const [index,{slot,thread}] of accounts.entries()) {
      expect((await f.cmd("sync",{thread})).shopCode).toBe(codes[index]);
      expect((await f.cmd("audit",{slot,thread})).shopCode).toBe(codes[index]);
    }
    expect((await f.cmd("overview")).accounts.map(a=>a.shopCode)).toEqual(codes);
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
    SHOPS:{getByName:()=>({action:(_owner,_session,b)=>shop.execute(b)})},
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
    const thread=reopened.accounts[0].thread;
    const select={action:"desk",binding,slot,thread};
    const oa={action:"oaConnect",binding,oaId:"88",accessToken:"oa-fixture",consent:true};
    expect((await post({...oa,consent:false})).status).toBe(400);
    expect((await post({...oa,accessToken:"17:fixture"})).status).toBe(400);
    expect((await post({...oa,oaId:"99"})).status).toBe(400);
    const linked=await send(oa);
    expect(JSON.stringify(linked)).not.toContain("oa-fixture");
    expect(linked.profiles[0]).toMatchObject({oaId:"88",name:"Cửa hàng mẫu"});
    const stored={action:"oaList",binding};
    shop.restart();
    expect(await send(stored)).toEqual(linked);
    const refresh={action:"oaRefresh",binding,oaId:"88",version:linked.profiles[0].version,consent:true};
    const updated=await send(refresh);
    expect(updated.profiles[0].version).not.toBe(refresh.version);
    expect((await post({...refresh,action:"oaDisconnect"})).status).toBe(409);
    expect((await send({...refresh,action:"oaDisconnect",version:updated.profiles[0].version})).profiles).toEqual([]);
    const sameBot=await send({action:"begin",binding,slot:reopened.slot,token:"17:fixture",language:"vi"});
    expect(sameBot).toMatchObject({phase:"active",slot,thread});
    expect((await send({action:"list"})).accounts).toHaveLength(1);
    const empty=await send(select);
    expect(empty.desk).toMatchObject({orders:[],automatic:false,stock:[]});
    const {authority,revision}=empty.desk;
    expect(empty.desk.pricing).toBe(true);
    await send({...select,action:"addProduct",authority,revision,consent:true,firstCatalog:true,
      product:{name:"Cơm gà",unit:"suất",price:45000,limit:10}});
    const afterWrite = async () => {
      const written = Date.now();
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(written), {interval: 2});
    };
    await afterWrite();
    expect(await shop.inbound("17","2 cơm gà tự lấy")).toBe(200);
    await vi.waitFor(()=>expect(shop.sends.some(x=>x.chat_id==="chat-same"&&x.text.includes("DH001-1"))).toBe(true));
    await afterWrite();
    expect(await shop.inbound("17","Chốt DH001-1")).toBe(200);
    await shop.inbound("17","Có chỗ đậu xe không?","guest");
    const {desk}=await send(select);
    expect(desk.stock[0]).toMatchObject({available:8,held:2,price:45000});
    expect(desk.orders[0]).toMatchObject({id:"DH001",total:90000,phase:"kitchen"});
    expect(desk.totals.gross).toBe(0);
    expect(desk.unitNames).toEqual({"suất":["portion","portions"]});
    expect(desk.orders[0].items[0]).toMatchObject({unit:"suất",name:"Cơm gà"});
    expect(JSON.stringify(desk)).not.toContain("chat-guest");
    const notice=await send({action:"attention"});
    expect(notice.attention).toMatchObject({id:desk.tickets[0].id,thread,kind:"question",count:1,topic:"parking"});
    expect(JSON.stringify(notice)).not.toMatch(/đậu xe|guest/);
    expect(desk.tickets).toHaveLength(1);
    const conflict=async body=>{
      const response=await post(body);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({error:"shop_changed"});
    };
    await conflict({...select,slot:"shop2"});
    const work={...select,action:"step",authority:desk.authority,revision:desk.revision,step:"ready",
      id:"DH001",orderAt:desk.orders[0].at,orderRevision:desk.orders[0].revision};
    expect((await post(work)).status).toBe(400);
    await conflict({...work,action:"recordReceipt",consent:true,amount:90000});
    const prepared=await send({...work,consent:true});
    expect(prepared.desk.orders[0].phase).toBe("shipping");
    expect((await shop.cmd("sync",{slot})).orders[0].phase).toBe("shipping");
    await conflict({...work,consent:true});
    const next=prepared.desk;
    await shop.cmd("step",{slot,thread,revision:next.revision,authority:next.authority,
      id:"DH001",orderAt:next.orders[0].at,orderRevision:next.orders[0].revision,step:"delivered"});
    const finished=await send({...select,revision:next.revision});
    expect(finished.desk.totals).toEqual({finished:1,gross:90000,received:0,unsettled:90000,cod:0,advances:0,refund:0});
    expect(finished.desk.stock[0]).toMatchObject({available:8,held:0});
    const done=finished.desk.orders[0];
    const collect={...select,action:"recordReceipt",id:done.id,orderAt:done.at,orderRevision:done.revision,
      revision:finished.desk.revision,authority:finished.desk.authority,amount:90000,consent:true};
    expect((await post({...collect,consent:false})).status).toBe(400);
    expect((await post({...collect,amount:0})).status).toBe(400);
    await conflict({...collect,orderAt:done.at+1});
    await conflict({...collect,amount:90001});
    await conflict({...collect,amount:89999});
    const paid=await send(collect);
    expect(paid.desk.orders[0].paid).toBe(90000);
    expect(paid.desk.totals).toMatchObject({finished:1,gross:90000,received:90000,unsettled:0});
    await conflict(collect);
    const again=await shop.cmd("sync",{slot});
    expect(again.orders[0].settled).toBe(90000);
    const ticket=paid.desk.tickets[0];
    const reply={...select,action:"ticketReply",id:ticket.id,ticketVersion:ticket.version,
      revision:paid.desk.revision,authority:paid.desk.authority,text:"Có chỗ đậu xe.",consent:true};
    await send(reply);
    await conflict(reply);
    expect((await send({action:"attention",binding})).attention).toBeUndefined();
    await vi.waitFor(()=>expect(shop.sends.filter(x=>x.text==="Có chỗ đậu xe." && x.chat_id==="chat-guest")).toHaveLength(1));
    expect(app.generations).toHaveLength(0);
  }finally{shop.close();await app.close();vi.unstubAllEnvs();}
});
