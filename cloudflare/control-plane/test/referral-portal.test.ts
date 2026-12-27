import { createOTP } from "@better-auth/utils/otp";
import { base32 } from "@better-auth/utils/base32";
import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, expect, it, vi } from "vitest";
import accounts from "../../startupbot-accounts";
import { portal } from "../../startupbot-accounts/referral-portal";
import { productionIssuer } from "../../startupbot-accounts/referrals";
import { createAuth } from "../src/auth";
import { enrollment,hashPassword } from "../src/standalone-crypto";
import { issueSession } from "../src/standalone-session";
import { HTTPError,errorResponse } from "../src/http";

const issuer={...env,BETTER_AUTH_URL:productionIssuer as Env["BETTER_AUTH_URL"]};
beforeAll(async()=>{ await applyD1Migrations(env.DB,env.TEST_STANDALONE_MIGRATIONS); });

async function fixture(email="staff@startupbot.ai") {
  const ctx=createExecutionContext();
  const auth=createAuth(issuer,ctx,{authBaseURL:productionIssuer,allowedOrigins:new Set([productionIssuer]),emailFrom:env.EMAIL_FROM},"portal","StartupBot");
  const {internalAdapter}=await auth.$context;
  const user=await internalAdapter.createUser({name:"Staff",email,emailVerified:true,image:null},{method:"email-otp"});
  const {totpURI,sealed,backups}=await enrollment(issuer,user.id,email);
  const secret=new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get("secret")!));
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sb_security(userId,password,revision,totp,backups) VALUES(?,?,?,?,?)")
      .bind(user.id,"fixture","revision",sealed,backups),
    env.DB.prepare("INSERT INTO sb_require_mfa(userId) VALUES(?)").bind(user.id),
  ]);
  const response=await issueSession(new Request(productionIssuer),auth,user.id);
  const authorization="Bearer "+response.headers.get("set-auth-token");
  let sent="";
  const gateway={...issuer,EMAIL:{send:async(message:{text:string})=>{
    sent=message.text.match(/\b\d{8}\b/)?.[0] ?? "";
    if (!sent || !message.text.includes("2 minutes")) throw Error("missing staff code or wrong expiration");
  }} as unknown as Env["EMAIL"],STARTUPBOT_REFERRAL_ADMIN_ID:user.id,STARTUPBOT_REFERRAL_AGENT_GATE:"g".repeat(40)};
  const browser=crypto.randomUUID();
  await waitOnExecutionContext(ctx);
  async function call(route:string,body?:object,proof="",extra:Record<string,string>={}) {
    const context=createExecutionContext();
    const req=new Request("https://referrals.internal/"+route,{method:body?"POST":"GET",headers:{
      "content-type":"application/json",authorization,"x-browser-session":browser,"x-browser-user":user.id,
      "x-staff-session":proof,...extra,
    },body:body && JSON.stringify({account:user.id,...body})});
    try { return await portal(req,gateway,context); }
    catch(e){if(e instanceof HTTPError) return errorResponse(e.status,e.code);throw e;}
    finally {await waitOnExecutionContext(context);}
  }
  const cookie=response.headers.get("set-cookie")!.split(";")[0];
  async function codes() {
    const r=await call("staff",{action:"sendCode",lang:"en"});
    expect(r.status).toBe(200);
    const data=await r.json<{challengeId:string;expiresIn:number}>();
    expect(data.expiresIn).toBeGreaterThan(0);
    expect(data.expiresIn).toBeLessThanOrEqual(120000);
    return {challengeId:data.challengeId,otp:sent};
  }
  return {gateway,user,call,otp:createOTP(secret),cookie,codes,sent:()=>sent};
}

it("opens a personal report without staff data and requires a new authenticator code even for the Owner",async()=>{
  const {call,otp,user,gateway,codes}=await fixture();
  const member=await call("personal");
  expect(member.status).toBe(200);
  expect(await (await call("personal",{action:"check",account:user.id})).json()).toEqual({ok:true});
  expect((await call("personal",{action:"check",account:"other"})).status).toBe(409);
  expect(await member.text()).not.toContain("function teamControls");
  expect(await (await call("personal",{action:"report"})).json()).toMatchObject({role:"member"});
  expect((await call("personal",{action:"directory"})).status).toBe(403);
  expect((await call("staff",undefined,"",{authorization:"Bearer invalid"})).status).toBe(404);
  expect((await call("staff",undefined,"",{"x-browser-user":"another"})).status).toBe(404);
  expect((await call("staff")).status).toBe(200);
  expect((await call("staff",{action:"directory"})).status).toBe(410);
  expect((await call("staff",{action:"unlock",code:"recovery-code"})).status).toBe(401);
  const unlock={action:"unlock",code:await otp.totp(),...await codes()};
  expect((await call("staff",{...unlock,otp:undefined})).status).toBe(401);
  expect((await call("staff",unlock,"",{"x-browser-session":crypto.randomUUID()})).status).toBe(401);
  const proof=(await (await call("staff",unlock)).json<{proof:string}>()).proof;
  expect(proof).toHaveLength(48);
  expect((await call("staff",unlock)).status).toBe(401);
  const directory={action:"directory"};
  expect((await call("staff",directory,proof,{"x-browser-session":crypto.randomUUID()})).status).toBe(410);
  expect(await (await call("staff",directory,proof)).json()).toMatchObject({role:"owner"});
  const key=await (await call("staff",{action:"issueKey",scope:"aggregate"},proof)).json<{key:string}>();
  const headers={authorization:"Bearer "+key.key};
  expect((await call("summary",undefined,"",headers)).status).toBe(404);
  expect((await call("summary",undefined,"",{...headers,"x-agent-gate":gateway.STARTUPBOT_REFERRAL_AGENT_GATE})).status).toBe(200);
  const time=Date.now();
  const clock=vi.spyOn(Date,"now");
  try {
    clock.mockReturnValue(time+150000);
    expect((await call("staff",{action:"activity"},proof)).status).toBe(200);
    clock.mockReturnValue(time+275000);
    expect((await call("staff",{action:"check"},proof)).status).toBe(200);
    clock.mockReturnValue(time+331000);
    expect((await call("staff",directory,proof)).status).toBe(410);
  } finally {clock.mockRestore();}
  expect((await call("staff",{action:"close"},proof)).status).toBe(200);
  expect((await call("staff",directory,proof)).status).toBe(410);
  await env.DB.prepare("DELETE FROM sb_require_mfa WHERE userId=?").bind(user.id).run();
  expect((await call("staff")).status).toBe(404);
});

it("does not reveal the staff page to an ordinary or lookalike account",async()=>{
  const {call}=await fixture("staff@starupbot.ai");
  expect((await call("staff")).status).toBe(404);
  expect((await call("personal")).status).toBe(200);
});

it("throttles unsuccessful unlocks and requires a new session after a revoked grant",async()=>{
  const {call,gateway,user,otp,codes}=await fixture("moderator@startupbot.ai");
  const principal=await fixture("principal@startupbot.ai");
  gateway.STARTUPBOT_REFERRAL_ADMIN_ID=principal.user.id;
  expect((await call("staff")).status).toBe(404);
  const grant=()=>env.DB.prepare("INSERT INTO sb_referral_staff(principal,member,role,granted,grantId,permissions) VALUES(?,?,'mod',1,?,?)")
    .bind(principal.user.id,user.id,crypto.randomUUID(),JSON.stringify(["totals"])).run();
  await grant();
  const proof=(await (await call("staff",{action:"unlock",code:await otp.totp(),...await codes()})).json<{proof:string}>()).proof;
  expect((await call("staff",{action:"directory"},proof)).status).toBe(200);
  await env.DB.prepare("DELETE FROM sb_referral_staff WHERE member=?").bind(user.id).run();
  expect((await call("staff",{action:"directory"},proof)).status).toBe(404);
  await grant();
  expect((await call("staff",{action:"directory"},proof)).status).toBe(410);
  for (let i=0;i<6;i++) expect((await call("staff",{action:"unlock",code:"bad"})).status).toBe(i===5?429:401);
});

it("uses both codes once at password login and opens only the linked admin tab without asking again",async()=>{
  const {gateway,user,otp,sent}=await fixture("fresh@startupbot.ai");
  const password="synthetic staff login 583!";
  await env.DB.prepare("UPDATE sb_security SET password=? WHERE userId=?").bind(await hashPassword(password),user.id).run();
  const ctx=createExecutionContext();
  const post=(path:string,body:object,cookie="")=>accounts.fetch(new Request(productionIssuer+path,{
    method:"POST",headers:{origin:productionIssuer,"content-type":"application/json","x-startupbot-web":"1",
      "x-inbox-language":"en",cookie},body:JSON.stringify(body),
  }),gateway,ctx);
  const login=await post("/api/auth/sign-in/email",{email:user.email,password});
  expect(login.status).toBe(200);
  const pending=await login.json<{challengeId:string;challenge:string}>();
  expect(pending.challenge).toBe("staff");
  expect(login.headers.has("set-cookie")).toBe(false);
  const verify="/api/auth/two-factor/verify";
  const code=await otp.totp();
  const pair={challengeId:pending.challengeId,code,otp:sent()};
  expect((await post(verify,{...pair,otp:undefined})).status).toBe(401);
  expect((await post(verify,{...pair,code:"recovery-code"})).status).toBe(401);
  const loginResult=await post(verify,pair);
  expect(loginResult.status).toBe(200);
  expect(await loginResult.json()).toMatchObject({staffVerified:true});
  expect((await post(verify,pair)).status).toBe(401);
  const verifier="ab".repeat(32);
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));
  const challenge=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
  const issued=await post("/account/referrals",{challenge},loginResult.headers.get("set-cookie")!.split(";")[0]);
  const ticket=await issued.json<{code:string}>();
  const exchanged=await portal(new Request("https://referrals.internal/exchange",{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:ticket.code,verifier}),
  }),gateway,ctx);
  const {sessionId}=await exchanged.json<{sessionId:string}>();
  const browser=crypto.randomUUID();
  const open=(action:string,proof="",tab:string=browser)=>portal(new Request("https://referrals.internal/staff",{
    method:"POST",headers:{"x-linked-session":sessionId,"x-browser-session":tab,"x-browser-user":user.id,
      "x-staff-session":proof,"content-type":"application/json"},body:JSON.stringify({action,account:user.id}),
  }),gateway,ctx);
  expect((await open("directory")).status).toBe(410);
  const result=await (await open("enter")).json<{proof:string}>();
  expect(result.proof).toHaveLength(48);
  expect(await (await open("enter")).json()).toEqual({ready:false});
  expect((await open("directory",result.proof,crypto.randomUUID())).status).toBe(410);
  expect(await (await open("directory",result.proof)).json()).toMatchObject({role:"owner"});
  const time=Date.now(),clock=vi.spyOn(Date,"now");
  try {
    clock.mockReturnValue(time+90000);
    const next=await (await open("resume",result.proof)).json<{proof:string}>();
    expect(next.proof).toHaveLength(48);
    expect(next.proof).not.toBe(result.proof);
    expect((await open("directory",result.proof)).status).toBe(410);
    expect((await open("directory",next.proof)).status).toBe(200);
    clock.mockReturnValue(time+181000);
    expect(await (await open("resume",next.proof)).json()).toEqual({ready:false});
    expect((await open("directory",next.proof)).status).toBe(410);
  } finally {clock.mockRestore();}
  gateway.STARTUPBOT_REFERRAL_ADMIN_ID="disabled";
  expect((await open("directory",result.proof)).status).toBe(404);
  expect((await open("logout")).status).toBe(200);
  expect((await open("enter")).status).toBe(404);
  await waitOnExecutionContext(ctx);
});

it("exchanges an issuer login once, checks its browser proof and ends the report on issuer sign-out",async()=>{
  const {gateway,cookie,call,user}=await fixture();
  const ctx=createExecutionContext();
  const verifier="9e".repeat(32);
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));
  const challenge=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
  const issue=(extra:Record<string,string>={})=>accounts.fetch(new Request(productionIssuer+"/account/referrals",{
    method:"POST",headers:{origin:productionIssuer,"content-type":"application/json","x-startupbot-web":"1",cookie,...extra},
    body:JSON.stringify({challenge}),
  }),gateway,ctx);
  const invalidHeaders:Record<string,string>[]=[{origin:"https://outside.example"},{authorization:"Bearer fake"},{cookie:""},{"x-startupbot-web":"0"}];
  for (const invalid of invalidHeaders) expect((await issue(invalid)).ok).toBe(false);
  const issued=await issue();
  expect(issued.status).toBe(200);
  const {code}=await issued.json<{code:string}>();
  const exchange=(proof:string,ticket=code)=>portal(new Request("https://referrals.internal/exchange",{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:ticket,verifier:proof}),
  }),gateway,ctx);
  expect((await exchange("a".repeat(64))).status).toBe(401);
  const linked=await exchange(verifier);
  expect(linked.status).toBe(200);
  expect((await exchange(verifier)).status).toBe(401);
  const identity=await linked.json<{userId:string;sessionId:string}>();
  expect(identity.userId).toBe(user.id);
  expect(identity).not.toHaveProperty("token");
  const access=(route:string,body?:object,extra:Record<string,string>={})=>portal(new Request("https://referrals.internal/"+route,{
    method:body?"POST":"GET",headers:{"x-linked-session":identity.sessionId,"x-browser-session":crypto.randomUUID(),
      "x-browser-user":user.id,"content-type":"application/json",...extra},body:body && JSON.stringify(body),
  }),gateway,ctx);
  const page=await (await access("personal")).text();
  expect(page).toContain('"path":"/admin/ref"');
  expect(page).not.toContain(identity.sessionId);
  expect((await access("personal",{action:"report",account:user.id})).status).toBe(200);
  expect((await access("personal",{action:"directory"})).status).toBe(403);
  expect((await access("personal",{action:"invite",sender:"other@example.com",email:"friend@example.com",lang:"en"})).status).toBe(401);
  expect((await access("staff",{action:"directory"})).status).toBe(410);
  expect((await access("staff",undefined,{"x-browser-user":"other"})).status).toBe(404);
  expect((await call("staff",undefined,"",{"x-linked-session":identity.sessionId})).status).toBe(404);
  const later=await (await issue()).json<{code:string}>();
  await env.DB.prepare("UPDATE sb_referral_handoff SET expires=0").run();
  expect((await exchange(verifier,later.code)).status).toBe(401);
  const last=await (await issue()).json<{code:string}>();
  expect((await access("personal",{action:"logout",account:"another"})).status).toBe(403);
  expect((await access("personal",{action:"logout",account:user.id})).status).toBe(200);
  expect((await exchange(verifier,last.code)).status).toBe(401);
  expect((await access("personal")).status).toBe(401);
  expect((await access("staff")).status).toBe(404);
  await waitOnExecutionContext(ctx);
});
