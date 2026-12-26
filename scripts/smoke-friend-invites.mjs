import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import { sharedAccount } from "../electron/shared-account.mjs";
import { startFakeSmtp, testCertificate } from "../server/testing/fake-smtp.ts";

const requirePlane = createRequire(new URL("../cloudflare/control-plane/package.json", import.meta.url));
const { unstable_splitSqlQuery: statements } = requirePlane("wrangler");
const { Miniflare, convertV4MiniflareOptions } = createRequire(requirePlane.resolve("wrangler"))("miniflare");
const origin = "https://accounts.example.test";
const from = "no-reply@startupbot.invalid";
const alice = "alice@example.test", bob = "bob@example.test";
const script = (await build({
  stdin: { contents: `
    import accounts from "./cloudflare/startupbot-accounts/index.ts";
    export default { async fetch(req, env) {
      const tasks = [];
      const res = await accounts.fetch(req, { ...env, EMAIL: { async send(mail) {
        const result = await env.MAILBOX.fetch("https://mail.test/", { method: "POST", body: JSON.stringify(mail) });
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
  const parsed = await simpleParser(message.data);
  assert.equal(parsed.to.value[0].address, to);
  return parsed;
}

async function signup(worker, email, name = "") {
  const post = (route, body) => worker.dispatchFetch(origin + "/api/auth/" + route, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const code = await post("email-otp/send-verification-otp", { email, type: "sign-in" });
  assert.equal(code.status, 200);
  const otp = (await receive(email)).text.match(/\b\d{8}\b/)?.[0];
  assert.ok(otp);
  const res = await post("sign-in/email-otp", { email, otp, name, password: randomBytes(24).toString("base64") });
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const account = sharedAccount(origin, () => ({
    cookies: { get: async () => [{}] },
    fetch: (url, init) => worker.dispatchFetch(url, { method: init.method, headers: { ...init.headers, cookie }, body: init.body }),
  }));
  assert.equal((await account.profile()).email, email);
  return account;
}

async function exchange(account, sender, to, lang) {
  assert.equal(await account.inviteFriend(sender, to, lang), 202);
  const message = await receive(to);
  assert.equal(message.replyTo.value[0].address, sender);
  assert.equal(message.from.value[0].address, from);
  assert.equal(message.subject, lang === "vi" ? `Bạn ${sender} mời bạn tham gia StartupBot` : sender + " invited you to join StartupBot");
  for (const part of [message.text, message.html]) {
    assert.ok(part.includes(sender));
    assert.ok(!part.includes("Payroll"));
    assert.ok(part.includes(`https://startupbot.ai/${lang}/download/`));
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
}

let worker;
try {
  worker = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", cf: false, modules: true, script, compatibilityDate: "2026-08-18", compatibilityFlags: ["nodejs_compat"],
    bindings: { BETTER_AUTH_URL: origin, EMAIL_FROM: from, BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), STARTUPBOT_REQUIRE_PASSWORD: "on" },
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
  await exchange(first, alice, bob, "vi");
  await exchange(await signup(worker, bob), bob, alice, "en");
  assert.equal(mailbox.signIns.length, 6);
  assert.ok(mailbox.signIns.every(login => login.ok));
} finally {
  smtp.close();
  mailbox.close();
  await worker?.dispose();
}
