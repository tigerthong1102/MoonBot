import { createOTP } from "@better-auth/utils/otp";
import { base32 } from "@better-auth/utils/base32";
import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, expect, it, vi } from "vitest";
import worker from "../../startupbot-accounts";
import { createConsole } from "../../startupbot-accounts/local-console/console";
import { productionIssuer } from "../../startupbot-accounts/referrals";
import { createAuth } from "../src/auth";
import { enrollment, hashPassword } from "../src/standalone-crypto";

const issuer={...env,BETTER_AUTH_URL:productionIssuer as Env["BETTER_AUTH_URL"]};
const origin="http://127.0.0.1:51234";
const host=new URL(origin).host;
const identity="/api/auth/get-session";
const browser={"sec-fetch-site":"same-origin","x-startupbot-web":"1","content-type":"application/json"};
const proof="x-console-session";
const password="local fixture password only";

beforeAll(async()=>{ await applyD1Migrations(env.DB,env.TEST_STANDALONE_MIGRATIONS); });

function fixture(id:string) {
  const log:string[]=[];
  const app=createConsole({...issuer,STARTUPBOT_REFERRAL_ADMIN_ID:id},origin,(event,status)=>log.push(event+" "+status));
  const dispatch=(path:string,headers:Record<string,string>,body?:object)=>app.dispatch(new Request(origin+path,{
    method:body ? "POST":"GET",headers:{host,...headers},body:body && JSON.stringify(body),
  }));
  const bootstrap=()=>dispatch(identity,{...browser,[proof]:app.launch});
  return {app,dispatch,bootstrap,log};
}

it("requires a single-use launch proof, exact loopback host and request origin, and limits sign-in bursts",async()=>{
  const {app,dispatch,bootstrap}=fixture("owner");
  expect((await dispatch("/referrals",{cookie:"foreign=ignored","sec-fetch-site":"none"})).status).toBe(200);
  const denied:Record<string,string>[]=[{host:"elsewhere.test"},{"sec-fetch-site":"cross-site"},{cookie:"personal=session"},
    {"x-forwarded-for":"127.0.0.1"},{[proof]:"a".repeat(64)}];
  for (const bad of denied) {
    expect((await dispatch(identity,{...browser,[proof]:app.launch,...bad})).status).toBe(404);
  }
  const r=await bootstrap();
  expect(r.status).toBe(200);
  expect((await bootstrap()).status).toBe(404);
  expect((await dispatch("/referrals",{})).status).toBe(404);
  const tab={...browser,[proof]:r.headers.get(proof)!};
  expect((await dispatch("/api/auth/sign-in/email",{...tab,origin:"https://outside.test"},{})).status).toBe(404);
  for (let i=0;i<7;i++)
    expect((await dispatch("/api/auth/sign-in/email",{...tab,origin},{email:"wrong@outside.test",password})).status)
      .toBe(i===6 ? 429:401);
  await app.close();
  expect((await dispatch(identity,tab)).status).toBe(404);
});

it("expires unopened and idle launch credentials without a browser timer",async()=>{
  const clock=vi.spyOn(Date,"now");
  const now=Date.now();
  try {
    const first=fixture("owner");
    clock.mockReturnValue(now+61000);
    expect((await first.bootstrap()).status).toBe(404);
    const second=fixture("owner");
    const tab=(await second.bootstrap()).headers.get(proof)!;
    clock.mockReturnValue(now+242000);
    expect((await second.dispatch(identity,{...browser,[proof]:tab})).status).toBe(404);
    expect(second.app.expired()).toBe(true);
  } finally {clock.mockRestore();}
});

it("does not allow a browser activity pulse to extend the pre-login deadline",async()=>{
  const clock=vi.spyOn(Date,"now");
  const now=Date.now();
  try {
    const {dispatch,app,bootstrap}=fixture("owner");
    const tab={...browser,origin,[proof]:(await bootstrap()).headers.get(proof)!};
    clock.mockReturnValue(now+155000);
    expect((await dispatch("/activity",tab,{})).status).toBe(200);
    clock.mockReturnValue(now+170000);
    expect(app.expired()).toBe(false);
    expect((await dispatch("/v1/referrals/summary",{})).status).toBe(404);
    clock.mockReturnValue(now+181000);
    expect(app.expired()).toBe(true);
  } finally {clock.mockRestore();}
});

for (const owner of [true,false]) it("verifies a real issuer password and authenticator before granting console access, owner="+owner,async()=>{
  const ctx=createExecutionContext();
  const auth=createAuth(issuer,ctx,{authBaseURL:productionIssuer,allowedOrigins:new Set([productionIssuer]),emailFrom:env.EMAIL_FROM},"local","StartupBot");
  const email="staff@startupbot.ai";
  const {internalAdapter}=await auth.$context;
  const user=await internalAdapter.createUser({name:"Staff",email,emailVerified:true,image:null},{method:"email-otp"});
  await waitOnExecutionContext(ctx);
  const {totpURI,sealed,backups}=await enrollment(issuer,user.id,email);
  const secret=new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get("secret")!));
  const code=await createOTP(secret).totp();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sb_security(userId,password,revision,totp,backups) VALUES(?,?,?,?,?)")
      .bind(user.id,await hashPassword(password),"revision",sealed,backups),
    env.DB.prepare("INSERT INTO sb_require_mfa(userId) VALUES(?)").bind(user.id),
  ]);
  const remote=vi.spyOn(globalThis,"fetch").mockImplementation(async(input,init)=>{
    const request=new Request(input,init);
    expect(new URL(request.url).origin).toBe(productionIssuer);
    expect(request.headers.has(proof)).toBe(false);
    const ctx=createExecutionContext();
    const response=await worker.fetch(request,issuer,ctx);
    await waitOnExecutionContext(ctx);
    return response;
  });
  const {app,dispatch,bootstrap,log}=fixture(owner ? user.id : "other-owner");
  try {
    const r=await bootstrap();
    const tab={...browser,origin,[proof]:r.headers.get(proof)!};
    const signIn=await dispatch("/api/auth/sign-in/email",tab,{email,password});
    const challenge=await signIn.json<{challengeId:string}>();
    expect(challenge).toMatchObject({challenge:"totp"});
    const verify=await dispatch("/api/auth/two-factor/verify",tab,{challengeId:challenge.challengeId,code});
    expect(verify.headers.has("set-cookie")).toBe(false);
    expect(verify.status).toBe(owner ? 200:410);
    if (!owner) {
      expect(app.expired()).toBe(true);
      expect((await dispatch(identity,tab)).status).toBe(404);
      return;
    }
    const session=await dispatch(identity,tab);
    expect(await session.json()).toEqual({user:{id:user.id,email}});
    const post=(action:string,details={})=>dispatch("/v1/referrals",tab,{action,account:user.id,...details});
    expect(await (await post("directory")).json()).toMatchObject({role:"owner"});
    const key=await (await post("issueKey",{scope:"aggregate"})).json<{key:string}>();
    expect(key.key).toBeTruthy();
    const summary=()=>dispatch("/v1/referrals/summary",{authorization:"Bearer "+key.key});
    expect((await summary()).status).toBe(200);
    const clock=vi.spyOn(Date,"now");
    const now=Date.now();
    try {
      clock.mockReturnValue(now+155000);
      expect((await dispatch("/activity",tab,{})).status).toBe(200);
      clock.mockReturnValue(now+277000);
      expect(app.expired()).toBe(false);
      expect((await post("directory")).status).toBe(200);
      clock.mockReturnValue(now+336000);
      expect(app.expired()).toBe(true);
    } finally { clock.mockRestore(); }
    await env.DB.prepare("DELETE FROM session WHERE userId=?").bind(user.id).run();
    expect((await summary()).status).toBe(404);
    expect((await post("directory")).status).toBe(404);
    expect(app.expired()).toBe(true);
    for (const privateValue of [email,password,key.key,app.launch,user.id]) expect(log.join(" ")).not.toContain(privateValue);
  } finally {await app.close();remote.mockRestore();}
});
