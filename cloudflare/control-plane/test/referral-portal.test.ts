import { createOTP } from "@better-auth/utils/otp";
import { base32 } from "@better-auth/utils/base32";
import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, expect, it, vi } from "vitest";
import { portal } from "../../startupbot-accounts/referral-portal";
import { productionIssuer } from "../../startupbot-accounts/referrals";
import { createAuth } from "../src/auth";
import { enrollment } from "../src/standalone-crypto";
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
  const gateway={...issuer,STARTUPBOT_REFERRAL_ADMIN_ID:user.id,STARTUPBOT_REFERRAL_AGENT_GATE:"g".repeat(40)};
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
  return {gateway,user,call,otp:createOTP(secret)};
}

it("opens a personal report without staff data and requires a new authenticator code even for the Owner",async()=>{
  const {call,otp,user,gateway}=await fixture();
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
  const unlock={action:"unlock",code:await otp.totp()};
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
  const {call,gateway,user,otp}=await fixture();
  const principal=await fixture("principal@startupbot.ai");
  gateway.STARTUPBOT_REFERRAL_ADMIN_ID=principal.user.id;
  expect((await call("staff")).status).toBe(404);
  const grant=()=>env.DB.prepare("INSERT INTO sb_referral_staff(principal,member,role,granted,grantId,permissions) VALUES(?,?,'mod',1,?,?)")
    .bind(principal.user.id,user.id,crypto.randomUUID(),JSON.stringify(["totals"])).run();
  await grant();
  const proof=(await (await call("staff",{action:"unlock",code:await otp.totp()})).json<{proof:string}>()).proof;
  expect((await call("staff",{action:"directory"},proof)).status).toBe(200);
  await env.DB.prepare("DELETE FROM sb_referral_staff WHERE member=?").bind(user.id).run();
  expect((await call("staff",{action:"directory"},proof)).status).toBe(404);
  await grant();
  expect((await call("staff",{action:"directory"},proof)).status).toBe(410);
  for (let i=0;i<6;i++) expect((await call("staff",{action:"unlock",code:"bad"})).status).toBe(i===5?429:401);
});
