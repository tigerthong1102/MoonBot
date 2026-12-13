import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { createControlPlaneClient } from "../../../../electron/control-plane-client.mjs";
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

async function issuer(t) {
  const mailbox = new Map();
  const bundle = await build({
    stdin: {
      contents: `import worker from "./src/index.ts";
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
  const migrations = new URL("migrations/", root);
  for (const filename of readdirSync(migrations)
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(new URL(filename, migrations), "utf8");
    await db.batch(split(sql).map((statement) => db.prepare(statement)));
  }
  const client = createControlPlaneClient({
    baseURL: accounts,
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).origin, accounts);
      return mf.dispatchFetch(url, {
        method: init.method,
        headers: Object.fromEntries(init.headers),
        body: init.body,
      });
    },
  });
  return { client, mailbox };
}

test("local D1 issuer registers, signs back in and shares a paid period across two sessions", async (t) => {
  const { client, mailbox } = await issuer(t);
  const { s, b, event } = fixture();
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
  const { ai, calls } = inferenceFixture(s, undefined, owners);
  const server = accountServer(s, { origin: config.origin, admin: policy.admin, owners }, b, ai, client);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const post = async (path, data = {}, session = {}) => {
    const res = await fetch(origin + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: config.origin, cookie: session.cookie ?? "" },
      body: JSON.stringify({ ...data, view: session.view }),
    });
    const body = await res.json();
    assert.equal(res.status, 200, path + " " + (body.error ?? "unexpected status"));
    if (path === "/login") session.cookie = res.headers.get("set-cookie").split(";")[0];
    if (path === "/account") session.view = body.view;
    return body;
  };
  const signIn = async (address) => {
    const session = {};
    mailbox.delete(address);
    await post("/otp", { email: address });
    for (let i = 0; i < 100 && !mailbox.has(address); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(mailbox.get(address), "local mailbox received sign-in code");
    await post("/login", { email: address, otp: mailbox.get(address) }, session);
    await post("/account", {}, session);
    return session;
  };
  const first = await signIn(email);
  assert.equal(owners.map((id) => id).length, 1);
  const owner = owners.map((id) => id)[0];
  assert.equal((await post("/account", {}, first)).period, undefined);
  await post("/checkout", { plan: "plus" }, first);
  const [body, signature] = event();
  const delivery = await fetch(origin + "/webhooks/paddle", {
    method: "POST",
    headers: { "Paddle-Signature": signature },
    body,
  });
  assert.equal(delivery.status, 200);
  await b.drain();
  const period = (await post("/account", {}, first)).period;
  assert.equal(period.allowance, 10000000);
  await post("/draft", { text: "Draft", model: models[0], id: randomUUID() }, first);
  const second = await signIn(email);
  await post("/logout", {}, first);
  const current = (await post("/account", {}, second)).period;
  assert.equal(current.id, period.id);
  assert.equal(current.remaining, 9999996);
  assert.equal(consumption(s, ai, owners).usage(owner).remaining, current.remaining);
  const other = await signIn("second@example.org");
  assert.equal((await post("/account", {}, other)).period, undefined);
  assert.equal(calls.length, 1);
  assert.ok(new SandboxInvitations(s, policy).includes(owner));
  assert.equal(owners.map((id) => id).length, 2);
});
