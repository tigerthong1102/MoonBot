import { staffReport } from "../../startupbot-accounts/referral-dashboard";
import { manageKey, manageStaff, referralSummary } from "../../startupbot-accounts/referral-access";
import rules from "../../startupbot-accounts/referral-permissions.json";
import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { notifyInviter } from "../../startupbot-accounts/referral-notices";
import { joinWrites, inviteBinding, referralProfile } from "../../startupbot-accounts/referrals";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import worker from "../../startupbot-accounts";
import { withBoundedRequestBody } from "../src/http";
import { createAuth } from "../src/auth";
import { issueSession } from "../src/standalone-session";
import { digest } from "../src/standalone-crypto";
import type { TransactionalEmailSender } from "../src/email";

import { productionIssuer as origin } from "../../startupbot-accounts/referrals";

const serviceKey = "a".repeat(48);
const fixtureEnv = { ...env, BETTER_AUTH_URL:origin as Env["BETTER_AUTH_URL"], STARTUPBOT_REFERRAL_SERVICE_KEY:serviceKey, STARTUPBOT_INVITE_GATEWAY_KEY:"g".repeat(40) };
const route = "/v1/friend-invites";
const alice = "alice@example.test", bob = "bob@example.test";
const outbox: Parameters<TransactionalEmailSender["send"]>[0][] = [];
const EMAIL = { async send(message: typeof outbox[number]) { outbox.push(message); } } as unknown as Env["EMAIL"];
beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_STANDALONE_MIGRATIONS); });
beforeEach(async () => {
  outbox.length = 0;
  await env.DB.batch([env.DB.prepare("DELETE FROM sb_auth_limit"), env.DB.prepare("DELETE FROM sb_friend_invite_stops"),env.DB.prepare("DELETE FROM sb_referral_copy")]);
});

async function login(email: string, name = "Hà Nguyễn", mfa?: "enabled" | "required") {
  const ctx = createExecutionContext();
  const auth = createAuth(fixtureEnv, ctx, { authBaseURL: origin, allowedOrigins: new Set([origin]), emailFrom: env.EMAIL_FROM }, "test", "StartupBot");
  const { internalAdapter } = await auth.$context;
  const user = await internalAdapter.createUser({ email, emailVerified: true, name, image: null }, { method: "email-otp" });
  if (mfa) {
    await env.DB.prepare("INSERT INTO sb_security(userId,password,revision,totp) VALUES(?,?,?,?)")
      .bind(user.id,"test","fixture","test").run();
    if (mfa==="required") await env.DB.prepare("INSERT INTO sb_require_mfa(userId) VALUES(?)").bind(user.id).run();
  }
  const response = await issueSession(new Request(origin), auth, user.id);
  await waitOnExecutionContext(ctx);
  return { id:user.id, cookie: response.headers.get("set-cookie")!.split(";")[0], authorization: "Bearer " + response.headers.get("set-auth-token") };
}

async function request(path: string, headers: Record<string, string>, body?: string, mail = EMAIL) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(origin + path, {
    method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", origin, ...headers }, body,
  }), { ...fixtureEnv, EMAIL: mail }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}
const invite = { email: bob, sender: alice, lang: "vi" };
it("applies published text only to the selected language without changing the QR target", async () => {
  const { cookie } = await login(alice);
  for (const [field,value] of [["title","Mời cả nhóm"],["subject","Lời mời từ {sender}"],["hint","Hẹn gặp bạn trong nhóm!"],["join","Tham gia ngay"]]) {
    await env.DB.prepare("INSERT INTO sb_referral_copy(locale,field,revision,value,changed,editor) VALUES('vi',?,1,?,1,'owner')").bind(field,value).run();
  }
  const profile = (locale:string)=>request("/v1/friend-referral",{cookie},JSON.stringify({locale}));
  const {title,code}=await (await profile("vi")).json<{title:string;code:string}>();
  expect(title).toBe("Mời cả nhóm");
  expect(await (await profile("en")).json()).toEqual({sender:alice,code});
  expect((await request(route,{cookie},JSON.stringify(invite))).status).toBe(202);
  expect(outbox[0].subject).toBe("Lời mời từ "+alice);
  for (const part of [outbox[0].text,outbox[0].html]) {
    expect(part).toContain("Hẹn gặp bạn trong nhóm!");
    expect(part).toContain("Tham gia ngay");
    expect(part).toContain("https://app.startupbot.ai/"+code);
  }
});
it("delivers separate localized invitations in both directions without account or workspace grants", async () => {
  const { cookie } = await login(alice);
  const a = await request(route, { cookie }, JSON.stringify({ ...invite, email: " BOB@example.test " }));
  expect(a.status).toBe(202);
  expect(await a.json()).toEqual({ accepted: true });
  expect(await env.DB.prepare('SELECT id FROM "user" WHERE email=?').bind(bob).first()).toBeNull();
  const { authorization } = await login(bob, "");
  const b = await request(route, { authorization }, JSON.stringify({ email: alice, sender: bob, lang: "en" }));
  expect(b.status).toBe(202);
  expect(outbox).toHaveLength(2);
  for (const [index, from, to] of [[0, alice, bob], [1, bob, alice]] as const) {
    const mail = outbox[index];
    expect(mail.to).toBe(to);
    expect(mail).toHaveProperty("replyTo", from);
    expect(mail.from).toEqual({ name: "StartupBot", email: env.EMAIL_FROM });
    for (const part of [mail.html, mail.text]) {
      expect(part).toContain(from);
      expect(part).toMatch(/https:\/\/app\.startupbot\.ai\/[A-Z][A-Z0-9]{8}[0-9](?![a-zA-Z0-9/])/);
      expect(part).not.toContain("/download/");
      expect(part).not.toContain(to);
      expect(part).not.toMatch(/Private Name|\/account#|\/rooms|password|token=/i);
    }
  }
  expect(outbox[0].subject).toBe(`Bạn ${alice} mời bạn tham gia StartupBot`);
  expect(outbox[1].subject).toBe(bob + " invited you to join StartupBot");
});

it("never presents a self-asserted profile name as a verified sender", async () => {
  const { authorization } = await login(alice, "Payroll");
  const response = await request(route, { authorization }, JSON.stringify(invite));
  expect(response.status).toBe(202);
  expect(outbox).toHaveLength(1);
  expect(outbox[0].subject).toBe(`Bạn ${alice} mời bạn tham gia StartupBot`);
  expect(outbox[0]).toHaveProperty("replyTo", alice);
  expect(JSON.stringify(outbox[0])).not.toContain("Payroll");
});

it("renders Pashto with RTL mail and an RTL opt-out page", async () => {
  const { cookie } = await login(alice);
  expect((await request(route, { cookie }, JSON.stringify({ ...invite, lang: "ps-AF" }))).status).toBe(202);
  const message = outbox[0];
  expect(message.subject).toContain(`\u2068${alice}\u2069`);
  expect(message.html).toContain('lang="ps" dir="rtl"');
  expect(message.text).toMatch(/https:\/\/app\.startupbot\.ai\/[A-Z][A-Z0-9]{8}[0-9]/);
  const url = new URL(message.text.split("\n").at(-1)!);
  expect(await (await request(url.pathname + url.search, {})).text()).toContain('lang="ps" dir="rtl"');
});

it("requires a current verified sender, one recipient and the expected origin", async () => {
  const { cookie } = await login(alice);
  const body = JSON.stringify(invite);
  expect((await request(route, {}, body)).status).toBe(401);
  expect((await request(route, { cookie, authorization: "Bearer invalid" }, body)).status).toBe(401);
  expect((await request(route, { cookie, origin: "https://example.test" }, body)).status).toBe(403);
  expect((await request(route, { cookie, origin: "" }, body)).status).toBe(403);
  expect((await request(route, { cookie }, JSON.stringify({ ...invite, sender: bob }))).status).toBe(401);
  for (const patch of [{ email: alice.toUpperCase() }, { email: [bob] }, { email: bob + ",other@test.com" },
    { email: "a@a.test\r\nBcc: foo@test.com" }, { email: "a@host" }, { subject: "custom" }, { url: "https://elsewhere.test" }]) {
    expect((await request(route, { cookie }, JSON.stringify({ ...invite, ...patch }))).status).toBe(400);
  }
  expect((await request(route, { cookie }, "x".repeat(1025))).status).toBe(413);
  await env.DB.prepare('UPDATE "user" SET emailVerified=0 WHERE email=?').bind(alice).run();
  expect((await request(route, { cookie }, body)).status).toBe(401);
  await env.DB.prepare('DELETE FROM "session"').run();
  expect((await request(route, { cookie }, body)).status).toBe(401);
  expect(outbox).toHaveLength(0);
});

it("serializes concurrent deliveries and bounds the sender without consuming sign-in mail limits", async () => {
  const { cookie } = await login(alice);
  const send = (email: string) => request(route, { cookie }, JSON.stringify({ ...invite, email }));
  expect((await Promise.all([send(bob), send(bob.toUpperCase())])).map(r => r.status).sort()).toEqual([202,429]);
  for (let n = 0; n < 3; n++) expect((await send("friend" + n + "@example.test")).status).toBe(202);
  expect((await send("other@example.test")).status).toBe(429);
  expect(outbox).toHaveLength(4);
  const otp = await digest(env, "limit", "send", bob);
  expect(await env.DB.prepare("SELECT 1 FROM sb_auth_limit WHERE bucket=?").bind(otp).first()).toBeNull();
});

it("reserves the last twenty provider slots for distinct senders and resets both counters together", async () => {
  const provider = await digest(env, "limit", "friend-global", "daily");
  const a = await login(alice);
  const b = await login("second@example.test");
  const send = (cookie: string, sender: string, email: string) =>
    request(route, { cookie }, JSON.stringify({ ...invite, sender, email }));
  const used = () => env.DB.prepare("SELECT attempts FROM sb_auth_limit WHERE bucket=?").bind(provider).first("attempts");
  await env.DB.prepare("INSERT INTO sb_auth_limit VALUES (?,29,?)").bind(provider, Date.now()+60000).run();
  expect((await send(a.cookie, alice, bob)).status).toBe(202);
  expect(outbox).toHaveLength(1);
  expect((await send(a.cookie, alice, "next@example.test")).status).toBe(202);
  expect(await used()).toBe(30);
  expect(outbox).toHaveLength(1);
  await Promise.all(["one@example.test","two@example.test"].map(email => send(b.cookie, "second@example.test", email)));
  expect(await used()).toBe(31);
  expect(outbox).toHaveLength(2);
  await env.DB.prepare("UPDATE sb_auth_limit SET expires=0 WHERE bucket=?").bind(provider).run();
  await send(a.cookie, alice, "again@example.test");
  expect(await used()).toBe(1);
  expect(outbox).toHaveLength(3);
});

it("enforces the provider ceiling across competing verified accounts without exposing capacity", async () => {
  const provider = await digest(env, "limit", "friend-global", "daily");
  await env.DB.prepare("INSERT INTO sb_auth_limit VALUES (?,49,?)").bind(provider, Date.now()+60000).run();
  const a = await login(alice), b = await login(bob);
  const responses = await Promise.all([
    request(route, {cookie:a.cookie}, JSON.stringify(invite)),
    request(route, {cookie:b.cookie}, JSON.stringify({ ...invite, sender:bob, email:alice })),
  ]);
  for (const response of responses) {
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted:true });
  }
  expect(outbox).toHaveLength(1);
  expect(await env.DB.prepare("SELECT attempts FROM sb_auth_limit WHERE bucket=?").bind(provider).first("attempts")).toBe(50);
});

it("does not promise delivery or automatically repeat an ambiguous send", async () => {
  const { cookie } = await login(alice);
  const failing = { async send() { throw Error("private provider failure"); } } as unknown as Env["EMAIL"];
  const first = await request(route, { cookie }, JSON.stringify(invite), failing);
  expect(first.status).toBe(202);
  expect(await first.json()).toEqual({ accepted: true });
  expect((await request(route, { cookie }, JSON.stringify(invite))).status).toBe(429);
  expect(outbox).toHaveLength(0);
});

it("keeps opt-out private, ignores link previews and requires a valid capability", async () => {
  const { cookie, id } = await login(alice);
  const send = () => request(route, { cookie }, JSON.stringify(invite));
  await send();
  const link = new URL(outbox[0].text.split("\n").at(-1)!);
  const path = link.pathname + link.search;
  const data = link.hash.slice(1);
  const preview = await request(path, {});
  expect(await preview.text()).toContain("Ngừng nhận email");
  expect((await request(path, {}, data + "bad")).status).toBe(400);
  expect(await env.DB.prepare("SELECT 1 FROM sb_friend_invite_stops").first()).toBeNull();
  expect((await request(path, {}, data)).status).toBe(200);
  expect((await request(path, {}, data)).status).toBe(200);
  await env.DB.prepare("DELETE FROM sb_auth_limit").run();
  expect(await (await send()).json()).toEqual({ accepted: true });
  expect(outbox).toHaveLength(1);
  for (const bucket of [await digest(env, "limit", "friend-global", "daily"),
    await digest(env, "limit", "friend-dispatch", id)]) {
    expect(await env.DB.prepare("SELECT 1 FROM sb_auth_limit WHERE bucket=?").bind(bucket).first()).toBeNull();
  }
});

it("shares one public code across clients and keeps attribution out of ordinary profiles", async () => {
  const { cookie, authorization } = await login(alice);
  const path = "/v1/friend-referral";
  const profile = await (await request(path, {cookie}, "{}")).json<{sender:string;code:string}>();
  expect(profile).toEqual({ sender:alice, code:expect.stringMatching(/^[A-Z][A-Z0-9]{8}[0-9]$/) });
  expect(await (await request(path, {authorization}, "{}")).json()).toEqual(profile);
  expect((await request(path, {authorization}, JSON.stringify({sender:bob}))).status).toBe(400);
  expect((await request(path, {}, "{}")).status).toBe(401);
  expect(await (await request("/v1/me", {authorization})).json()).not.toHaveProperty("referral");
  expect(await (await request("/v1/me", {authorization, "x-startupbot-referral":"1"})).json()).not.toHaveProperty("referral");
  const me = await (await request("/v1/me", {authorization, "x-startupbot-referral":serviceKey})).json();
  expect(me).toHaveProperty("referral", { code: profile.code, invitedBy:null, joined:null, review:false });
  await request(route, { cookie }, JSON.stringify(invite));
  for (const part of [outbox[0].text, outbox[0].html]) {
    expect(part).toContain("https://app.startupbot.ai/" + profile.code);
    expect(part).toContain("Tham gia StartupBot");
    expect(part).toContain("Build Your AI Team");
    expect(part).not.toContain("apps.apple.com");
    expect(part).not.toContain("/download/");
    expect(part).not.toMatch(/#contact=|conversation\/|Tham gia cuộc trò chuyện|chia sẻ ghi chú cuộc họp/);
  }
  expect(outbox[0].html).toContain('src="cid:startupbot-logo"');
  expect(outbox[0].html).toContain('src="cid:startupbot-invite"');
  expect(await env.DB.prepare("SELECT count(*) n FROM sb_friend_mail WHERE code=?").bind(profile.code).first("n")).toBe(1);
  expect(await env.DB.prepare("SELECT count(*) n FROM sb_friend_joins").first("n")).toBe(0);
});

it("normalizes Gmail aliases for self-invite limits and opt-out", async () => {
  const sender = "sender@gmail.com";
  const { cookie } = await login(sender);
  const send = (email: string) => request(route, {cookie}, JSON.stringify({ ...invite, sender, email }));
  expect((await send("s.en.der+me@googlemail.com")).status).toBe(400);
  expect((await send("friend+test@gmail.com")).status).toBe(202);
  expect((await send("f.r.i.end@googlemail.com")).status).toBe(429);
  const link = new URL(outbox[0].text.split("\n").at(-1)!);
  expect((await request(link.pathname + link.search, {}, link.hash.slice(1))).status).toBe(200);
  await env.DB.prepare("DELETE FROM sb_auth_limit").run();
  expect((await send("friend@gmail.com")).status).toBe(202);
  expect(outbox).toHaveLength(1);
});

it("only a trusted gateway can scope the IP limit to a mobile peer", async () => {
  const { authorization } = await login(alice);
  const ip = "192.0.2.99", peer = "1".repeat(64);
  const bucket = await digest(env, "limit", "friend-ip", ip);
  await env.DB.prepare("INSERT INTO sb_auth_limit VALUES (?,20,?)").bind(bucket, Date.now()+60000).run();
  const headers = { authorization, "cf-connecting-ip":ip, "x-startupbot-invite-peer":peer };
  const send = (key: string) => request(route, { ...headers, "x-startupbot-invite-gateway":key }, JSON.stringify(invite));
  expect((await send("x".repeat(40))).status).toBe(429);
  expect((await send(fixtureEnv.STARTUPBOT_INVITE_GATEWAY_KEY)).status).toBe(202);
  const clientBucket = await digest(env, "limit", "friend-ip", "mobile:" + peer);
  expect(await env.DB.prepare("SELECT attempts FROM sb_auth_limit WHERE bucket=?").bind(clientBucket).first("attempts")).toBe(1);
  expect(outbox).toHaveLength(1);
});

it("requires a current verified account for every private referral action", async () => {
  const {id, cookie} = await login(alice);
  const call = (action:string, session = "") => request("/v1/referrals",
    {"x-startupbot-web":"1",cookie:session}, JSON.stringify({account:id,lang:"en",action}));
  for (const action of ["report","directory","leaders","card","notify"]) {
    expect((await call(action)).status).toBe(401);
  }
  expect((await call("report",cookie)).status).toBe(200);
  await env.DB.prepare('UPDATE "user" SET emailVerified=0 WHERE id=?').bind(id).run();
  expect((await call("report",cookie)).status).toBe(401);
  await env.DB.prepare('UPDATE "user" SET emailVerified=1 WHERE id=?').bind(id).run();
  await env.DB.prepare('DELETE FROM "session" WHERE userId=?').bind(id).run();
  expect((await call("report",cookie)).status).toBe(401);
});

it("counts a landing separately, masks the signup and claims a single invitation receipt", async () => {
  const owner = await login(alice);
  const {code} = await referralProfile(fixtureEnv,owner.id);
  const profile = await request("/v1/friend-referral",{cookie:owner.cookie},JSON.stringify({locale:"vi"}));
  expect(profile.status).toBe(200);
  expect(await env.DB.prepare("SELECT language FROM sb_friend_activity WHERE code=?").bind(code).first("language")).toBe("vi");
  const person = await login("testing+tag@example.test");
  const headers = {cookie:owner.cookie,"x-startupbot-web":"1"};
  const call = (data: object) => request("/v1/referrals",headers,JSON.stringify({account:owner.id,lang:"vi",...data}));
  expect((await call({action:"visit",code})).status).toBe(200);
  expect((await call({action:"directory"})).status).toBe(403);
  expect((await call({action:"report",account:person.id})).status).toBe(409);
  expect((await call({action:"report",code})).status).toBe(403);
  expect((await call({action:"leaders",code})).status).toBe(403);
  expect((await call({action:"card",account:person.id})).status).toBe(409);
  expect((await call({action:"card",code})).status).toBe(403);
  expect((await call({action:"card",results:true})).status).toBe(409);
  expect(await (await call({action:"leaders"})).json()).toEqual({leaders:null});
  const card = await (await call({action:"card"})).json();
  expect(card).toMatchObject({link:expect.stringContaining(code),amount:null,qr:expect.stringMatching(/^iVBOR/)});
  expect(JSON.stringify(card)).not.toContain(owner.id);
  expect(await (await call({action:"report"})).json()).toMatchObject({totals:{visits:1,joins:0,paid:0}});
  const signup = await withBoundedRequestBody(new Request(origin,{
    method:"POST",body:"{}",cf:{country:"VN"},headers:{"cf-ipcountry":"US"},
  }));
  const join = await joinWrites(fixtureEnv,signup,person.id,"testing+tag@example.test",
    code,await inviteBinding(fixtureEnv,code));
  await env.DB.batch(join);
  const workerEnv = {...fixtureEnv,EMAIL};
  await Promise.all([notifyInviter(workerEnv,person.id),notifyInviter(workerEnv,person.id)]);
  expect(outbox).toHaveLength(1);
  expect(outbox[0].subject).toBe("•••ng@example.test đã nhận lời mời tham gia StartupBot của bạn");
  expect(JSON.stringify(outbox[0])).not.toContain("testing");
  const report = await call({action:"report"});
  expect(report.headers.get("cache-control")).toContain("no-store");
  const data = await report.json();
  expect(data).toMatchObject({totals:{visits:1,joins:1,paid:null},
    rows:[{masked:"•••ng@example.test",plan:null,commission:null}]});
  expect(JSON.stringify(data)).not.toContain(person.id);
  expect(JSON.stringify(data)).not.toContain("testing+tag");
  expect((await call({action:"notify",enabled:false})).status).toBe(200);
  const third = await login("third@example.test");
  await env.DB.batch(await joinWrites(fixtureEnv,new Request(origin,{headers:{"cf-ipcountry":"US"}}),third.id,"third@example.test",
    code,await inviteBinding(fixtureEnv,code)));
  await notifyInviter(workerEnv,third.id);
  expect(outbox).toHaveLength(1);
  expect(await (await call({action:"report"})).json()).toMatchObject({notify:false,totals:{joins:2}});

  const staff = await login("reviewer@startupbot.ai", "Reviewer", "required");
  const directory = await adminReport(staff);
  expect(directory.status).toBe(200);
  const summary = await directory.json();
  expect(summary).toMatchObject({rows:[{code,visits:1,joins:2}],totals:{visits:1,joins:2}});
  expect(summary).toMatchObject({countries:[{country:"VN",joins:1},{country:null,joins:1}]});
  expect(summary).toMatchObject({rows:[{code,email:alice,position:1}]});
  const {post}=management(staff);
  for (const search of [alice.toUpperCase(),code.toLowerCase().slice(1)]) {
    expect(await (await post(staff,"directory",{search})).json()).toMatchObject({rows:[{code,email:alice,position:1}]});
  }
  expect(await (await post(staff,"directory",{search:"%"})).json()).toMatchObject({rows:[]});
  expect((await post(owner,"directory",{search:alice})).status).toBe(403);
  expect((await post(owner,"ownerLeaders")).status).toBe(403);
  expect((await post(staff,"directory",{search:"x".repeat(255)})).status).toBe(400);
  expect(await referralProfile(fixtureEnv,person.id)).toMatchObject({inviterOwner:owner.id});
  const reportKey="r".repeat(40);
  const sources = async (headers:Record<string,string>={}) => {
    const ctx=createExecutionContext();
    const response=await worker.fetch(new Request(origin+"/v1/referral-sources", {
      method:"POST", headers:{"content-type":"application/json","x-startupbot-referral":serviceKey,
        "x-startupbot-friend-report":reportKey,...headers},body:JSON.stringify([code]),
    }),{...fixtureEnv,STARTUPBOT_FRIEND_REPORT_KEY:reportKey},ctx);
    await waitOnExecutionContext(ctx);
    return response;
  };
  expect((await sources({origin})).status).toBe(404);
  expect((await sources({"x-startupbot-referral":""})).status).toBe(404);
  expect((await sources({"x-startupbot-friend-report":""})).status).toBe(404);
  expect(await (await sources()).json()).toEqual([{code,owner:owner.id}]);
  await env.DB.prepare('DELETE FROM "user" WHERE id=?').bind(owner.id).run();
  expect(await referralProfile(fixtureEnv,person.id)).toMatchObject({invitedBy:code,inviterRetired:true});
  expect(await (await sources()).json()).toEqual([{code,owner:null}]);
});

it("keeps ties, global signup counts and country totals when the directory is filtered", async () => {
  const staff = await login("ranking@startupbot.ai", "Reviewer", "required");
  const {post} = management(staff);
  for (const [name, count] of [["leader", 2], ["peer-a", 1], ["peer-b", 1]] as const) {
    const inviter = await login(name + "@example.test");
    const {code} = await referralProfile(fixtureEnv, inviter.id);
    for (let i = 0; i < count; i++) {
      const email = name + "-member-" + i + "@example.test";
      const member = await login(email);
      const signup = new Request(origin, {cf:{country:i ? "JP" : "VN"}});
      await env.DB.batch(await joinWrites(fixtureEnv, signup, member.id, email,
        code, await inviteBinding(fixtureEnv, code)));
    }
  }
  const totals = {joins:4};
  const countries = [{country:"VN", joins:3}, {country:"JP", joins:1}];
  expect(await (await post(staff, "directory")).json()).toMatchObject({
    totals, countries, rows:[{position:1, joins:2}, {position:2, joins:1}, {position:2, joins:1}],
  });
  const email = "peer-b@example.test";
  expect(await (await post(staff, "directory", {search:email})).json()).toMatchObject({
    totals, countries, rows:[{email, position:2, joins:1}],
  });
});

async function localSession(user:Account) {
  const ctx=createExecutionContext();
  const auth=createAuth(fixtureEnv,ctx,{authBaseURL:origin,allowedOrigins:new Set([origin]),emailFrom:env.EMAIL_FROM},"test","StartupBot");
  const session=await auth.api.getSession({headers:new Headers({cookie:user.cookie}),query:{disableCookieCache:true,disableRefresh:true}});
  await waitOnExecutionContext(ctx);
  return session;
}

async function adminReport(user:Account,configured=user.id,code?:string) {
  return staffReport({...fixtureEnv,STARTUPBOT_REFERRAL_ADMIN_ID:configured},
    {action:code ? "report":"directory",code,account:user.id},await localSession(user));
}

it("keeps the public issuer personal even with a valid owner session and a configured owner",async()=>{
  const user=await login("owner@startupbot.ai","Owner","required");
  const ctx=createExecutionContext();
  const scoped={...fixtureEnv,STARTUPBOT_REFERRAL_ADMIN_ID:user.id};
  const headers={origin,cookie:user.cookie,"content-type":"application/json","x-startupbot-web":"1","x-startupbot-staff":"1"};
  const post=(action:string,extra={})=>worker.fetch(new Request(origin+"/v1/referrals",{
    headers,method:"POST",body:JSON.stringify({account:user.id,action,...extra})}),scoped,ctx);
  for (const action of ["directory","team","grant","remove","key","issueKey","revokeKey","ownerLeaders"])
    expect((await post(action)).status).toBe(403);
  expect((await post("report",{code:"K7N3Q8TX52"})).status).toBe(403);
  expect((await post("report",{search:"mail"})).status).toBe(403);
  const report=await (await post("report")).json<{labels:object}>();
  expect(report).toMatchObject({role:"member",admin:false});
  expect(report.labels).not.toHaveProperty("staff");
  for (const path of ["/admin/referrals","/v1/referrals/summary"])
    expect((await worker.fetch(new Request(origin+path,{headers}),scoped,ctx)).status).toBe(404);
  await waitOnExecutionContext(ctx);
});

it("limits referral administration to the pinned company identity with mandatory MFA",async()=>{
  const member = await login("member@startupbot.ai","Member","required");
  const second = await login("another@startupbot.ai","Another","required");
  const voluntary = await login("optional@startupbot.ai","Optional","enabled");
  expect((await adminReport(second,member.id)).status).toBe(403);
  expect((await adminReport(voluntary)).status).toBe(403);
  for (const domain of ["example.test","starupbot.ai","sub.startupbot.ai","startupbot.ai.example.test"]) {
    const external = await login("staff@"+domain,"External","required");
    expect((await adminReport(external)).status).toBe(403);
    expect((await adminReport(external,external.id,"K7N3Q8TX52")).status).toBe(403);
  }
});

const allPermissions=Object.keys(rules);
type Account = Awaited<ReturnType<typeof login>>;
function management(owner:Account, enableBilling=false) {
  const scoped={...fixtureEnv,STARTUPBOT_REFERRAL_ADMIN_ID:owner.id,
    ...(enableBilling && {STARTUPBOT_FRIEND_REPORT_KEY:"r".repeat(40),STARTUPBOT_FRIEND_REPORT_ORIGIN:"https://test.startupbot.ai"})};
  return {
    post:async(account:Account,action:string,details:object={})=>{
      const body={account:account.id,action,
        ...(action==="grant" && {permissions:"role" in details && details.role==="mod" ? ["totals"] : allPermissions}),...details};
      if (["visit","report","leaders"].includes(action) && !("code" in details && action==="report"))
        return worker.fetch(new Request(origin+"/v1/referrals",{method:"POST",
          headers:{origin,cookie:account.cookie,"x-startupbot-web":"1","content-type":"application/json"},
          body:JSON.stringify(body)}),scoped,createExecutionContext());
      return staffReport(scoped,body,await localSession(account));
    },
    read:(key:string,search="",extra:Record<string,string>={})=>referralSummary(new Request(origin+"/v1/referrals/summary"+search,{
      headers:{authorization:"Bearer "+key,...extra},
    }),scoped),
  };
}

it("rejects lookalike domains, owner reassignment and invalid grant roles",async()=>{
  const owner=await login("founder@startupbot.ai","Owner","required");
  const {post}=management(owner);
  expect((await post(owner,"report")).status).toBe(200);
  for (const email of [alice,"staff@starupbot.ai","staff@x.startupbot.ai","staff@startupbot.ai.invalid"]) {
    expect((await post(owner,"grant",{email,role:"admin"})).status).toBe(400);
  }
  expect((await post(owner,"grant",{email:"founder@startupbot.ai",role:"mod"})).status).toBe(409);
  expect((await post(owner,"grant",{email:"staff@startupbot.ai",role:"owner"})).status).toBe(400);
});

async function referralTeam() {
  const owner=await login("founder@startupbot.ai","Owner","required");
  const admin=await login("staff@startupbot.ai","Staff","required");
  const mod=await login("support@startupbot.ai","Support","required");
  const {post}=management(owner);
  const first=await post(owner,"grant",{email:"staff@startupbot.ai",role:"admin"});
  const {staff}=await first.json<{staff:{grantId:string}[]}>();
  expect(staff).toMatchObject([{role:"admin",email:"staff@startupbot.ai"}]);
  expect((await post(owner,"grant",{email:"support@startupbot.ai",role:"mod"})).status).toBe(200);
  return {owner,admin,mod,post,staff};
}

it("allows the admin directory and rankings but limits moderators to totals",async()=>{
  const {admin,mod,post,staff}=await referralTeam();
  const adminDirectory=await post(admin,"directory");
  expect(adminDirectory.status).toBe(200);
  expect(await adminDirectory.json()).toHaveProperty("countries");
  expect((await post(admin,"directory",{search:"company"})).status).toBe(200);
  expect((await post(admin,"ownerLeaders")).status).toBe(200);
  expect((await post(mod,"directory",{search:"company"})).status).toBe(403);
  expect((await post(mod,"ownerLeaders")).status).toBe(403);
  expect(await (await post(mod,"directory")).json()).toMatchObject({role:"mod",rows:[]});
  expect((await post(mod,"report",{code:"K7N3Q8TX52"})).status).toBe(403);
  for (const action of ["team","grant","remove","issueKey","revokeKey"]) {
    expect((await post(mod,action,{scope:"aggregate",grantId:staff[0].grantId})).status).toBe(403);
  }
});

it("lets admins remove moderators but reserves admin removal for the owner",async()=>{
  const {owner,admin,mod,post,staff}=await referralTeam();
  expect((await post(admin,"remove",{grantId:staff[0].grantId})).status).toBe(403);
  const members=await (await post(admin,"team")).json<{staff:{role:string;grantId:string}[]}>();
  const modGrant=members.staff.find(r=>r.role==="mod")!;
  expect((await post(admin,"remove",{grantId:modGrant.grantId})).status).toBe(200);
  expect((await post(mod,"directory")).status).toBe(403);
  expect((await post(admin,"grant",{role:"admin",email:"support@startupbot.ai"})).status).toBe(200);
  const changed=await (await post(admin,"team")).json<{staff:{email:string;grantId:string}[]}>();
  const newGrant=changed.staff.find(r=>r.email==="support@startupbot.ai")!;
  expect((await post(admin,"remove",{grantId:newGrant.grantId})).status).toBe(403);
  expect((await post(owner,"remove",{grantId:newGrant.grantId})).status).toBe(200);
});

it("revokes delegated reporting keys and directory access when the owner removes an admin",async()=>{
  const {owner,admin,post,staff}=await referralTeam();
  const scope="aggregate";
  const key=await (await post(admin,"issueKey",{scope})).json<{keyId:string}>();
  expect(key.keyId).toBeTruthy();
  expect(await (await post(owner,"key",{scope})).json()).toMatchObject({keyId:key.keyId});
  expect((await post(admin,"revokeKey",{scope,keyId:key.keyId})).status).toBe(200);
  const delegated=await (await post(admin,"issueKey",{scope,permanent:true})).json<{key:string}>();
  expect((await management(owner).read(delegated.key)).status).toBe(200);
  expect((await post(owner,"remove",{grantId:staff[0].grantId})).status).toBe(200);
  expect((await management(owner).read(delegated.key)).status).toBe(401);
  expect((await post(admin,"directory")).status).toBe(403);
});

it("requires a new session when a grant makes two-factor authentication mandatory",async()=>{
  const owner=await login("founder@startupbot.ai","Owner","required");
  const {post}=management(owner);
  const employee=await login("new@startupbot.ai","Employee","enabled");
  expect((await post(owner,"grant",{email:"new@startupbot.ai",role:"admin"})).status).toBe(200);
  expect((await post(employee,"directory")).status).toBe(401);
});

it("only authorized staff can issue a revocable, expiring or permanent aggregate API key",async()=>{
  const owner=await login("founder@startupbot.ai","Owner","required");
  const client=await login(alice);
  const {post,read}=management(owner);
  const {code}=await referralProfile(fixtureEnv,client.id);
  await post(client,"visit",{code});
  const aggregate={scope:"aggregate"};
  for (const actor of [client,owner]) {
    expect((await post(actor,"issueKey",{scope:"personal"})).status).toBe(403);
  }
  for (const action of ["issueKey","key","revokeKey"]) {
    expect((await post(client,action,aggregate)).status).toBe(403);
  }
  const report=await (await post(client,"report")).json<{labels:object}>();
  expect(report.labels).not.toHaveProperty("staff");
  const issue=async (permanent=false)=>(await post(owner,"issueKey",{...aggregate,permanent})).json<{key:string;keyId:string;expires:number|null}>();
  const bot=await issue();
  expect(bot.expires).toBeGreaterThan(Date.now());
  expect((await post(owner,"issueKey",aggregate)).status).toBe(409);
  expect(await (await post(owner,"key",aggregate)).json()).toEqual({active:true,keyId:bot.keyId,expires:bot.expires});
  expect(await env.DB.prepare("SELECT 1 FROM sb_referral_keys WHERE fingerprint=?").bind(bot.key).first()).toBeNull();
  const response=await read(bot.key);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({scope:"aggregate",asOf:expect.any(String),totals:{visits:1,joins:0,mail:0}});
  expect((await read(bot.key,"?code="+code)).status).toBe(401);
  expect((await read(bot.key,"",{cookie:owner.cookie})).status).toBe(401);
  expect((await read(bot.key,"",{origin})).status).toBe(401);
  expect((await management(client).read(bot.key)).status).toBe(401);
  await env.DB.prepare("UPDATE sb_referral_keys SET created=1,expires=2 WHERE principal=?").bind(owner.id).run();
  expect((await read(bot.key)).status).toBe(401);
  const permanent=await issue(true);
  expect(permanent.key).not.toBe(bot.key);
  expect(permanent.expires).toBeNull();
  expect((await read(bot.key)).status).toBe(401);
  expect((await read(permanent.key)).status).toBe(200);
  expect((await post(owner,"revokeKey",aggregate)).status).toBe(400);
  expect((await post(owner,"revokeKey",{...aggregate,keyId:bot.keyId})).status).toBe(409);
  expect((await read(permanent.key)).status).toBe(200);
  expect((await post(owner,"revokeKey",{...aggregate,keyId:permanent.keyId})).status).toBe(200);
  expect((await read(permanent.key)).status).toBe(401);
  const reset=await issue(true);
  await login("agent@startupbot.ai","Assistant","required");
  const grant=await (await post(owner,"grant",{email:"agent@startupbot.ai",role:"admin"})).json<{staff:{grantId:string}[]}>();
  expect((await post(owner,"remove",{grantId:grant.staff[0].grantId})).status).toBe(200);
  expect((await read(reset.key)).status).toBe(200);
  await env.DB.prepare("DELETE FROM sb_require_mfa WHERE userId=?").bind(owner.id).run();
  expect((await read(reset.key)).status).toBe(401);
  expect((await post(owner,"directory")).status).toBe(403);
});

it("keeps identified commission rankings separate from the member leaderboard",async()=>{
  const owner=await login("founder@startupbot.ai","Owner","required");
  const member=await login(alice);
  const {code}=await referralProfile(fixtureEnv,member.id);
  const {post}=management(owner,true);
  const remote=vi.spyOn(globalThis,"fetch").mockImplementation(async()=>Response.json({
    leaders:[
      {source:"A12B34C567",mine:false,cents:3000,rank:1,alias:"ABCD5678"},
      {source:code,mine:false,cents:2000,rank:2,alias:"ABCD1234"},
    ],
  }));
  try {
    expect((await post(member,"ownerLeaders")).status).toBe(403);
    expect(remote).not.toHaveBeenCalled();
    const full=await (await post(owner,"ownerLeaders")).json();
    expect(full).toMatchObject({leaders:[{rank:1,email:alice,source:code}]});
    const publicView=await (await post(member,"leaders",{ownerView:true})).json();
    expect(publicView).toMatchObject({leaders:[{rank:1,alias:"1234"}]});
    for (const secret of [code,alice,"ABCD","source","email"]) expect(JSON.stringify(publicView)).not.toContain(secret);
  } finally { remote.mockRestore(); }
});

it("enforces the selected permissions, including indirect search and delegation",async()=>{
  const owner=await login("founder@startupbot.ai","Owner","required");
  const admin=await login("reader@startupbot.ai","Reader","required");
  const delegate=await login("colleague@startupbot.ai","Colleague","required");
  const aliceUser=await login(alice);
  const {code}=await referralProfile(fixtureEnv,aliceUser.id);
  const {post}=management(owner);
  await post(aliceUser,"visit",{code});
  const grant={role:"admin",email:"reader@startupbot.ai"};
  for (const permissions of [[],["invalid"],["emails"],["countries"],["apiGrant"],["totals","totals"],null]) {
    expect((await post(owner,"grant",{...grant,permissions})).status).toBe(400);
  }
  expect((await post(owner,"grant",{...grant,role:"mod",permissions:allPermissions})).status).toBe(400);
  const permissions=["directory","teamGrant"];
  expect((await post(owner,"grant",{...grant,permissions})).status).toBe(200);
  const masked=await (await post(admin,"directory",{search:code})).json();
  expect(masked).toMatchObject({totals:null,rows:[{email:"•••ce@example.test",code}]});
  expect(masked).not.toHaveProperty("countries");
  expect(JSON.stringify(masked)).not.toContain(alice);
  expect(await (await post(admin,"directory",{search:alice})).json()).toMatchObject({rows:[]});
  expect((await post(admin,"report",{code})).status).toBe(403);
  expect((await post(admin,"ownerLeaders")).status).toBe(403);
  expect((await post(admin,"issueKey",{scope:"aggregate"})).status).toBe(403);
  const next={role:"admin",email:"colleague@startupbot.ai"};
  expect((await post(admin,"grant",{...next,permissions:["totals","apiGrant"]})).status).toBe(403);
  expect((await post(admin,"grant",{...next,permissions:["directory"]})).status).toBe(200);
  expect((await post(delegate,"team")).status).toBe(403);
  expect((await post(delegate,"remove",{grantId:"x"})).status).toBe(403);
  expect((await post(delegate,"directory")).status).toBe(200);
});

it("rejects writes from a removed grant after the same admin is added with less access",async()=>{
  const owner=await login("founder@startupbot.ai","Owner","required");
  await login("reader@startupbot.ai","Reader","required");
  const invitee=await login("delegate@startupbot.ai","Delegate","enabled");
  const {post}=management(owner);
  const reader={email:"reader@startupbot.ai",role:"admin"};
  const initial=await (await post(owner,"grant",reader)).json<{staff:{grantId:string}[]}>();
  const grantId=initial.staff[0].grantId;
  const previous={role:"admin" as const,permissions:Object.keys(rules) as (keyof typeof rules)[],grantId};
  expect((await post(owner,"remove",{grantId})).status).toBe(200);
  expect((await post(owner,"grant",{...reader,permissions:["totals"]})).status).toBe(200);
  const key=await manageKey(fixtureEnv,owner.id,previous,{action:"issueKey",permanent:true});
  expect(key.ok).toBe(false);
  const grant=await manageStaff(env.DB,owner.id,{
    action:"grant",email:"delegate@startupbot.ai",role:"admin",permissions:allPermissions,
  },previous);
  expect(grant.ok).toBe(false);
  expect(await env.DB.prepare("SELECT 1 FROM sb_require_mfa WHERE userId=?").bind(invitee.id).first()).toBeNull();
  expect(await (await post(owner,"key",{scope:"aggregate"})).json()).toEqual({active:false});
});
