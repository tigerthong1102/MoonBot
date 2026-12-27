import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { notifyInviter } from "../../startupbot-accounts/referral-notices";
import { joinWrites, inviteBinding, referralProfile } from "../../startupbot-accounts/referrals";
import { beforeAll, beforeEach, expect, it } from "vitest";
import worker from "../../startupbot-accounts";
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
  await env.DB.batch([env.DB.prepare("DELETE FROM sb_auth_limit"), env.DB.prepare("DELETE FROM sb_friend_invite_stops")]);
});

async function login(email: string, name = "Hà Nguyễn") {
  const ctx = createExecutionContext();
  const auth = createAuth(fixtureEnv, ctx, { authBaseURL: origin, allowedOrigins: new Set([origin]), emailFrom: env.EMAIL_FROM }, "test", "StartupBot");
  const { internalAdapter } = await auth.$context;
  const user = await internalAdapter.createUser({ email, emailVerified: true, name, image: null }, { method: "email-otp" });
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
  const join = await joinWrites(fixtureEnv,new Request(origin),person.id,"testing+tag@example.test",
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
  await env.DB.batch(await joinWrites(fixtureEnv,new Request(origin),third.id,"third@example.test",
    code,await inviteBinding(fixtureEnv,code)));
  await notifyInviter(workerEnv,third.id);
  expect(outbox).toHaveLength(1);
  expect(await (await call({action:"report"})).json()).toMatchObject({notify:false,totals:{joins:2}});

  await env.DB.prepare("INSERT INTO sb_security(userId,password,revision,totp) VALUES(?,?,?,?)")
    .bind(owner.id,"test","fixture","test").run();
  const ctx = createExecutionContext();
  const directory = await worker.fetch(new Request(origin + "/v1/referrals",{
    method:"POST",headers:{...headers,origin,"content-type":"application/json"},
    body:JSON.stringify({action:"directory",account:owner.id}),
  }),{...workerEnv,STARTUPBOT_REFERRAL_ADMIN_ID:owner.id},ctx);
  await waitOnExecutionContext(ctx);
  const summary = await directory.json();
  expect(summary).toMatchObject({rows:[{code,visits:1,joins:2}],totals:{visits:1,joins:2}});
  expect(JSON.stringify(summary)).not.toContain(alice);
});
