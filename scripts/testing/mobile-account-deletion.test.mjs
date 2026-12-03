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
