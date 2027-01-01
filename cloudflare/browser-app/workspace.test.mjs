import {fixtureBindings} from "./session-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import {randomBytes} from "node:crypto";
import {sqlite} from "./sqlite.mjs";
import {authorize, invitationRedirect} from "./auth.mjs";

const url = path=>new URL(path,"https://app.startupbot.ai");
test("Only a live personal thread in this workspace can recover a session-bound file review",async t=>{
  const first=sqlite(),second=sqlite(),temp=sqlite();
  t.after(()=>[first,second,temp].forEach(db=>db.close()));
  const alice=first.start("alice"),bob=second.start("bob");
  const guest=temp.start("guest",()=>{},undefined,undefined,undefined,true);
  const bot=async ws=>(await (await ws.handle(url("/api/bots"),"GET",{})).json()).bots[0];
  const {threadId}=await bot(alice);
  const access=(ws,id,session)=>ws.handle(url("/api/threads/"+id+"/knowledge-access?owner=forged"),"GET",
    {owner:"forged"},()=>assert.fail(),session);
  const ok=await access(alice,threadId,"current-session");
  assert.equal(ok.status,200);
  assert.equal(ok.headers.get("cache-control"),"private, no-store");
  assert.deepEqual(await ok.json(),{owner:"current-session"});
  assert.deepEqual(await (await access(alice,threadId,"rotated")).json(),{owner:"rotated"});
  assert.equal((await access(alice,threadId,null)).status,403);
  assert.equal((await access(guest,(await bot(guest)).threadId,"temporary")).status,403);
  for (const response of [await access(bob,threadId,"other"),await access(alice,"missing","current-session")]) {
    assert.equal(response.status,404);
    assert.deepEqual(await response.json(),{code:"knowledge_thread_unavailable"});
  }
});
test("Store remains portable and isolated, including after retry and a rejected restore",async t=>{
  const source=sqlite(),dest=sqlite(),other=sqlite();
  t.after(()=>[source,dest,other].forEach(x=>x.close()));
  const alice=source.start("alice"),bob=other.start("bob");
  let calls=0;
  const run=(w,path,method="GET",data={})=>w.handle(url(path),method,data,async (_i,input)=>{calls++;return "Reply "+input.length});
  const first=(await (await run(alice,"/api/bots")).json()).bots[0];
  assert.equal(first.name,"Ken");
  assert.equal(first.title,"CEO");
  assert.equal(first.chiefOfStaff,true);
  const path="/api/bots/"+first.id+"/messages";
  const data={text:"test",sendId:crypto.randomUUID()};
  const sent=await Promise.all([run(alice,path,"POST",data),run(alice,path,"POST",data)]);
  assert.deepEqual(sent.map(x=>x.status),[200,409]);
  assert.equal((await run(alice,path,"POST",data)).status,200);
  assert.equal(calls,1);
  assert.equal((await run(bob,path,"POST",data)).status,404);
  assert.throws(()=>source.start("bob"),/Invalid workspace/);
  assert.equal((await run(alice,"/api/routines","POST",{botId:first.id,name:"Review",prompt:"Review test",schedule:{type:"daily",time:"12:00"},enabled:false})).status,200);
  const snapshot=await (await run(alice,"/api/web/export")).json();
  assert.equal(snapshot.tables.messages.length,2);
  assert.equal(snapshot.tables.routines.length,1);
  assert.throws(()=>dest.import(snapshot,"bob"),/Wrong workspace/);
  dest.import(snapshot,"alice");
  assert.deepEqual(dest.read(),snapshot);
  assert.throws(()=>dest.import(snapshot,"alice"),/empty/);
  const after=dest.start("alice");
  assert.deepEqual(await (await run(after,"/api/bots")).json(),await (await run(alice,"/api/bots")).json());
  assert.equal((await run(after,path,"POST",data)).status,200);
  assert.equal(calls,1);
  assert.equal((await run(after,path,"POST",{...data,sendId:crypto.randomUUID()})).status,200);
  assert.equal(dest.read().tables.messages.length,4);
  assert.equal(source.read().tables.messages.length,2);
});
test("Verified device required, no tokens in client JSON, wrong session and foreign origins denied",async t=>{
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const env={WORKSPACES:fixtureBindings(),WEB_SECRET:randomBytes(32).toString("base64"), LOGIN:{limit:()=>({success:true})}, MUTATE:{limit:()=>({success:true})}};
  let sentMail=0;
  let verified=false,email="person@example.test";
  env.ACCOUNTS={fetch:async req=>{
    switch(new URL(req.url).pathname){
      case "/v1/device/start": return Response.json({code:"ABCDE00000",secret:"1".repeat(64)});
      case "/v1/device/poll": return Response.json({},{headers:{"set-auth-token":"fixture-credential"}});
      case "/v1/me": assert.equal(req.headers.get("Authorization"),"Bearer fixture-credential");return Response.json({user:{id:"account",email,emailVerified:verified}});
      case "/v1/friend-referral":
        assert.equal(req.headers.get("Authorization"), "Bearer fixture-credential");
        assert.deepEqual(await req.json(), {});
        return Response.json({ sender:email, code:"a".repeat(24), privateInfo:"hidden" });
      case "/v1/friend-invites":
        sentMail++;
        assert.equal(req.headers.get("x-inbox-language"),"vi");
        assert.equal(req.headers.get("Authorization"), "Bearer fixture-credential");
        assert.deepEqual(await req.json(), {sender:email,email:"friend@example.test",lang:"en"});
        return Response.json({accepted:true,private:"internal"},{status:202});
      case "/api/auth/sign-out":return Response.json({ok:true});
      default:throw Error("unexpected call");
    }
  }};
  const run=(path,cookie="",data,sid="",origin=url("/").origin)=>authorize(new Request(url(path),{method:data?"POST":"GET",headers:{cookie,origin,"x-startupbot-session":sid},body:JSON.stringify(data)}),env,()=>Response.json({ok:true}));
  assert.equal((await run("/api/bots")).status,401);
  assert.equal((await run("/api/web/start","",{email},"","https://example.org")).status,403);
  const start=await run("/api/web/start","",{email});
  const challenge=start.headers.get("set-cookie").split(";")[0];
  const grant = await start.json();
  assert.match(grant.sessionId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(grant,{code:"ABCDE00000",sessionId:grant.sessionId});
  const nextGrant = await (await run("/api/web/start","",{email})).json();
  assert.notEqual(grant.sessionId, nextGrant.sessionId);
  const poll=()=>run("/api/web/poll",challenge,{code:"ABCDE00000"});
  assert.equal((await poll()).status,401);
  verified=true;email="someone@example.test";assert.equal((await poll()).status,401);
  email="person@example.test";
  const response=await poll();
  assert.equal(response.status,200);
  const approval = await response.json();
  assert.equal(JSON.stringify(approval).includes("fixture-credential"),false);
  assert.ok(response.headers.getSetCookie().some(c=>c.startsWith("__Host-sb-referrals=;")));
  const header=response.headers.getSetCookie().find(c=>c.startsWith("__Host-sb-web="));
  assert.match(header,/Secure; HttpOnly; SameSite=Strict/);
  assert.equal(header.includes("fixture-credential"),false);
  const cookie=header.split(";")[0];
  const {id,webConnected}=await (await run("/api/auth/session",cookie)).json();
  assert.deepEqual(approval,{ok:true,sessionId:id});
  assert.equal(id, grant.sessionId);
  assert.equal(webConnected,false);
  const invite={sender:email,email:"friend@example.test",lang:"en"};
  assert.equal((await run("/api/web/friend-invites",cookie,invite,"old")).status,401);
  assert.equal((await run("/api/web/friend-invites",cookie,undefined,"old")).status,401);
  assert.deepEqual(await (await run("/api/web/friend-invites",cookie,undefined,id)).json(), {sender:email,code:"a".repeat(24)});
  const sent=await authorize(new Request(url("/api/web/friend-invites"),{
    method:"POST",headers:{cookie,origin:url("/").origin,"x-startupbot-session":id,"x-startupbot-invite-locale":"vi"},
    body:JSON.stringify(invite)
  }),env,()=>Response.json({ok:true}));
  assert.equal(sent.status,202);
  assert.deepEqual(await sent.json(),{accepted:true});
  assert.ok(id);
  assert.equal((await run("/api/bots",cookie,{},"old")).status,401);
  assert.equal((await run("/api/bots",cookie,{},id)).status,428);
  assert.equal((await run("/api/bots",cookie+"x")).status,401);
  now+=31*86400000;
  const renewal=await run("/api/auth/session",cookie+"; __Host-sb-referrals=linked");
  assert.equal(renewal.headers.getSetCookie().some(c=>c.startsWith("__Host-sb-referrals=")),false);
  const updated=renewal.headers.getSetCookie()[0].split(";")[0];
  assert.equal((await renewal.json()).expiresAt,now+180*86400000);
  assert.equal((await (await run("/api/auth/session",updated)).json()).id,id);
  verified=false;
  assert.equal((await run("/api/auth/session",updated)).status,401);
  verified=true;
  let logout;
  const body=new ReadableStream({
    async pull(controller) {
      logout=await run("/api/auth/logout",updated,{},id);
      controller.enqueue(new TextEncoder().encode(JSON.stringify(invite)));
      controller.close();
    }
  }, {highWaterMark:0});
  const pending=new Request(url("/api/web/friend-invites"),{
    method:"POST",headers:{cookie:updated,origin:url("/").origin,"x-startupbot-session":id},body,duplex:"half"
  });
  assert.equal((await authorize(pending,env,()=>Response.json({}))).status,401);
  assert.equal(sentMail,1);
  assert.ok(logout.headers.getSetCookie().some(c=>c.startsWith("__Host-sb-referrals=off;")));
  const removed=logout.headers.getSetCookie().filter(c=>c.includes("Max-Age=0"));
  assert.ok(removed.includes("__Host-sb-order=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0"));
  for(const old of [cookie,updated]) assert.equal((await run("/api/auth/session",old)).status,401);
  assert.deepEqual(removed.map(v=>v.split("=")[0]).sort(),[
    "__Host-sb-login","__Host-sb-web","__Host-sb-key","__Host-sb-openrouter",
    "__Host-sb-order","__Host-sb-apps","__Host-sb-app-link"
  ].sort());
});

test("existing web Ken gets CEO on read without rewriting custom roles or the stored snapshot", async t=>{
  const source=sqlite();
  t.after(()=>source.close());
  source.start("owner");
  for(const [title, expected] of [["","CEO"],["Founder","Founder"]]) {
    const snapshot=source.read(), row=snapshot.tables.agents[0];
    row.data=JSON.stringify({...JSON.parse(row.data),title});
    const restored=sqlite();
    t.after(()=>restored.close());
    restored.import(snapshot,"owner");
    const service=restored.start("owner");
    const response=await service.handle(url("/api/bots"),"GET",{});
    assert.equal((await response.json()).bots[0].title,expected);
    assert.equal(JSON.parse(restored.read().tables.agents[0].data).title,title);
    let instructions;
    await service.handle(url("/api/bots/"+row.id+"/messages"),"POST",
      {text:"Hello",sendId:crypto.randomUUID()},async prompt=>{instructions=prompt; return "Hi"});
    assert.ok(instructions.includes(expected));
  }
});

test("Stop is scoped to a send and keeps only the user's message even on late completion",async t=>{
  const db=sqlite();
  t.after(()=>db.close());
  const w=db.start("alice");
  const {bots:[bot]}=await (await w.handle(url("/api/bots"),"GET",{})).json();
  const path=url("/api/bots/"+bot.id+"/messages");
  const data={text:"hold",threadId:bot.threadId,sendId:crypto.randomUUID()};
  const stop=async args=>(await w.handle(url("/api/web/interrupt"),"POST",args)).json();
  let finish,signal;
  const pending=w.handle(path,"POST",data,async (...args)=>{
    signal=args.at(-1);
    return new Promise(resolve=>{finish=resolve;});
  });
  assert.equal((await stop({...data,threadId:"other"})).stopped,false);
  assert.equal((await stop({...data,sendId:"wrong"})).stopped,false);
  assert.equal(signal.aborted,false);
  assert.equal((await stop(data)).stopped,true);
  assert.equal(signal.aborted,true);
  const sent=await (await pending).json();
  assert.equal(sent.stopped,true);
  assert.equal(sent.message.text,data.text);
  finish("late");
  const retry=await w.handle(path,"POST",data,()=>assert.fail("duplicate"));
  assert.equal(retry.status,200);
  const next=await w.handle(path,"POST",{...data,sendId:crypto.randomUUID(),text:"next"},async (_,input)=>{
    assert.deepEqual(input.map(m=>m.text),["hold","next"]);
    return "ok";
  });
  assert.equal(next.status,200);
  assert.equal((await stop(data)).stopped,false);
});

test("the public web invite only redirects to signup on the canonical issuer", () => {
  const code = "f".repeat(24);
  const response = invitationRedirect("/invite/" + code + "/vi");
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"),
    "https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account#ref=" + code + "&lang=vi");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("set-cookie"), null);
  const compact = invitationRedirect("/K7N3Q8TX52");
  assert.equal(compact.status, 302);
  assert.equal(compact.headers.get("location"),
    "https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account#ref=K7N3Q8TX52");
  assert.equal(compact.headers.get("cache-control"), "private, no-store");
  for (const path of ["/K7N3Q8TX52/vi","/k7n3q8tx52","/K7N3Q8TX5","/K7N3Q8TX52&code=x","/invite//other", "/invite/" + code + "/vi/extra", "/invite/" + code + "/vi%26code=1"])
    assert.equal(invitationRedirect(path).status, 404);
});

test("new agents reserve the signed-in user's displayed mascot without changing the stored chief",async t=>{
  const db=sqlite();
  t.after(()=>db.close());
  const workspace=db.start("studio");
  const agents=async ()=>(await (await workspace.handle(url("/api/bots"),"GET",{})).json()).bots;
  const chief=(await agents())[0];
  const generated=[];
  for (let i=0;i<12;i++) {
    const response=await workspace.handle(url("/api/bots"),"POST",{name:"Studio "+i,reservedMascot:"animal-dog-2"});
    assert.equal(response.status,200);
    generated.push((await response.json()).bot.mascotBody.replace(/-[23]$/,""));
  }
  assert.equal(new Set(generated).size,12);
  assert.ok(!generated.includes("animal-dog"));
  assert.equal((await agents()).find(a=>a.id===chief.id).mascotBody,chief.mascotBody);
});
