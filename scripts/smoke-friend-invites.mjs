import { referralReport, checkReportKey } from "../apps/ai-pilot/commercial/referral-report.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import { Ledger } from "../apps/ai-pilot/ledger.mjs";
import { periods } from "../apps/ai-pilot/commercial/periods.mjs";
import { sharedAccount } from "../electron/shared-account.mjs";
import { startFakeSmtp, testCertificate } from "../server/testing/fake-smtp.ts";

const requirePlane = createRequire(new URL("../cloudflare/control-plane/package.json", import.meta.url));
const { unstable_splitSqlQuery: statements } = requirePlane("wrangler");
const { Miniflare, convertV4MiniflareOptions } = createRequire(requirePlane.resolve("wrangler"))("miniflare");
const origin = "https://accounts.example.test";
const serviceKey = randomBytes(32).toString("hex");
const from = "no-reply@startupbot.invalid";
const alice = "alice@example.test", bob = "bob@example.test";
const script = (await build({
  stdin: { contents: `
    import accounts from "./cloudflare/startupbot-accounts/index.ts";
    export default { async fetch(req, env) {
      const tasks = [];
      const res = await accounts.fetch(req, { ...env, EMAIL: { async send(mail) {
        const result = await env.MAILBOX.fetch("https://mail.test/", { method: "POST", body: JSON.stringify({
          ...mail, attachments: (mail.attachments ?? []).map(a => ({ filename:a.filename, contentType:a.type,
            cid:a.contentId, contentDisposition:a.disposition, content:btoa(String.fromCharCode(...a.content)), encoding:"base64" })),
        }) });
        if (!result.ok) throw Error("SMTP failed");
      } } }, { waitUntil(promise) { tasks.push(promise); } });
      await Promise.all(tasks);
      return res;
    } };`, resolveDir: process.cwd() },
  format: "esm", bundle: true, external: ["node:*", "cloudflare:*"], platform: "node",
  conditions: ["workerd", "worker", "browser"], write: false,
})).outputFiles[0].text;

const certificate = testCertificate(["mail.test"]);
assert.ok(certificate, "Local SMTP smoke requires openssl");
const password = randomBytes(16).toString("hex");
const mailbox = await startFakeSmtp({ certificate, security: "starttls", mechanisms: ["PLAIN"], users: { fixture: password } });
const smtp = nodemailer.createTransport({
  host: "127.0.0.1", port: mailbox.port, secure: false, requireTLS: true,
  tls: { servername: "mail.test", ca: certificate.cert }, auth: { user: "fixture", pass: password },
});

async function transport(request) {
  const mail = await request.json();
  assert.equal(mail.from.email, from);
  assert.ok([alice, bob].includes(mail.to));
  const sent = await smtp.sendMail({ ...mail, from: { name: mail.from.name, address: from } });
  assert.deepEqual(sent.accepted, [mail.to]);
  return new Response("ok");
}

async function receive(to) {
  const message = mailbox.received.shift();
  assert.deepEqual(message?.to, [to]);
  const parsed = await simpleParser(message.data, { skipImageLinks: true });
  assert.equal(parsed.to.value[0].address, to);
  return parsed;
}

async function signup(worker, email, name = "", ref) {
  const post = (route, body) => worker.dispatchFetch(origin + "/api/auth/" + route, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const code = await post("email-otp/send-verification-otp", { email, type: "sign-in", ref });
  assert.equal(code.status, 200);
  const otp = (await receive(email)).text.match(/\b\d{8}\b/)?.[0];
  assert.ok(otp);
  const res = await post("sign-in/email-otp", { email, otp, name, ref, password: randomBytes(24).toString("base64") });
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const account = sharedAccount(origin, () => ({
    cookies: { get: async () => [{}] },
    fetch: (url, init) => worker.dispatchFetch(url, { method: init.method, headers: { ...init.headers, cookie }, body: init.body }),
  }));
  assert.equal((await account.profile()).email, email);
  const me = await worker.dispatchFetch(origin + "/v1/me", {
    headers: { authorization: "Bearer " + res.headers.get("set-auth-token"), "x-startupbot-referral": serviceKey },
  });
  assert.equal(me.status, 200);
  return { account, cookie, ...await me.json() };
}

async function exchange(account, sender, to, lang, code) {
  assert.equal(await account.inviteFriend(sender, to, lang), 202);
  const message = await receive(to);
  assert.equal(message.replyTo.value[0].address, sender);
  assert.equal(message.from.value[0].address, from);
  assert.equal(message.subject, lang === "vi" ? `Bạn ${sender} mời bạn tham gia StartupBot` : sender + " invited you to join StartupBot");
  assert.ok(message.html.includes('<meta charset="utf-8">'));
  assert.ok(message.html.includes(message.subject));
  assert.deepEqual(message.attachments.map(a => a.cid).sort(), ["startupbot-invite", "startupbot-logo"]);
  for (const attachment of message.attachments) {
    assert.equal(attachment.contentDisposition, "inline");
    assert.equal(attachment.content.subarray(0,4).toString("hex"), "89504e47");
    assert.ok(message.html.includes("cid:" + attachment.cid));
  }
  assert.equal(await account.friendCode(sender), null);
  assert.match(code, /^[A-HJ-NP-Z][A-HJ-NP-Z2-9]{8}[2-9]$/);
  for (const part of [message.text, message.html]) {
    assert.ok(part.replaceAll("&amp;", "&").includes(origin + "/account#ref=" + code + "&lang=" + lang));
    assert.ok(!part.includes("https://app.startupbot.ai/"));
    assert.ok(!part.includes("https://apps.apple.com/"));
    assert.ok(part.includes(lang === "vi" ? "Tham gia StartupBot" : "Join StartupBot"));
    assert.ok(part.includes(sender));
    assert.ok(!part.includes("Payroll"));
    assert.ok(!part.includes("/download/"));
  }
  await smtp.sendMail({ from: to, to: message.replyTo.value[0].address, subject: "Re: " + message.subject,
    inReplyTo: message.messageId, text: "Received " + lang });
  const reply = await receive(sender);
  assert.equal(reply.inReplyTo, message.messageId);
  assert.equal(reply.from.value[0].address, to);
  assert.equal(reply.text.trim(), "Received " + lang);
  assert.equal(await account.inviteFriend(sender, to, lang), 429);
  assert.equal(mailbox.received.length, 0);
  console.log(lang, "invitation and reply received, duplicate blocked");
  return code;
}

const reportingKey = randomBytes(32).toString("hex");
const billingOrigin = "https://billing-fixture.startupbot.ai";
let billingLedger, privateAlias;
let redirectReport = false;
let reportCalls = 0;
async function reportService(request) {
  reportCalls++;
  assert.equal(request.url, billingOrigin + "/internal/friend-report");
  assert.equal(request.method, "POST");
  checkReportKey(Object.fromEntries(request.headers),reportingKey);
  if (redirectReport) return Response.redirect("https://different.invalid/",302);
  const response = referralReport(billingLedger, await request.json(), Date.now(), reportingKey);
  if (response.leaders?.length) privateAlias = response.leaders[0].alias;
  return Response.json(response);
}

let worker;
try {
  worker = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", cf: false, modules: true, script, compatibilityDate: "2026-08-18", compatibilityFlags: ["nodejs_compat"],
    outboundService: reportService,
    bindings: { STARTUPBOT_FRIEND_REPORT_KEY: reportingKey, STARTUPBOT_FRIEND_REPORT_ORIGIN: billingOrigin,
      STARTUPBOT_REFERRAL_SERVICE_KEY: serviceKey, BETTER_AUTH_URL: origin, EMAIL_FROM: from, BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), STARTUPBOT_REQUIRE_PASSWORD: "on" },
    d1Databases: ["DB"], serviceBindings: { MAILBOX: transport },
  }));
  const db = await worker.getD1Database("DB");
  for (const folder of ["control-plane", "startupbot-accounts"]) {
    const path = `cloudflare/${folder}/migrations/`;
    for (const file of readdirSync(path).sort()) {
      if (!file.endsWith(".sql") || (folder === "control-plane" && !/^(0001|0003|0011|0022)/.test(file))) continue;
      await db.batch(statements(readFileSync(path + file, "utf8")).map(sql => db.prepare(sql)));
    }
  }
  const first = await signup(worker, alice, "Payroll");
  const ref = await exchange(first.account, alice, bob, "vi", first.referral.code);
  const second = await signup(worker, bob, "", ref);
  const accepted = await receive(alice);
  assert.equal(accepted.subject, "•••@example.test đã nhận lời mời tham gia StartupBot của bạn");
  for (const part of [accepted.html, accepted.text]) {
    assert.ok(!part.includes(bob));
    assert.ok(part.includes("https://app.startupbot.ai/referrals?lang=vi"));
    assert.ok(!part.includes("/account#referrals"));
  }
  const s = periods(new Ledger(":memory:"), "sandbox");
  billingLedger = s;
  const readReport = async (action="report", extra={}) => {
    const report = await worker.dispatchFetch(origin + "/v1/referrals", {
      method:"POST", headers:{ origin, cookie:first.cookie, "content-type":"application/json", "x-startupbot-web":"1" },
      body:JSON.stringify({action, account:first.user.id, lang:"vi", ...extra}),
    });
    assert.equal(report.status, 200);
    return report.json();
  };
  const dashboard = await readReport();
  assert.equal(dashboard.rows[0].plan, "free");
  assert.equal(dashboard.rows[0].commission, "noCommission");
  redirectReport = true;
  assert.equal((await readReport()).rows[0].plan, null);
  assert.equal(reportCalls, 2, "must never forward the report key on redirects");
  redirectReport = false;
  assert.equal(dashboard.totals.joins, 1);
  assert.equal(dashboard.rows[0].masked,"•••@example.test");
  assert.ok(!JSON.stringify(dashboard).includes(bob));
  console.log("Inviter received one masked signup notice, matching private dashboard");
  const reverse = await exchange(second.account, bob, alice, "en", second.referral.code);
  assert.notEqual(ref, reverse);
  const joins = await db.prepare("SELECT j.code,c.code AS buyer,matchedMail FROM sb_friend_joins j JOIN sb_friend_codes c ON c.owner=j.buyer").all();
  assert.deepEqual(joins.results, [{ code:ref, buyer:reverse, matchedMail:1 }]);
  console.log("Verified recipient attributed once to the sender, distinct codes");
  {
    const buyer = second.user.id;
    for (const { user, referral } of [first, second]) {
      s.ledger.issue(user.id);
      s.referrals.friends.sync(user.id, referral, true);
    }
    s.run("UPDATE ai_controls SET paused=0");
    const filter = { code:ref, members:[reverse] };
    const headers = {"content-type":"application/json","x-startupbot-friend-report":serviceKey};
    checkReportKey(headers, serviceKey);
    assert.throws(() => checkReportKey({...headers, origin}, serviceKey));
    assert.throws(() => checkReportKey(headers, "wrong"));
    assert.deepEqual(referralReport(s,filter), { paid:0,rows:[{ plan:"free", commission:"noCommission",amountCents:0 }],rewards:{earnedCents:0,balanceCents:0,minimumCents:20000} });
    s.order(buyer, "plus");
    s.run("UPDATE ai_customers SET customer=? WHERE owner=?", "customer", buyer);
    s.run("UPDATE orders SET session=? WHERE owner=?", "fixture", buyer);
    const start = Date.now();
    s.grant(s.contract(buyer), { payment: "fixture", subscription: "subscription", plan: "plus",
      start, end: start + 30 * 86400000, tax: 190, invoice: null, fee: null });
    const [row] = s.referrals.queue({ state: "approved" }).rows;
    assert.equal(row.affiliate, first.user.id);
    assert.equal(referralReport(s,filter).paid, 0);
    s.run("UPDATE ai_contracts SET state='active' WHERE owner=?", buyer);
    assert.deepEqual(referralReport(s,filter), { paid:1,rows:[{ plan:"plus", commission:"approved",amountCents:190 }],rewards:{earnedCents:190,balanceCents:190,minimumCents:20000} });
    assert.deepEqual(referralReport(s,{code:reverse,members:[reverse]}), {paid:0,rows:[{plan:"free",commission:"noCommission",amountCents:0}],rewards:{earnedCents:0,balanceCents:0,minimumCents:20000}});
    const active = await readReport();
    assert.equal(active.totals.paid,1);
    assert.equal(active.rows[0].plan,"plus");
    assert.equal(active.rows[0].commission,"approved");
    assert.equal(active.rows[0].amountCents,190);
    assert.equal(active.rewards.balanceCents,190);
    assert.equal(active.amounts[190],new Intl.NumberFormat(active.tag,{style:"currency",currency:"USD"}).format(1.90));
    assert.equal(row.amount, 190);
    assert.equal(row.eligible, 1900);
    assert.equal(s.get("SELECT count(*) n FROM ai_payouts").n, 0);
    const renew = () => s.grant(s.contract(buyer), { payment:"renew-01", subscription:"subscription", plan:"plus",
      start:start+30*86400000, end:start+60*86400000, tax:190, invoice:null, fee:null });
    assert.equal(renew(),renew());
    const renewed = await readReport();
    assert.equal(renewed.rewards.earnedCents,380);
    assert.equal(renewed.rows[0].amountCents,380);
    assert.equal(renewed.totals.paid,1);
    const {leaders} = await readReport("leaders");
    assert.match(privateAlias,/^[A-F0-9]{8}$/);
    assert.equal(leaders[0].alias,privateAlias.slice(-4));
    assert.ok(!JSON.stringify(leaders).includes(privateAlias));
    assert.deepEqual(leaders,[{rank:1,alias:leaders[0].alias,
      mine:true,amount:renewed.amounts[380]}]);
    for (const secret of [ref, reverse, alice, bob, first.user.id, second.user.id]) assert.ok(!JSON.stringify(leaders).includes(secret));
    const shareCopy = "Hoa hồng mới của tôi là {amount}";
    await db.prepare("INSERT INTO sb_referral_copy(locale,field,revision,value,editor,changed) VALUES('vi','shareCopy',1,?,'fixture',?)")
      .bind(shareCopy,Date.now()).run();
    const card = await readReport("card",{results:true,amount:"12345",link:"https://wrong.invalid/"});
    assert.equal(card.shareCopy,shareCopy);
    await db.prepare("UPDATE sb_referral_copy SET value=NULL,revision=2 WHERE locale='vi' AND field='shareCopy'").run();
    assert.equal((await readReport("card",{results:true})).shareCopy,renewed.labels.shareCopy);
    assert.equal(card.link,renewed.link);
    assert.equal(card.amount,renewed.amounts[380]);
    assert.match(card.qr,/^iVBOR/);
    s.freeze("renew-01","refund");
    assert.equal((await readReport()).rewards.earnedCents,190);
    console.log("Verified recurring charge, replay, anonymous leaderboard and server-bound sharing QR");
    s.freeze("fixture", "refund");
    assert.deepEqual(referralReport(s,filter), {paid:0,rows:[{plan:"free",commission:"held",amountCents:0}],rewards:{earnedCents:0,balanceCents:0,minimumCents:20000}});
    const frozen = await readReport();
    assert.equal(frozen.totals.paid,0);
    assert.equal(frozen.rows[0].commission,"held");
    assert.equal(s.referrals.queue({ state: "withheld" }).rows.length, 2);
    console.log("Synthetic AI purchase attributed, 10% credited immediately, refund withheld, no payout");
  }
  assert.equal(mailbox.signIns.length, 7);
  assert.ok(mailbox.signIns.every(login => login.ok));
} finally {
  billingLedger?.db.close();
  smtp.close();
  mailbox.close();
  await worker?.dispose();
}
