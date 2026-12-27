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
