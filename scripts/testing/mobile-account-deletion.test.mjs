import {test,expect} from "vitest";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";
test("verified closure leaves an independently readable pending receipt",async()=>{
 const f=await startMobileFixture();
 try {
 const a=await f.login("alice"), b=await f.login("bob"), account="alice";
 const call=(op,c,data)=>f.call("/account-deletion/"+op,c,{account,...data});
 expect((await call("start",a)).status).toBe(404);
 f.settings.accountDeletionReview=true;
 const {receipt}=await (await call("start",a)).json();
 expect(receipt).toBeTruthy();
 const data={receipt,otp:"12345678",confirm:"erase-personal-gateway-data-and-request-account-review"};
 expect((await call("confirm",b,data)).status).toBe(409);
 expect((await call("confirm",a,{...data,confirm:false})).status).toBe(400);
 const r=await call("confirm",a,data);
 expect(r.status,await r.clone().text()).toBe(202);
 const result=await r.json();
 expect(result.state).toBe("external_review_required");
 expect(result.gateway).toBe("access_revoked_active_chat_removed");
 expect(result.pending).toContain("web-pins-and-notes");
 expect(deletionQueue(f.ledger.db)[0].pending).toContain("web-pins-and-notes");
 f.settings.accountDeletionReview=false;
 const restarted=new Ledger(f.file);
 try {
   expect(accountDeletion(restarted,{}).receipt(receipt)).toEqual(result);
   expect(restarted.db.prepare("SELECT proof FROM account_deletions").get().proof).not.toBe(receipt);
 } finally {restarted.db.close()}
 expect(await (await f.call("",null)).text()).toContain('id="receiptPanel">');
 f.settings.accountDeletionReview=true;
 expect(await (await call("receipt",null,{receipt})).json()).toEqual(result);
 expect((await call("start",a)).status).toBe(401);
 expect((await call("start",b,{account:"bob"})).status).toBe(200);
 } finally {await f.close()}
});

import {Ledger} from "../../apps/ai-pilot/ledger.mjs";
import {accountDeletion,deletionQueue} from "../../apps/ai-pilot/account-deletion.mjs";
async function setup(work) {
 const f=await startMobileFixture(), peer=new Ledger(f.file);
 try {
   f.settings.accountDeletionReview=true;
   const cookie=await f.login("alice");
   const call=(op,data={})=>f.call("/account-deletion/"+op,cookie,{account:"alice",...data});
   const begin=async()=>({...await (await call("start")).json(),otp:"12345678",confirm:"erase-personal-gateway-data-and-request-account-review"});
   await work({f,peer,cookie,call,begin,db:peer.db});
 } finally {peer.db.close();await f.close()}
}
test("peer logout during fresh verification rolls back admission",()=>setup(async({f,db,call,begin})=>{
 const body=await begin();
 let reads=0;
 f.behavior.beforeMe=()=>{if(++reads===2) db.exec("DELETE FROM mobile_sessions WHERE owner='alice'")};
 expect((await call("confirm",body)).status).toBe(401);
 expect(deletionQueue(db)).toEqual([]);
}));
test("expiry and pending checkout prevent irreversible cleanup",()=>setup(async({peer,f,db,call,begin})=>{
 const body=await begin();
 db.exec("UPDATE deletion_challenges SET expires=0");
 expect((await call("confirm",body)).status).toBe(409);
 const next=await begin();
 peer.issue("alice");
 peer.order("alice","topup",f.config,crypto.randomUUID());
 expect((await call("confirm",next)).status).toBe(409);
 expect(deletionQueue(db)).toEqual([]);
}));
for(const phase of ["preparing","dispatched"]) test("closure during "+phase+" preserves charges and other owners",()=>setup(async({f,peer,db,cookie,call,begin})=>{
 f.grant("alice");
 const thread=crypto.randomUUID(),id=crypto.randomUUID();
 db.prepare("INSERT INTO mobile_threads VALUES ('bob',?,'shared name',0)").run(thread);
 const body=await begin();
 const pause=Promise.withResolvers(),resume=Promise.withResolvers();
 f.behavior.delay=60000;
 if(phase==="preparing") f.behavior.beforeKey=()=>{pause.resolve();return resume.promise};
 else f.behavior.onProviderStream=stream=>pause.resolve(stream);
 const sent=f.call("/send",cookie,{account:"alice",thread,id,prompt:"fixture",save:true}).then(r=>r.text());
 const stream=await pause.promise;
 let response;
 try {response=await call("confirm",body)} finally {resume.resolve();stream?.finish()}
 await sent;
 expect(response.status,await response.clone().text()).toBe(202);
 expect(db.prepare("SELECT owner FROM mobile_threads").all()).toEqual([{owner:"bob"}]);
 expect(db.prepare("SELECT secret FROM users WHERE id='alice'").get().secret).toBeNull();
 expect(db.prepare("SELECT spent FROM grants WHERE owner='alice'").get().spent).toBe(phase==="preparing"?0:100);
 expect(f.generations.length).toBe(phase==="preparing"?0:1);
 expect(()=>peer.issue("alice")).toThrow();
 expect(deletionQueue(db)).toHaveLength(1);
 expect((await f.call("/code",null,{email:"alice@example.test"})).ok).toBe(true);
 expect((await f.call("/login",null,{email:"alice@example.test",otp:"12345678"})).status).toBe(403);
}));

import {payments} from "../../apps/ai-pilot/payments.mjs";
test("late duplicate checkout cannot restore the private link after payment and closure",()=>setup(async({f,peer,db,call,begin})=>{
 peer.issue("alice");
 const order=peer.order("alice","topup",f.config,crypto.randomUUID());
 const release=Promise.withResolvers();
 let count=0;
 const pay=payments(peer,{stripeKey:"sk_test_fixture",origin:f.url},async()=>{
   if(++count===2) await release.promise;
   return Response.json({livemode:false,id:"cs_test_fixture",url:"https://checkout.stripe.com/private"});
 });
 const first=pay.checkout(order),late=pay.checkout(order);
 await first;
 peer.grant(order,{id:"cs_test_fixture",payment:"fixture-payment",start:Date.now(),end:null});
 expect((await call("confirm",await begin())).status).toBe(202);
 release.resolve();
 await expect(late).rejects.toThrow("gateway_access_closed");
 expect(db.prepare("SELECT state,url FROM orders").get()).toEqual({state:"paid",url:null});
 expect(db.prepare("SELECT payment FROM grants").get().payment).toBe("fixture-payment");
}));

test("native closure reports only active gateway cleanup while accounting and issuer review remain",async()=>{
 const f=await startMobileFixture();
 try {
   f.settings.accountDeletionReview=true;
   const account="alice",email="alice@example.test",otp="12345678";
   f.grant(account);
   await f.call("/code",null,{email});
   const {token}=await (await f.call("/login",null,{client:"companion",email,otp})).json();
   const post=(op,data,authenticated=true)=>fetch(f.url+"/api/account-deletion/"+op,{
     method:"POST",headers:{"content-type":"application/json",...(authenticated?{authorization:"Bearer "+token}:{})},body:JSON.stringify(data)
   });
   const {receipt}=await (await post("start",{account})).json();
   const response=await post("confirm",{account,receipt,otp,confirm:"erase-personal-gateway-data-and-request-account-review"});
   expect(response.status).toBe(202);
   const result=await response.json();
   expect(f.ledger.db.prepare("SELECT count(*) n FROM grants WHERE owner=?").get(account).n).toBeGreaterThan(0);
   expect(result).toMatchObject({
     gateway:"access_revoked_active_chat_removed",state:"external_review_required",
     pending:expect.arrayContaining(["issuer-and-devices","financial-retention-review","backups"])
   });
   f.settings.accountDeletionReview=false;
   expect(await (await post("receipt",{receipt},false)).json()).toEqual(result);
 } finally {await f.close()}
});

import {mobileOpenRouter} from "../../apps/ai-pilot/mobile-openrouter.mjs";

async function connectPersonal(f,cookie) {
 const post=(path,data={})=>f.call(path,cookie,{account:"alice",...data});
 f.settings.openRouterOAuth=true;
 const state=new URL((await (await post("/provider/start")).json()).url).searchParams.get("state");
 expect((await post("/provider/complete",{state,code:"fixture-code"})).status).toBe(200);
 return post;
}

test("a personal reservation during verification blocks closure, survives restart and keeps the original session",()=>setup(async({f,cookie,db,call,begin})=>{
 const post=await connectPersonal(f,cookie);
 const challenge=await begin();
 let reads=0;
 f.behavior.beforeMe=async()=>{
   if(++reads!==2) return;
   f.behavior.beforeMe=undefined;
   f.behavior.disconnect=true;
   const sent=await post("/send",{thread:crypto.randomUUID(),id:crypto.randomUUID(),prompt:"fixture",save:true,provider:"openrouter"});
   expect(await sent.text()).toContain("interrupted");
 };
 const result=await call("confirm",challenge);
 expect(result.status).toBe(409);
 expect(await result.json()).toEqual({error:{code:"deletion_usage_pending",message:"deletion_usage_pending"}});
 expect(deletionQueue(db)).toEqual([]);
 expect(db.prepare("SELECT count(*) n FROM mobile_provider_keys").get().n).toBe(1);
 expect((await f.call("/threads",cookie)).status).toBe(200);
 db.prepare("UPDATE mobile_byok_usage SET created=created-172800000").run();
 const before=db.prepare("SELECT reserved,cost FROM mobile_byok_usage").get();
 expect(before.reserved).toBeGreaterThan(0);
 expect(before.cost).toBeNull();
 const restarted=new Ledger(f.file);
 try {
   const service=accountDeletion(restarted,{requestDeletionCode(){throw Error("unexpected mail")}});
   await expect(service.start({id:"alice"},{},()=>{})).rejects.toThrow("deletion_usage_pending");
   expect(restarted.db.prepare("SELECT reserved,cost FROM mobile_byok_usage").get()).toEqual(before);
 } finally {restarted.db.close()}
 expect((await call("start")).status).toBe(409);
 expect((await call("receipt",{receipt:challenge.receipt})).status).toBe(404);
 expect(f.generations).toHaveLength(1);
}));

for(const schema of ["current","other-provider"]) test("start rechecks the owner after sending mail with "+schema+" usage",()=>setup(async({f,db})=>{
 const session={hash:db.prepare("SELECT handle FROM mobile_sessions WHERE owner='alice'").get().handle,owner:"alice"};
 if (schema==="other-provider" && !db.prepare("PRAGMA table_info(mobile_byok_usage)").all().some(row=>row.name==="provider"))
   db.exec("ALTER TABLE mobile_byok_usage ADD COLUMN provider TEXT NOT NULL DEFAULT 'openrouter'");
 const service=accountDeletion(f.ledger,{requestDeletionCode(){
   if (schema==="other-provider")
     db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,provider) VALUES ('alice','prior',0,'fixture','fixture',1,'fixture-other-provider')").run();
   else
     db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved) VALUES ('alice','prior',0,'fixture','fixture',1)").run();
 }});
 await expect(service.start({id:"alice",email:"alice@example.test"},session,()=>{})).rejects.toThrow("deletion_usage_pending");
 expect(db.prepare("SELECT count(*) n FROM deletion_challenges").get().n).toBe(0);
}));

test("closure wins before a delayed personal reserve, ignoring other owners and settled zero usage",()=>setup(async({f,cookie,peer,db,call,begin})=>{
 await connectPersonal(f,cookie);
 const personal=mobileOpenRouter(peer,f.settings,f.http);
 const session={owner:"alice",hash:db.prepare("SELECT handle FROM mobile_sessions WHERE owner='alice'").get().handle};
 const expected=personal.keyHash(session);
 const insert=db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,cost) VALUES (?,'prior',0,'fixture','fixture',1,?)");
 insert.run("bob",null);
 insert.run("alice",0);
 const challenge=await begin();
 expect((await call("confirm",challenge)).status).toBe(202);
 const request={model:f.config.model,messages:[{role:"user",content:"fixture"}]};
 await expect(personal.run(session,crypto.randomUUID(),request,f.config,{signal:new AbortController().signal,requireCurrentSession(){}},expected)).rejects.toThrow("gateway_access_closed");
 expect(db.prepare("SELECT owner,cost FROM mobile_byok_usage ORDER BY owner").all()).toEqual([{owner:"alice",cost:0},{owner:"bob",cost:null}]);
 expect(f.generations).toHaveLength(0);
 expect(deletionQueue(db)).toHaveLength(1);
}));

test("a new request can close only after ordinary provider settlement and replay returns the same receipt",()=>setup(async({f,cookie,db,call,begin})=>{
 const post=await connectPersonal(f,cookie);
 const challenge=await begin(), started=Promise.withResolvers();
 f.behavior.delay=60000;
 f.behavior.onProviderStream=started.resolve;
 const sent=post("/send",{thread:crypto.randomUUID(),id:crypto.randomUUID(),prompt:"fixture",save:true,provider:"openrouter"}).then(r=>r.text());
 const stream=await started.promise;
 try {
   expect((await call("confirm",challenge)).status).toBe(409);
   expect(db.prepare("SELECT cost FROM mobile_byok_usage").get().cost).toBeNull();
   expect(deletionQueue(db)).toEqual([]);
 } finally {stream.finish();await sent}
 expect(db.prepare("SELECT cost FROM mobile_byok_usage").get().cost).toBe(100);
 const fresh=await begin();
 const response=await call("confirm",fresh);
 expect(response.status).toBe(202);
 const accepted=await response.json();
 expect((await call("confirm",fresh)).status).toBe(401);
 expect(await (await call("receipt",{receipt:fresh.receipt})).json()).toEqual(accepted);
 expect(deletionQueue(db)).toHaveLength(1);
 expect(db.prepare("SELECT cost FROM mobile_byok_usage").get().cost).toBe(100);
 expect(f.generations).toHaveLength(1);
}));

test("native deletion preflight is private, read-only and rechecks issuer and local session",async()=>{
 const f=await startMobileFixture();
 try {
   const email="alice@example.test", account="alice", otp="12345678";
   await f.call("/code",null,{email});
   const {token}=await (await f.call("/login",null,{client:"companion",email,otp})).json();
   const post=(data={account},bearer=token,op="preflight")=>fetch(f.url+"/api/account-deletion/"+op,{
     method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+bearer},body:JSON.stringify(data)
   });
   const denied=async(p,status)=>{
     const r=await p, body=await r.json();
     expect(r.status,JSON.stringify(body)).toBe(status);
     expect(Object.keys(body)).toEqual(["error"]);
     expect(typeof body.error).toBe("string");
     expect(JSON.stringify(body)).not.toMatch(/alice|example|maskedEmail/);
   };
   await denied(post(),404);
   f.settings.accountDeletionReview=true;
   await denied(post({account},"invalid"),401);
   await denied(post({account:"bob"}),409);
   await denied(post({account,otp}),400);
   const check=async()=>{
     const r=await post();
     expect(r.headers.get("cache-control")).toBe("no-store");
     expect(await r.json()).toEqual({version:1,acceptanceState:"external_review_required",maskedEmail:"a***@e***"});
   };
   await check();
   expect((await f.call("/login",null,{client:"companion",email,otp})).ok).toBe(false);
   const rows=()=>f.ledger.db.prepare("SELECT * FROM deletion_challenges").all();
   expect(rows()).toEqual([]);
   expect((await post({account},token,"start")).status).toBe(200);
   const before=rows();
   expect(before).toHaveLength(1);
   await check();
   expect(rows()).toEqual(before);
   const user=[...f.tokens.values()][0];
   user.id="bob";
   await denied(post(),401);
   user.id=account;
   f.behavior.authOffline=true;
   await denied(post(),503);
   f.behavior.authOffline=false;
   user.emailVerified=false;
   await denied(post(),401);
   user.emailVerified=true;
   user.email="a@example.test";
   await denied(post(),409);
   user.email=email;
   f.behavior.beforeMe=()=>{f.settings.accountDeletionReview=false};
   await denied(post(),404);
   f.settings.accountDeletionReview=true;
   f.behavior.beforeMe=()=>f.ledger.db.exec("DELETE FROM mobile_sessions WHERE owner='alice'");
   await denied(post(),401);
 } finally {await f.close()}
});

test("account closure purges agent, group and membership profiles and blocks re-enrolment",async()=>{
 const f=await startMobileFixture();
 try {
   f.settings.accountDeletionReview=true;
   const auth=async name=>{
     const email=name+"@example.test";
     await f.call("/code",null,{email});
     return (await (await f.call("/login",null,{email,otp:"12345678",client:"companion"})).json()).token;
   };
   const a=await auth("alice"), b=await auth("bob");
   const req=(token,path,body)=>fetch(f.url+path,{method:body?"POST":"GET",
     headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:body&&JSON.stringify(body)});
   async function populate(token,owner){
     f.grant(owner);f.readyManagedKey(owner);
     const chief=(await (await req(token,"/api/bots")).json()).bots[0];
     const {bot}=await (await req(token,"/api/account-agents",{name:"Research",requestId:crypto.randomUUID()})).json();
     const room=await req(token,"/api/account-groups",{name:"Team",memberIds:[chief.id,bot.id],requestId:crypto.randomUUID()});
     expect(room.status).toBe(201);
     const {group}=await room.json();
     const consentPath="/api/account-groups/"+group.id+"/consent";
     const initial=(await (await req(token,consentPath)).json());
     const grant=await req(token,consentPath,{account:owner,version:initial.version,revision:initial.revision,accepted:true});
     expect(grant.status).toBe(200);
     const receipt=await grant.json(),consent={version:receipt.version,grantId:receipt.grantId};
     expect((await req(token,"/api/account-groups/"+group.id+"/messages",{
       threadId:group.threadId,text:"Fixture group conversation",sendId:crypto.randomUUID(),consent})).status).toBe(200);
   }
   await populate(a,"alice");await populate(b,"bob");
   const {receipt}=await (await req(a,"/api/account-deletion/start",{account:"alice"})).json();
   expect((await req(a,"/api/account-deletion/confirm",{account:"alice",receipt,otp:"12345678",
     confirm:"erase-personal-gateway-data-and-request-account-review"})).status).toBe(202);
   for(const table of ["mobile_account_agents","mobile_account_groups","mobile_account_group_members",
        "mobile_account_group_threads","mobile_account_group_defaults","mobile_account_group_turns","mobile_account_group_scoped_consent"]){
     expect(f.ledger.db.prepare("SELECT count(*) n FROM "+table+" WHERE owner='alice'").get().n).toBe(0);
     expect(f.ledger.db.prepare("SELECT count(*) n FROM "+table+" WHERE owner='bob'").get().n).toBeGreaterThan(0);
   }
   expect((await req(a,"/api/account-agents")).status).toBe(401);
   await f.call("/code",null,{email:"alice@example.test"});
   expect((await f.call("/login",null,{email:"alice@example.test",otp:"12345678",client:"companion"})).status).toBe(403);
 }finally{await f.close()}
});
