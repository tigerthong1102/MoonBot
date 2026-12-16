import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { createControlPlaneClient } from "../../../../electron/control-plane-client.mjs";
import { Ledger } from "../../ledger.mjs";
import { pilotServer } from "../../server.mjs";
import { plans } from "../catalog.mjs";
import { companionServer } from "../live-companion.mjs";
import { accountServer } from "../account.mjs";
import { bindIssuer, consumption } from "../consumption.mjs";
import { SandboxInvitations } from "../enrollment.mjs";
import { inferenceFixture } from "../inference-fixture.mjs";
import { models } from "../inference.mjs";
import { config, fixture } from "../paddle-fixture.mjs";

const root = new URL("../../../../cloudflare/control-plane/", import.meta.url);
const local = createRequire(new URL("package.json", root));
const { Miniflare, convertV4MiniflareOptions } = createRequire(local.resolve("wrangler"))("miniflare");
const { unstable_splitSqlQuery: split } = local("wrangler");
const accounts = "https://identity.startupbot.test";

async function issuer(t, standalone) {
  const entry = standalone ? "../startupbot-accounts/index.ts" : "./src/index.ts";
  const mailbox = new Map();
  const bundle = await build({
    stdin: {
      contents: `import worker from "${entry}";
        export default { fetch(request, env, ctx) {
          const EMAIL = {send: message => env.OUTBOX.fetch("https://mail.invalid/", {
            method:"POST",body:JSON.stringify({to:message.to,text:message.text})
          })};
          return worker.fetch(request,{...env, EMAIL},ctx);
        }};`,
      resolveDir: fileURLToPath(root),
    },
    bundle: true,
    format: "esm",
    platform: "node",
    conditions: ["workerd", "worker"],
    external: ["cloudflare:*"],
    write: false,
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      modules: true,
      script: bundle.outputFiles[0].text,
      compatibilityDate: "2026-08-20",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: ["DB"],
      bindings: {
        ...(standalone ? { STARTUPBOT_REQUIRE_PASSWORD: "on" } : {}),
        BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
        BETTER_AUTH_URL: accounts,
        EMAIL_FROM: "qa@startupbot.invalid",
        CLOUDFLARE_ACCOUNT_ID: "aa".repeat(16),
        CLOUDFLARE_ZONE_ID: "bb".repeat(16),
        CLOUDFLARE_API_TOKEN: "local-worker-test-only-token",
        COMPANION_HOST_SUFFIX: "startupbot.test",
        ALLOWED_ORIGINS: config.origin,
      },
      outboundService: () => new Response(null, { status: 503 }),
      serviceBindings: {
        OUTBOX: async (req) => {
          const { to, text } = await req.json();
          mailbox.set(to, text.match(/\b\d{8}\b/)?.[0]);
          return new Response(null, { status: 204 });
        },
      },
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  async function migrate(directory, pattern) {
    const path = new URL(directory, root);
    for (const filename of readdirSync(path).filter(name => pattern.test(name)).sort()) {
      const sql = readFileSync(new URL(filename, path), "utf8");
      await db.batch(split(sql).map((statement) => db.prepare(statement)));
    }
  }
  await migrate("migrations/", standalone ? /^(0001|0003|0011|0022)_.*[.]sql$/ : /[.]sql$/);
  if (standalone) await migrate("../startupbot-accounts/migrations/", /[.]sql$/);
  const fetchImpl = async (url, init) => {
    assert.equal(new URL(url).origin, accounts);
    return mf.dispatchFetch(url, {
      method: init.method,
      headers: Object.fromEntries(init.headers),
      body: init.body,
    });
  };
  const client = createControlPlaneClient({ baseURL: accounts, fetchImpl });
  return { client, mailbox, fetchImpl };
}

async function purchasedAccount(t, plan = plans[0], standalone = false) {
  const { client, mailbox, fetchImpl } = await issuer(t, standalone);
  const { s, b, event, checkouts, t: transaction } = fixture(plan);
  t.after(() => s.db.close());
  bindIssuer(s, accounts);
  const email = "founder@example.org";
  const policy = {
    ...config,
    accounts,
    admin: "admin",
    invitedEmails: [email, "second@example.org", "third@example.org"],
  };
  const owners = new SandboxInvitations(s, policy);
  const { ai, calls } = inferenceFixture(s, undefined, false, owners);
  const server = accountServer(s, { origin: config.origin, admin: policy.admin, accounts, owners }, b, ai, client);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const post = async (path, data = {}, session = {}, status = 200) => {
    const res = await fetch(origin + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: config.origin, cookie: session.cookie ?? "" },
      body: JSON.stringify({ ...data, view: session.view }),
    });
    const body = await res.json();
    assert.equal(res.status, status, path + " " + (body.error ?? "unexpected status"));
    if (res.headers.has("set-cookie") && ["/login", "/device/start", "/device/poll"].includes(path))
      session.cookie = res.headers.get("set-cookie").split(";")[0];
    if (path === "/account") session.view = body.view;
    return body;
  };
  const getCode = async (address, request) => {
    mailbox.delete(address);
    await request();
    for (let i = 0; i < 100 && !mailbox.has(address); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(mailbox.get(address), "local mailbox received sign-in code");
    return mailbox.get(address);
  };
  const registrations = new Map();
  const issuerPost = async (path, data, cookie = "") => {
    const response = await fetchImpl(accounts + path, {
      method: "POST",
      headers: new Headers({ "content-type": "application/json", origin: accounts, cookie, "x-startupbot-web": "1" }),
      body: JSON.stringify(data),
    });
    assert.equal(response.status, 200, path);
    return response;
  };
  const approve = async (address, code) => {
    if (!registrations.has(address)) {
      const otp = await getCode(address, () =>
        issuerPost("/api/auth/email-otp/send-verification-otp", { email: address, type: "sign-in" }));
      const signed = await issuerPost("/api/auth/sign-in/email-otp", {
        email: address, otp, password: randomBytes(24).toString("hex"),
      });
      registrations.set(address, signed.headers.get("set-cookie").split(";")[0]);
    }
    await issuerPost("/v1/device/approve", { code }, registrations.get(address));
  };
  const signIn = async (address) => {
    const session = {};
    if (standalone) {
      const grant = await post("/device/start", { email: address }, session);
      assert.equal(grant.issuer, accounts);
      const poll = { email: address, code: grant.code };
      assert.deepEqual(await post("/device/poll", poll, session, 202), { pending: true });
      await approve(address, grant.code);
      await post("/device/poll", poll, session);
    } else {
      const otp = await getCode(address, () => post("/otp", { email: address }));
      await post("/login", { email: address, otp }, session);
    }
    await post("/account", {}, session);
    return session;
  };
  const first = await signIn(email);
  assert.equal(owners.map((id) => id).length, 1);
  const owner = owners.map((id) => id)[0];
  assert.equal((await post("/account", {}, first)).period, undefined);
  const checkout = await post("/checkout", { plan: plan.id }, first);
  assert.equal(checkout.url, transaction.checkout.url);
  assert.equal(checkouts.length, 1);
  assert.deepEqual(checkouts[0].items, [{ price_id: config[plan.id].price, quantity: 1 }]);
  assert.equal(checkouts[0].currency_code, plan.currency);
  const [body, signature] = event();
  const delivery = await fetch(origin + "/webhooks/paddle", {
    method: "POST",
    headers: { "Paddle-Signature": signature },
    body,
  });
  assert.equal(delivery.status, 200);
  await b.drain();
  const period = (await post("/account", {}, first)).period;
  assert.equal(period.allowance, plan.allowance);
  await post("/draft", { text: "Draft", model: models[0], id: randomUUID() }, first);
  return { first, signIn, email, s, owner, owners, ai, calls, period, policy, post, fetchImpl, getCode, approve };
}

test("local D1 issuer registers, signs back in and shares a paid period across two sessions", async (t) => {
  const { first, signIn, email, s, owner, owners, ai, calls, period, policy, post } = await purchasedAccount(t);
  const second = await signIn(email);
  await post("/logout", {}, first);
  const current = (await post("/account", {}, second)).period;
  assert.equal(current.id, period.id);
  assert.equal(current.remaining, plans[0].allowance - 4);
  const before = period.windows.find((w) => w.fixed);
  const after = current.windows.find((w) => w.fixed);
  assert.equal(after.nextAt, period.start + 7 * 86400000);
  assert.equal(after.remaining, before.remaining - 4);
  assert.equal(consumption(s, ai, owners).usage(owner).remaining, current.remaining);
  const other = await signIn("second@example.org");
  assert.equal((await post("/account", {}, other)).period, undefined);
  assert.equal(calls.length, 1);
  assert.ok(new SandboxInvitations(s, policy).includes(owner));
  assert.equal(owners.map((id) => id).length, 2);
});

test("legacy companions share one web purchase without a desktop", t => companions(t, plans[0], false));

for (const plan of plans) {
  test(plan.name + " registration, device approval and paid chat on two companions", t => companions(t, plan, true));
}

async function companions(t, plan, standalone) {
  const { first, email, s, owner, owners, ai, calls, period, post, fetchImpl, getCode, approve } =
    await purchasedAccount(t, plan, standalone);
  const current = (await post("/account", {}, first)).period;
  assert.equal(current.remaining, plan.allowance - 4);
  const mobileOrigin = "https://mobile.startupbot.test";
  const commercial = consumption(s, ai, owners);
  const pilot = standalone ? null : new Ledger(":memory:");
  const gateway = standalone
    ? await companionServer({ accountOrigin: accounts, mobileOrigin }, commercial, fetchImpl)
    : {
        server: pilotServer(pilot, {
          origin: "http://127.0.0.1",
          accountOrigin: accounts,
          mobileOrigin,
          mobileAccountChat: true,
          commercial,
          masterKey: randomBytes(32).toString("base64"),
          catalog: fileURLToPath(new URL("../../catalog.example.json", import.meta.url)),
        }, fetchImpl),
        dispose: () => pilot.db.close(),
      };
  const mobile = gateway.server;
  mobile.listen(0, "127.0.0.1");
  await once(mobile, "listening");
  t.after(() => {
    mobile.close();
    gateway.dispose();
  });
  const native = async (path, token, data, status = 200) => {
    const res = await fetch("http://127.0.0.1:" + mobile.address().port + path, {
      method: data ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(standalone ? { "x-startupbot-client": "companion" } : {}),
        ...(token ? { authorization: "Bearer " + token } : { origin: mobileOrigin }),
      },
      body: data && JSON.stringify(data),
    });
    const result = await res.json();
    assert.equal(res.status, status, path + " " + (result.error ?? "unexpected status"));
    return result;
  };
  const login = async (email) => {
    const account = { client: "companion", email };
    if (standalone) {
      const { issuer, code, secret } = await native("/mobile/device/start", null, account);
      assert.equal(issuer, accounts);
      const poll = { ...account, code, secret, desktopDrafts: "deny" };
      assert.deepEqual(await native("/mobile/device/poll", null, poll, 202), { pending: true });
      await approve(email, code);
      const { token } = await native("/mobile/device/poll", null, poll);
      assert.ok(token);
      return token;
    }
    const otp = await getCode(email, () => native("/mobile/code", null, account));
    const result = await native("/mobile/login", null, { ...account, otp, desktopDrafts: "deny" });
    assert.ok(result.token);
    return result.token;
  };
  const phone = await login(email);
  const usage = await native("/api/account-usage", phone);
  assert.equal(usage.account, owner);
  assert.equal(usage.commercial.period, period.id);
  assert.equal(usage.commercial.remaining, current.remaining);
  assert.equal(usage.available, 0);
  const job = {
    account: owner,
    task: randomUUID(),
    period: period.id,
    model: usage.commercial.models[0],
    kind: "chat",
    operation: "step",
    budget: 50000,
    step: 0,
    saveProgress: true,
    text: "We have seven boxes.",
  };
  const turn = await native("/api/commercial-work", phone, job);
  assert.equal(turn.steps, 1);
  assert.equal(turn.commercial.remaining, plan.allowance - 8);
  assert.equal((await post("/account", {}, first)).period.remaining, turn.commercial.remaining);
  const tablet = await login(email);
  assert.notEqual(tablet, phone);
  const snapshot = await native("/api/account-usage", tablet);
  assert.equal(snapshot.commercial.remaining, turn.commercial.remaining);
  const route = "/api/commercial-work";
  const scope = { account: snapshot.account, period: snapshot.commercial.period };
  const recent = await native(route, tablet, { ...scope, operation: "recent" });
  assert.equal(recent.jobs.length, 1);
  assert.equal(recent.jobs[0].steps, 1);
  const { task, kind, budget } = recent.jobs[0];
  const saved = { ...scope, task, kind, budget };
  const restored = await native(route, tablet, { ...saved, operation: "restore" });
  assert.equal(restored.log[0].question, job.text);
  assert.equal(restored.log[0].reply, turn.reply);
  assert.equal(calls.length, 2);
  const next = {
    ...saved,
    model: restored.log[0].model,
    step: restored.steps,
    continuation: restored.continuation,
    operation: "step",
    text: "How many boxes?",
  };
  const follow = await native("/api/commercial-work", tablet, next);
  assert.deepEqual(calls[2].body.messages.slice(-3), [
    { role: "user", content: job.text },
    { role: "assistant", content: turn.reply },
    { role: "user", content: next.text },
  ]);
  assert.equal(follow.steps, 2);
  assert.equal(follow.commercial.remaining, plan.allowance - 12);
  assert.equal(follow.commercial.pending, 0);
  await native(route, tablet, { ...saved, operation: "stop" });
  assert.equal((await native(route, phone, { ...saved, operation: "status" })).stopped, true);
  await native("/api/auth/logout", phone, {});
  await native("/api/account-usage", phone, undefined, 401);
  const after = await native("/api/account-usage", tablet);
  assert.equal(after.commercial.remaining, (await post("/account", {}, first)).period.remaining);
  assert.equal(after.commercial.remaining, follow.commercial.remaining);
  assert.equal((await native("/api/account-usage", await login("second@example.org"))).commercial, undefined);
  assert.equal(calls.length, 3);
  assert.equal(s.get("SELECT count(*) AS n FROM grants").n, 1);
  if (pilot) assert.equal(pilot.db.prepare("SELECT count(*) AS n FROM grants").get().n, 0);
}
