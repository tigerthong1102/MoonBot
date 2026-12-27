import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { authorize } from "./auth.mjs";

test("web code, password and second factor use only the sealed grant and keep replies private",async () => {
  const host = "https://app.startupbot.ai";
  const grant = {code:"ABCD123456",secret:"a".repeat(64)};
  const email = "qa@example.test";
  const calls = [];
  const env = { WEB_SECRET:randomBytes(32).toString("base64"),LOGIN:{limit:()=>({success:true})},ACCOUNTS:{
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/v1/device/start") return Response.json(grant);
      const body = await request.json();
      calls.push({path,body,proof:request.headers.get("x-startupbot-challenge")});
      return Response.json({ ...(path.endsWith("send-code") ? {success:true} :
        path.endsWith("password") && !body.code ? {challenge:"totp"} : {ok:true}),debug:"private" });
    },
  }};
  const post = (path, data, cookie = "", origin = host) => authorize(new Request(host + "/api/web/" + path,{
    method:"POST",headers:{cookie,origin,"content-type":"application/json"},body:JSON.stringify(data)
  }),env);
  const first = await post("start",{email});
  const cookie = first.headers.get("set-cookie").split(";")[0];
  const input = {code:grant.code,proof:"test-proof",method:"send-code",email:"other@example.test", secret:"other"};
  assert.equal((await post("approve",input)).status,410);
  assert.equal((await post("approve",input,cookie,"https://other.example.test")).status,403);
  assert.equal((await post("approve",{...input,code:"FFFFFFFFFF"},cookie)).status,410);
  assert.equal((await post("approve",{...input,proof:""},cookie)).status,403);
  assert.equal(calls.length,0);
  assert.deepEqual(await (await post("approve",input,cookie)).json(),{sent:true});
  assert.deepEqual(calls[0],{path:"/api/auth/mobile/send-code",proof:"test-proof",body:{email,device:grant.code,secret:grant.secret}});
  assert.deepEqual(await (await post("approve",{...input,method:"confirm",value:"00001234"},cookie)).json(),{approved:true});
  assert.equal(calls[1].body.otp,"00001234");
  const password = {...input,method:"password",value:"test only"};
  assert.deepEqual(await (await post("approve",password,cookie)).json(),{factor:true});
  assert.deepEqual(await (await post("approve",{...password,factor:"001234"},cookie)).json(),{approved:true});
  assert.equal(calls[3].body.code,"001234");
  assert.equal((await post("start",{email,ref:"invalid"})).status,400);
  for (const raw of ["a123456780", "A1".repeat(12)]) {
    const issued = await post("start",{email,ref:raw});
    const saved = issued.headers.get("set-cookie").split(";")[0];
    const normalized = raw.length === 10 ? raw.toUpperCase() : raw.toLowerCase();
    for (const method of ["send-code","send-code","confirm"]) {
      const res = await post("approve",{...input,method,ref:"B123456780",value:"12345678"},saved);
      assert.equal(res.status,200);
      assert.equal(calls.at(-1).body.ref,normalized);
    }
    await post("approve",password,saved);
    assert.equal(Object.hasOwn(calls.at(-1).body,"ref"),false);
  }
});
