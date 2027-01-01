import assert from "node:assert/strict";
import test from "node:test";
import {randomBytes} from "node:crypto";
import {authorize,vault} from "./auth.mjs";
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

test("sign-in distinguishes a rejected attempt from an unavailable account service",async()=>{
  const {env,request}=await fixture();
  const headers={origin,"x-startupbot-web":"1","x-startupbot-connect":"sign-in"};
  for (const [status,expected] of [[401,401],[429,429],[500,503],[502,503],[503,503],[200,503]]) {
    env.REFERRAL_PORTAL.fetch=async()=>Response.json({},{status});
    const result=await request(personal,headers,{action:"send"});
    assert.equal(result.status,expected);
    assert.equal(result.headers.get("set-cookie"),null);
  }
});

test("a missing referral service never reports a confirmed guest or accepts a sign-in",async()=>{
  for (const key of ["REFERRAL_PORTAL","WEB_SECRET"]) {
    const {env,request,calls}=await fixture();
    delete env[key];
    assert.equal(await request(personal),null);
    const head=headers=>referralGateway(new Request(origin+personal,{method:"HEAD",headers}),env);
    assert.equal((await head({}))?.status,503);
    assert.equal((await head({cookie:"__Host-sb-referrals=off"})).headers.get("x-startupbot-referrals"),"signed-out");
    const headers={origin,"x-startupbot-web":"1","x-startupbot-connect":"sign-in"};
    assert.equal((await request(personal,headers,{action:"send"})).status,503);
    assert.equal((await request(staff)).status,404);
    assert.equal(calls.length,0);
  }
});

test("handoff respects a referral account opened in another tab",async()=>{
  for (const [active,status,userId] of [[200,409,"second"],[503,503,"second"],[401,200,"second"],[200,200,"first"]]) {
    const {env,request}=await fixture();
    const jar=vault(env,new Request(origin));
    const res=await jar.set(new Response(),"__Host-sb-referrals",{
      id:crypto.randomUUID(),userId:"first",sessionId:"previous",workspaceId:null,
    },180);
    const cookie=res.headers.get("set-cookie").split(";")[0];
    env.REFERRAL_PORTAL.fetch=async req=>{
      if (req.url.endsWith("/exchange")) return Response.json({userId,sessionId:"new",expires:Date.now()+120000});
      assert.equal(req.headers.get("x-linked-session"),"previous");
      return new Response(null,{status:active});
    };
    for (const mode of ["exchange","account"]) {
      const reply=await request(personal,{cookie,origin,"x-startupbot-web":"1","x-startupbot-connect":mode},
        {code:"z".repeat(48),verifier:"5".repeat(64)});
      assert.equal(reply.status,status);
      assert.equal(reply.headers.has("set-cookie"),status===200);
    }
  }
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

test("referral logout survives stale workspace cookies but yields to an active workspace",async()=>{
  const {env,cookie}=await fixture();
  const headers={cookie:"__Host-sb-referrals=off; "+cookie};
  const state=async()=>{
    const response=await referralGateway(new Request(origin+personal,{method:"HEAD",headers}),env);
    return response?.headers.get("x-startupbot-referrals");
  };
  assert.equal(await state(),"authenticated");
  env.REFERRAL_PORTAL.fetch=async()=>new Response(null,{status:401});
  assert.equal(await state(),"signed-out");
  env.REFERRAL_PORTAL.fetch=async()=>assert.fail("unbound workspace");
  env.WORKSPACES.get=()=>({exchange:async()=>false});
  assert.equal(await state(),"signed-out");
  assert.equal(await referralGateway(new Request(origin+personal,{headers}),env),null);
});

test("guest AI access and renewal preserve a previous referrals sign-out until account sign-in",async()=>{
  const {env,calls}=await fixture();
  const name="__Host-sb-web";
  const headers={cookie:"__Host-sb-referrals=off"};
  const guest={id:crypto.randomUUID(),userId:crypto.randomUUID(),temporary:true};
  for (let step=0;step<2;step++) {
    const jar=vault(env,new Request(origin,{headers}));
    const result=await jar.set(new Response(),name,guest,180);
    const updates=result.headers.getSetCookie();
    assert.equal(updates.length,1);
    headers.cookie="__Host-sb-referrals=off; "+updates[0].split(";")[0];
    const check=await referralGateway(new Request(origin+personal,{method:"HEAD",headers}),env);
    assert.equal(check.headers.get("x-startupbot-referrals"),"signed-out");
    assert.equal(calls.length,0);
  }
  const member={id:crypto.randomUUID(),userId:"member",token:"fixture"};
  const result=await vault(env,new Request(origin,{headers})).set(new Response(),name,member,180);
  assert.ok(result.headers.getSetCookie().some(value=>value.startsWith("__Host-sb-referrals=;") && value.endsWith("Max-Age=0")));
});

test("member session renewal keeps an open staff referral view, but identity rotation clears it",async()=>{
  const {env,cookie,id,request}=await fixture();
  env.ACCOUNTS={fetch:async()=>Response.json({user:{id:"member",email:"member@example.test",emailVerified:true}})};
  const jar=vault(env,new Request(origin));
  const staffId=crypto.randomUUID();
  const linked=await jar.set(new Response(),"__Host-sb-referrals",{
    id:staffId,userId:"member",workspaceId:id,sessionId:"staff-session",staff:true,
  },3600);
  const referral=linked.headers.get("set-cookie").split(";")[0];
  const current=cookie+"; "+referral;
  const renew=await authorize(new Request(origin+"/api/auth/session",{headers:{cookie:current}}),env);
  assert.equal(renew.status,200);
  assert.equal((await renew.json()).id,id);
  const updates=renew.headers.getSetCookie();
  assert.equal(updates.some(c=>c.startsWith("__Host-sb-referrals=")),false);
  const renewed=updates.find(c=>c.startsWith("__Host-sb-web=")).split(";")[0];
  env.REFERRAL_PORTAL.fetch=async req=>{
    assert.equal(req.headers.get("x-linked-session"),"staff-session");
    return Response.json({ok:true});
  };
  const headers={cookie:renewed+"; "+referral,origin,"x-startupbot-web":"1","x-startupbot-session":staffId};
  assert.equal((await request(staff,headers,{action:"directory"})).status,200);
  const rotated=await vault(env,new Request(origin,{headers})).set(new Response(),"__Host-sb-web",
    {userId:"member",id:crypto.randomUUID(),token:"browser-token"},180);
  assert.ok(rotated.headers.getSetCookie().some(c=>c.startsWith("__Host-sb-referrals=;") && c.endsWith("Max-Age=0")));
});

test("the account link still navigates after a confirmed referral handoff cannot save its verifier",async()=>{
  const {accountEntry}=await import("./referral-entry.mjs");
  const {runInNewContext}=await import("node:vm");
  const location=new URL(origin+personal+"?connect=start");
  const html=await accountEntry(new Request(location),true).text();
  const link={};
  const main={querySelector:()=>link};
  const finished=runInNewContext(html.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)[1],{
    document:{querySelector:()=>main},location,history:{replaceState(){}},URLSearchParams,AbortSignal,crypto,TextEncoder,
    fetch:async()=>new Response(null,{headers:{"x-startupbot-referrals":"signed-out"}}),
    sessionStorage:{setItem(){throw Error("Storage full");}},
  });
  await new Promise(resolve=>setImmediate(resolve));
  let prevented=0;
  const click=()=>link.onclick?.({preventDefault(){prevented++;}});
  assert.equal(main.hidden,false);
  click();
  await finished;
  assert.equal(main.hidden,false);
  assert.equal(prevented,1);
  click();
  assert.equal(prevented,1);
});

test("human navigation to a private address offers only fixed public links in all editions",async()=>{
  const {accountEntry}=await import("./referral-entry.mjs");
  const {default:labels}=await import("../../shared/friend-invites/referral-entry.json",{with:{type:"json"}});
  assert.equal(Object.keys(labels).length,69);
  for (const [locale,words] of Object.entries(labels)) {
    const page=accountEntry(new Request(origin+staff+"?lang="+locale+"&next=https://external.invalid"));
    assert.equal(words.length,4);
    const connected=await accountEntry(new Request(origin+personal+"?lang="+locale+"&connect=start"),true).text();
    assert.ok(connected.includes(JSON.stringify(words[3])));
    if (locale!=="en") assert.notEqual(words[3],labels.en[3]);
    assert.equal(page.status,404);
    assert.match(page.headers.get("content-security-policy"),/frame-ancestors 'none'/);
    const html=await page.text();
    assert.doesNotMatch(html,/external.invalid|admin\/referrals|teamControls|staffProof|owner@/);
    assert.equal((html.match(/<a href=/g)||[]).length,1);
    const link=personal+"?lang="+encodeURIComponent(locale);
    assert.ok(html.includes('<a href="'+link+'&view=overview">'));
    assert.ok(connected.includes('<a href="'+link+'">'));
    assert.ok(connected.includes('const route='+JSON.stringify(link)+';'));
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

test("a fresh staff sign-in works alongside a previously inactive workspace binding",async()=>{
  for (const mode of ["account","sign-in"]) {
    const {env,id,cookie,request,seal}=await fixture();
    await env.WORKSPACES.get("web-session/"+id).exchange(id,null,Date.now()+60000);
    const headers={origin,cookie,"x-startupbot-web":"1","x-startupbot-connect":mode};
    const path=mode==="account" ? staff : personal;
    const data=mode==="account" ? {code:"one",verifier:"two"} : {action:"password",email:"fixture@example.test",password:"test-only"};
    let checkStatus=200;
    env.REFERRAL_PORTAL.fetch=async req=>{
      if (req.url.endsWith("/exchange") || req.url.endsWith("/sign-in"))
        return Response.json({sessionId:"new-staff",userId:"member",staff:true,expires:Date.now()+360000});
      assert.equal(req.headers.get("x-linked-session"),"new-staff");
      assert.equal(req.headers.has("authorization"),false);
      if (req.url.endsWith("/personal")) return new Response(null,{status:checkStatus});
      return Response.json({id:req.headers.get("x-browser-session")});
    };
    const success=await request(path,headers,data);
    assert.equal(success.status,200);
    const linked=success.headers.get("set-cookie").split(";")[0];
    const both=cookie+"; "+linked;
    const page=await request(staff,{cookie:both});
    assert.equal(page.status,200);
    const {id:staffId}=await page.json();
    assert.ok(staffId && staffId!==id);
    const write={cookie:both,origin,"x-startupbot-web":"1","x-startupbot-session":staffId};
    assert.equal((await request(staff,write,{action:"directory"})).status,200);
    assert.equal((await request(staff,{...write,"x-startupbot-session":id},{action:"directory"})).status,404);
    const next=await seal({id:crypto.randomUUID()});
    assert.equal((await request(staff,{...write,cookie:next+"; "+linked},{action:"directory"})).status,404);
    checkStatus=503;
    assert.equal((await request(staff,{cookie:both})).status,503);
    checkStatus=401;
    assert.equal((await request(staff,{cookie:both})).status,404);
  }
});

test("an unavailable identity check cannot establish a referral session or select an existing staff view",async()=>{
  const {env,cookie,request}=await fixture();
  const start={origin,cookie,"x-startupbot-web":"1","x-startupbot-connect":"account"};
  const handoff=()=>request(staff,start,{code:"one",verifier:"two"});
  let status=503;
  env.REFERRAL_PORTAL.fetch=async req=>{
    if (req.url.endsWith("/personal")) return new Response(null,{status});
    assert.equal(status,200);
    assert.equal(req.url,"https://referrals.internal/exchange");
    return Response.json({userId:"member",sessionId:"staff-session",expires:Date.now()+360000});
  };
  const response=await handoff();
  assert.equal(response.status,503);
  assert.equal(response.headers.has("set-cookie"),false);
  assert.equal((await request(personal,{...start,"x-startupbot-connect":"sign-in"},{action:"send"})).status,503);
  status=200;
  const success=await handoff();
  const both=cookie+"; "+success.headers.get("set-cookie").split(";")[0];
  status=503;
  for (const path of [staff,personal]) assert.equal((await request(path,{cookie:both})).status,503);
});

test("revoking a workspace after a bound staff handoff still ends its staff view",async()=>{
  const {env,id,cookie,request}=await fixture();
  const start={origin,cookie,"x-startupbot-web":"1","x-startupbot-connect":"account"};
  let reads=0;
  env.REFERRAL_PORTAL.fetch=async req=>{
    if (req.url.endsWith("/exchange")) return Response.json({userId:"member",sessionId:"staff-session",expires:Date.now()+360000});
    if (req.url.endsWith("/personal")) return Response.json({ok:true});
    reads++;
    return Response.json({id:req.headers.get("x-browser-session")});
  };
  const success=await request(staff,start,{code:"one",verifier:"two"});
  const both=cookie+"; "+success.headers.get("set-cookie").split(";")[0];
  const {id:staffId}=await (await request(staff,{cookie:both})).json();
  assert.ok(staffId && staffId!==id);
  await env.WORKSPACES.get("web-session/"+id).exchange(id,null,Date.now()+60000);
  assert.equal((await request(staff,{cookie:both})).status,404);
  const write={cookie:both,origin,"x-startupbot-web":"1","x-startupbot-session":staffId};
  assert.equal((await request(staff,write,{action:"directory"})).status,404);
  assert.equal(reads,1);
});

async function inactiveWorkspaceLink(mode) {
  const {env,id,seal,request}=await fixture();
  const cookie=await seal(mode==="exchange" ? {temporary:true} : {});
  const forwarded=[];
  env.REFERRAL_PORTAL.fetch=async req=>{
    if (req.url.endsWith("/exchange") || req.url.endsWith("/sign-in"))
      return Response.json({userId:"other",sessionId:"referral-session",staff:true,expires:Date.now()+360000});
    if (req.headers.has("authorization")) return new Response(null,{status:401});
    assert.equal(req.headers.get("x-browser-user"),"other");
    assert.equal(req.headers.get("x-linked-session"),"referral-session");
    forwarded.push(req.url);
    return Response.json({id:req.headers.get("x-browser-session")});
  };
  const start={origin,cookie,"x-startupbot-web":"1","x-startupbot-connect":mode};
  const credentials={action:"password",email:"fixture@example.test",password:"test-only"};
  const result=await request(mode==="account"?staff:personal,start,mode==="sign-in"?credentials:{code:"one",verifier:"two"});
  assert.equal(result.status,200);
  const both=cookie+"; "+result.headers.get("set-cookie").split(";")[0];
  const {id:linkedId}=await (await request(personal,{cookie:both})).json();
  assert.ok(linkedId && linkedId!==id);
  const write={cookie:both,origin,"x-startupbot-web":"1","x-startupbot-session":linkedId};
  const revoke=()=>env.WORKSPACES.get("web-session/"+id).exchange(id,null,Date.now()+60000);
  return {env,request,write,forwarded,revoke,credentials};
}

test("workspace revocation ends personal and staff access linked to a different account",async()=>{
  for (const mode of ["sign-in","account","exchange"]) {
    const {env,request,write,forwarded,revoke,credentials}=await inactiveWorkspaceLink(mode);
    const {cookie}=write;
    assert.equal((await request(staff,{cookie})).status,200);
    assert.equal((await request(staff,write,{action:"directory"})).status,200);
    forwarded.length=0;
    await revoke();
    assert.equal(await request(personal,{cookie}),null);
    assert.equal(await referralGateway(new Request(origin+personal,{method:"HEAD",headers:{cookie}}),env),null);
    assert.equal((await request(personal,write,{action:"invite"})).status,401);
    assert.equal((await request("/admin/ref",{cookie})).status,404);
    assert.equal((await request(staff,write,{action:"directory"})).status,404);
    assert.equal(forwarded.length,0);
    const fresh=await request(personal,{cookie,origin,"x-startupbot-web":"1","x-startupbot-connect":"sign-in"},credentials);
    assert.equal(fresh.status,200);
    assert.equal(forwarded.length,0);
    const next=cookie.split(";")[0]+"; "+fresh.headers.get("set-cookie").split(";")[0];
    const {id}=await (await request(personal,{cookie:next})).json();
    assert.notEqual(id,write["x-startupbot-session"]);
    const out=await request(personal,{...write,cookie:next,"x-startupbot-session":id},{action:"logout",account:"other"});
    assert.equal(out.headers.get("set-cookie").split(";")[0],"__Host-sb-referrals=off");
  }
});

test("withholds a linked response and any tab proof when the workspace is revoked in flight",async()=>{
  for (const path of [personal,staff]) {
    const {env,request,write,revoke}=await inactiveWorkspaceLink("sign-in");
    env.REFERRAL_PORTAL.fetch=async req=>{
      if (req.headers.has("authorization")) return new Response(null,{status:401});
      await revoke();
      return Response.json({proof:"fixture"});
    };
    const response=await request(path,write,{action:path===staff?"unlock":"report"});
    assert.equal(response.status,path===staff?404:401);
    assert.equal(response.headers.has("set-cookie"),false);
    assert.doesNotMatch(await response.text(),/fixture/);
  }
});

test("does not forward a linked write if the workspace is revoked while checking the limit",async()=>{
  const {env,request,write,forwarded,revoke}=await inactiveWorkspaceLink("account");
  env.MUTATE.limit=async()=>{ await revoke(); return {success:true}; };
  forwarded.length=0;
  assert.equal((await request(staff,write,{action:"directory"})).status,404);
  assert.equal(forwarded.length,0);
});

test("a workspace revoked during a new referral sign-in cannot issue a linked cookie",async()=>{
  const {env,id,cookie,request}=await fixture();
  env.REFERRAL_PORTAL.fetch=async req=>{
    if (req.headers.has("authorization")) return new Response(null,{status:401});
    await env.WORKSPACES.get("web-session/"+id).exchange(id,null,Date.now()+60000);
    return Response.json({userId:"other",sessionId:"new",expires:Date.now()+360000});
  };
  const headers={cookie,origin,"x-startupbot-web":"1","x-startupbot-connect":"sign-in"};
  const response=await request(personal,headers,{action:"password",email:"fixture@example.test",password:"test-only"});
  assert.equal(response.status,409);
  assert.equal(response.headers.has("set-cookie"),false);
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
