import assert from "node:assert/strict";
import test from "node:test";
import {randomBytes} from "node:crypto";
import {vault} from "./auth.mjs";
import {fixtureBindings} from "./session-fixture.mjs";
import {referralGateway} from "./referral-gateway.mjs";

const origin="https://app.startupbot.ai";
const personal="/referrals",staff="/admin/referrals";
const fixture=async()=>{
  const calls=[];
  const env={
    WEB_SECRET:randomBytes(32).toString("base64"),WORKSPACES:fixtureBindings(),
    MUTATE:{limit:async()=>({success:true})},LOGIN:{limit:async()=>({success:true})},
    REFERRAL_PORTAL:{fetch:async request=>{calls.push(request);return Response.json({ok:true});}},
  };
  const id=crypto.randomUUID();
  const seal=async fields=>{
    const jar=vault(env,new Request(origin));
    const r=await jar.set(new Response(), "__Host-sb-web",{userId:"member",id,token:"browser-token",...fields},180);
    return r.headers.get("set-cookie").split(";")[0];
  };
  const cookie=await seal({});
  function request(path,headers={},body) {
    return referralGateway(new Request(origin+path,{
      headers,method:body ? "POST":"GET",body:body && JSON.stringify(body),
    }),env);
  }
  const write={cookie,origin,"x-startupbot-web":"1","x-startupbot-session":id};
  return {env,calls,cookie,id,seal,request,write};
};

test("a same-site overview navigation uses the role-aware entry even with an active workspace",async()=>{
  const {env,calls,cookie,request}=await fixture();
  for (const path of [personal,personal+"/"]) {
    const entry=path+"?lang=vi&view=overview";
    assert.equal(await request(entry,{cookie}),null);
    assert.equal((await request(entry,{cookie,authorization:"Bearer unexpected"})).status,404);
  }
  assert.equal(calls.length,0);
  const check=await referralGateway(new Request(origin+personal+"?lang=vi",{method:"HEAD",headers:{cookie}}),env);
  assert.equal(check.headers.get("x-startupbot-referrals"),"authenticated");
  assert.equal((await request(personal,{cookie})).status,200);
  assert.equal((await request("/admin/ref",{cookie})).status,200);
  assert.deepEqual(calls.map(r=>new URL(r.url).pathname),["/personal","/personal","/staff"]);
});

test("routes only bound, signed-in app accounts to the private referral service",async()=>{
  const {env,calls,cookie,id,seal,request,write}=await fixture();
  assert.equal(await request(personal),null);
  assert.equal((await request(staff)).status,404);
  for (const invalid of [cookie.slice(0,-5),await seal({temporary:true})])
    assert.equal((await request(staff,{cookie:invalid})).status,404);
  for (const invalid of [{origin:"https://outside.example"},{"x-startupbot-session":"old"},{"x-startupbot-web":"0"},
      {"sec-fetch-site":"cross-site"},{authorization:"Bearer unexpected"}])
    assert.equal((await request(staff,{...write,...invalid},{action:"directory"})).status,404);
  assert.equal(calls.length,0);
  assert.equal((await request(personal+"?lang=vi&next=untrusted",{cookie})).status,200);
  assert.equal(calls[0].url,"https://referrals.internal/personal");
  assert.equal(calls[0].headers.get("x-edition"),"vi");
  assert.equal(calls[0].headers.get("authorization"),"Bearer browser-token");
  assert(!calls[0].headers.has("cookie"));
  const payload={action:"directory"};
  assert.equal((await request(staff,{...write,"x-staff-session":"proof","x-browser-user":"fake"},payload)).status,200);
  assert.equal(calls[1].url,"https://referrals.internal/staff");
  assert.equal(calls[1].headers.get("x-browser-user"),"member");
  assert.equal(calls[1].headers.get("x-staff-session"),"proof");
  assert.deepEqual(await calls[1].json(),payload);
  await env.WORKSPACES.get("web-session/"+id).exchange(id,null,Date.now()+60000);
  assert.equal((await request(staff,{cookie})).status,404);
  assert.equal(calls.length,2);
});

test("the agent route rejects browser sessions and query credentials",async()=>{
  const {cookie,request,calls}=await fixture();
  const path=staff+"/summary",headers={authorization:"Bearer test","x-agent-gate":"test"};
  for (const invalid of [{cookie},{origin},{"sec-fetch-site":"same-origin"},{"x-agent-gate":""}])
    assert.equal((await request(path,{...headers,...invalid})).status,404);
  assert.equal((await request(path+"?key=denied",headers)).status,404);
  assert.equal(calls.length,0);
  assert.equal((await request(path,headers)).status,200);
  assert.equal(calls[0].url,"https://referrals.internal/summary");
});

test("only the personal page can fall back to the in-app sign-in screen",async()=>{
  const {env,cookie,calls,request}=await fixture();
  for (const headers of [{},{cookie:cookie.slice(0,-5)}]) {
    assert.equal(await request(personal,headers),null);
    assert.equal((await request(staff,headers)).status,404);
  }
  assert.equal((await request(personal,{origin,"x-startupbot-web":"1"},{action:"report"})).status,401);
  assert.equal(calls.length,0);
  for (const [query,locale] of [["","en"],["?lang=vi","vi"],["?lang=zh-Hant-HK","zh-tw"],
    ["?lang=ja&ref=OTHER&code=1","ja"],["?lang=vi%26ref%3DOTHER&next=https://external.example","en"]]) {
    const response=await referralGateway(new Request(origin+personal+query,{
      method:"HEAD",headers:{cookie,"accept-language":"vi-VN, en;q=0.8"},
    }),env);
    assert.equal(calls.at(-1).url,"https://referrals.internal/personal");
    assert.equal(calls.at(-1).headers.get("x-edition"),locale);
    assert.equal(response.headers.get("x-startupbot-referrals"),"authenticated");
    assert.equal(response.headers.get("location"),null);
    assert.equal(response.body,null);
  }
  env.REFERRAL_PORTAL.fetch=async()=>new Response(null,{status:401});
  assert.equal(await request(personal,{cookie}),null);
  assert.equal((await request(staff,{cookie})).status,401);
});

test("an issuer handoff is same-origin, referrals only, and never overrides an app identity",async()=>{
  const {env,request,cookie}=await fixture();
  const headers={origin,"x-startupbot-web":"1","x-startupbot-connect":"exchange"};
  const body={code:"z".repeat(48),verifier:"5".repeat(64)};
  const calls=[];
  env.REFERRAL_PORTAL.fetch=async req=>{
    if (req.method==="POST" && req.url.endsWith("/personal")) {
      assert.equal(req.headers.get("authorization"),"Bearer browser-token");
      assert.deepEqual(await req.json(),{action:"check",account:"member"});
      return Response.json({ok:true});
    }
    calls.push(req);
    return Response.json({sessionId:"parent",userId:"linked",expires:Date.now()+86400000});
  };
  for (const invalid of [{cookie},{origin:"https://outside.example"},{"sec-fetch-site":"cross-site"},{"x-startupbot-web":"0"}])
    assert.equal((await request(personal,{...headers,...invalid},body)).status,404);
  assert.equal((await request(staff,headers,body)).status,404);
  assert.equal(calls.length,0);
  const link=await request(personal,headers,body);
  assert.deepEqual(await link.json(),{ok:true});
  assert.equal(calls[0].url,"https://referrals.internal/exchange");
  const set=link.headers.get("set-cookie");
  assert.match(set,/^__Host-sb-referrals=.*; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
  const seconds=Number(set.split("Max-Age=")[1]);
  assert.ok(seconds>86340 && seconds<=86400); // never beyond the parent session
  const linked=set.split(";")[0];
  await request(personal,{cookie:linked,"x-linked-session":"outside"});
  assert.equal(calls[1].headers.get("x-linked-session"),"parent");
  assert.equal(calls[1].headers.get("x-browser-user"),"linked");
  assert.equal(calls[1].headers.get("authorization"),null);
  assert.equal((await request(personal,{origin,cookie:linked,"x-startupbot-web":"1"},{action:"invite"})).status,401);
  await request(personal,{cookie:linked+"; "+cookie,"x-linked-session":"outside"});
  assert.equal(calls[2].headers.get("x-linked-session"),null);
  assert.equal(calls[2].headers.get("x-browser-user"),"member");
});

test("logout prevents silent re-link to an issuer account on a shared browser",async()=>{
  const {env,request,calls}=await fixture();
  const id=crypto.randomUUID();
  const linked=await vault(env,new Request(origin)).set(new Response(),"__Host-sb-referrals",
    {sessionId:"parent",userId:"member",id},3600);
  const cookie=linked.headers.get("set-cookie").split(";")[0];
  const result=await request(personal,{cookie,origin,"x-startupbot-web":"1","x-startupbot-session":id},
    {action:"logout",account:"member"});
  const signedOut=result.headers.get("set-cookie").split(";")[0];
  assert.equal(signedOut,"__Host-sb-referrals=off");
  const check=await referralGateway(new Request(origin+personal,{method:"HEAD",headers:{cookie:signedOut}}),env);
  assert.equal(check.headers.get("x-startupbot-referrals"),"signed-out");
  assert.equal((await request(personal,{cookie:signedOut,origin,"x-startupbot-web":"1","x-startupbot-connect":"exchange"},
    {code:"a".repeat(48),verifier:"b".repeat(64)})).status,404);
  assert.equal(calls.length,1);
});

test("human navigation to a private address offers only fixed public links in all editions",async()=>{
  const {accountEntry}=await import("./referral-entry.mjs");
  const {default:labels}=await import("../../shared/friend-invites/referral-entry.json",{with:{type:"json"}});
  assert.equal(Object.keys(labels).length,69);
  for (const [locale,words] of Object.entries(labels)) {
    const page=accountEntry(new Request(origin+staff+"?lang="+locale+"&next=https://external.invalid"));
    assert.equal(page.status,404);
    assert.match(page.headers.get("content-security-policy"),/frame-ancestors 'none'/);
    const html=await page.text();
    assert.doesNotMatch(html,/external.invalid|admin\/referrals|teamControls|staffProof|owner@/);
    assert.equal((html.match(/<a href=/g)||[]).length,1);
    assert.ok(html.includes('<a href="/referrals'+(locale==="en" ? "?" : "?lang="+encodeURIComponent(locale)+"&")+'view=overview">'));
    for (const word of words.slice(0,2)) {
      assert.doesNotMatch(word,/[<>&]/);
      assert.ok(html.includes(word));
    }
  }
});

test("temporary or expired workspace cookies do not force an issuer user through login again",async()=>{
  for (const temporary of [true,false]) {
    const {env,request,seal,id}=await fixture();
    const cookie=await seal({temporary});
    const start={cookie,origin,"x-startupbot-web":"1","x-startupbot-connect":"exchange"};
    const body={code:"z".repeat(48),verifier:"5".repeat(64)};
    let status=503;
    let issued=0;
    env.REFERRAL_PORTAL.fetch=async req=>{
      if (req.url.endsWith("/exchange")) {
        issued++;
        return Response.json({sessionId:"parent",userId:"issuer",expires:Date.now()+900000});
      }
      if (req.headers.has("authorization")) {
        if (temporary) assert.notEqual(req.headers.get("x-browser-session"),id);
        assert.equal(req.headers.get("x-browser-user"),"member");
        return Response.json({ok:true},{status});
      }
      assert.equal(req.headers.get("x-linked-session"),"parent");
      assert.equal(req.headers.get("x-browser-user"),"issuer");
      return Response.json({view:"linked"});
    };
    if (!temporary) {
      assert.equal((await request(personal,start,body)).status,404);
      assert.equal(issued,0);
      status=401;
    }
    const result=await request(personal,start,body);
    assert.equal(result.status,200);
    assert.equal(issued,1);
    const linked=result.headers.get("set-cookie").split(";")[0];
    const both={cookie:cookie+"; "+linked};
    assert.deepEqual(await (await request(personal,both)).json(),{view:"linked"});
    assert.equal(await request(personal,{cookie:linked}),null);
    status=200;
    const next=await seal({id:crypto.randomUUID()});
    assert.deepEqual(await (await request(personal,{cookie:next+"; "+linked})).json(),{ok:true});
    if (!temporary) assert.deepEqual(await (await request(personal,both)).json(),{ok:true});
  }
});

test("the short and legacy admin paths share an expiring, tab-bound reload without exposing a cookie to script",async()=>{
  const {env,write,request,cookie}=await fixture();
  let count=0;
  env.REFERRAL_PORTAL.fetch=async req=>{
    assert.equal(req.url,"https://referrals.internal/staff");
    if (count>0) assert.equal(req.headers.get("x-staff-session"),"fixture-"+count);
    return Response.json({proof:"fixture-"+(++count)});
  };
  for (const path of ["/admin/ref","/admin/ref/","/admin/referrals/"])
    assert.equal((await request(path)).status,404);
  let r=await request(staff,write,{action:"unlock"});
  for (const path of ["/admin/ref","/admin/referrals/","/admin/ref/"]) {
    const sealed=r.headers.get("set-cookie");
    assert.match(sealed,/HttpOnly; SameSite=Strict/);
    const {handle,proof}=await r.json();
    assert.ok(handle && !sealed.includes(handle) && !sealed.includes(proof));
    const headers={...write,cookie:cookie+"; "+sealed.split(";")[0]};
    assert.deepEqual(await (await request(path,write,{action:"resume",handle})).json(),{ready:false});
    assert.deepEqual(await (await request(path,headers,{action:"resume",handle:"another"})).json(),{ready:false});
    r=await request(path,headers,{action:"resume",handle});
    assert.equal(r.status,200);
  }
  assert.equal(count,4);
});

test("the account shortcut checks the current app identity before linking either dashboard",async()=>{
  const {env,request,cookie}=await fixture();
  const headers={origin,cookie,"x-startupbot-web":"1","x-startupbot-connect":"account"};
  let userId="other";
  env.REFERRAL_PORTAL.fetch=async req=>req.url.endsWith("/exchange")
    ? Response.json({sessionId:"issuer",userId,expires:Date.now()+360000})
    : Response.json({linked:req.headers.has("x-linked-session")});
  for (const path of ["/admin/ref",personal]) {
    userId="other";
    const mismatch=await request(path,headers,{code:"one",verifier:"two"});
    assert.equal(mismatch.status,409);
    assert.equal(mismatch.headers.has("set-cookie"),false);
    userId="member";
    const matched=await request(path,headers,{code:"one",verifier:"two"});
    assert.equal(matched.status,200);
    const both=cookie+"; "+matched.headers.get("set-cookie").split(";")[0];
    assert.deepEqual(await (await request(path,{cookie:both})).json(),{linked:path!==personal});
  }
});

test("guest sign-in stays on the app origin, seals the linked identity and respects another tab",async()=>{
  const {env,request,cookie,calls}=await fixture();
  const headers={origin,"x-startupbot-web":"1","x-startupbot-connect":"sign-in"};
  const data={action:"password",email:"fixture@example.test",password:"test-only"};
  for(const path of [staff,"/admin/ref"]) assert.equal((await request(path,headers,data)).status,404);
  assert.equal((await request(personal,{...headers,origin:"https://outside.example"},data)).status,404);
  assert.equal((await request(personal,{...headers,cookie},data)).status,409);
  const count=calls.length;
  env.REFERRAL_PORTAL.fetch=async req=>{
    calls.push(req);
    if(req.url.endsWith("/personal")) {
      assert.equal(req.headers.get("x-linked-session"),"test-session");
      assert.deepEqual(await req.json(),{action:"check",account:"test-user"});
      return Response.json({ok:true});
    }
    assert.equal(req.url,"https://referrals.internal/sign-in");
    assert.equal(req.headers.get("cookie"),null);
    assert.equal(req.headers.get("authorization"),null);
    if((await req.json()).action==="password") return Response.json({challengeId:"t".repeat(40),factor:true});
    return Response.json({userId:"test-user",sessionId:"test-session",expires:Date.now()+365*86400000,staff:true});
  };
  const first=await request(personal,headers,data);
  assert.equal(first.headers.has("set-cookie"),false);
  assert.deepEqual(await first.json(),{challengeId:"t".repeat(40),factor:true});
  const result=await request(personal,headers,{action:"factor",email:data.email,challengeId:"t".repeat(40),code:"000000"});
  assert.deepEqual(await result.json(),{ok:true,staff:true});
  const linked=result.headers.get("set-cookie");
  assert.match(linked,/HttpOnly/i);
  assert.match(linked,/Max-Age=15552000$/);
  assert.doesNotMatch(linked,/test-session|test-user/);
  const stale=await request(personal,{...headers,cookie:linked.split(";")[0]},data);
  assert.equal(stale.status,409);
  assert.equal(stale.headers.has("set-cookie"),false);
  assert.equal(calls.length,count+3);
});

test("a revoked staff handoff cannot mask the same signed-in workspace or replay a write",async()=>{
  const {env,request,cookie,write}=await fixture();
  const jar=vault(env,new Request(origin));
  const sealed=await jar.set(new Response(),"__Host-sb-referrals",{
    userId:"member",sessionId:"revoked",id:"stale",workspaceId:write["x-startupbot-session"],staff:true,
  },86400);
  const both=cookie+"; "+sealed.headers.get("set-cookie").split(";")[0];
  const actions=[];
  env.REFERRAL_PORTAL.fetch=async req=>{
    const linked=req.headers.has("x-linked-session");
    if (req.url.endsWith("/personal"))return new Response(null,{status:linked?401:200});
    actions.push([req.method,linked]);
    if (linked) return new Response(null,{status:404});
    assert.equal(req.headers.get("authorization"),"Bearer browser-token");
    assert.equal(req.headers.has("x-staff-session"),false);
    return Response.json({ready:false});
  };
  assert.equal((await request(staff,{cookie:both})).status,200);
  assert.equal((await request(staff,{...write,cookie:both},{action:"enter"})).status,200);
  assert.equal((await request(staff,{...write,cookie:both,"x-startupbot-session":"stale"},{action:"unlock"})).status,404);
  assert.deepEqual(actions,[["GET",false],["POST",false],["POST",true]]);
});
