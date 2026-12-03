import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Ledger, digest } from "../../apps/ai-pilot/ledger.mjs";
import { appleSandboxIntents } from "../../apps/ai-pilot/apple-sandbox-intents.mjs";
import { accountSignIn, invite, revokeWalletSessions } from "../../apps/ai-pilot/accounts.mjs";
import { accountFixture } from "./apple-intent-account-fixture.mjs";

async function signIn(owner) {
  const email = owner + "@example.test";
  invite(ledger, owner, email);
  return (await accountSignIn(ledger, terms.accountOrigin, accountFixture, { email, otp: "12345678" }, true))
    .token;
}
const terms = {
  accountOrigin: "https://account.fixture.test",
  enabled: true,
  appAppleId: 123,
  productId: "test.pack",
  catalogVersion: "v1",
  creditMicros: 500,
};
const request = (settings = terms) => ({
  requestId: randomUUID(),
  productId: settings.productId,
  catalogVersion: settings.catalogVersion,
});
let dir, file, ledger, bearer, issue;
beforeEach(async () => {
  vi.stubGlobal("fetch", accountFixture);
  dir = mkdtempSync(join(tmpdir(), "apple-intents-"));
  file = join(dir, "ledger.sqlite");
  ledger = new Ledger(file);
  bearer = await signIn("alice");
  issue = appleSandboxIntents(ledger, terms);
});
afterEach(() => {
  vi.unstubAllGlobals();
  ledger.db.close();
  rmSync(dir, { recursive: true, force: true });
});

it("binds a server UUID and immutable terms without changing wallet or inference balances", async () => {
  const input = request();
  const order = ledger.order(
    "alice",
    "topup",
    { version: "legacy", currency: "usd", offers: { topup: { amountMinor: 300, creditMicros: 100 } } },
    input.requestId,
  );
  const before = ledger.summary("alice");
  const result = await issue(bearer, input);
  expect(result).toEqual({
    environment: "Sandbox",
    bundleId: "ai.startupbot.ios",
    productId: terms.productId,
    catalogVersion: "v1",
    creditMicros: 500,
    appAccountToken: expect.stringMatching(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    ),
  });
  const row = ledger.db.prepare("SELECT * FROM apple_sandbox_intents").get();
  expect(row).toMatchObject({
    owner: "alice",
    appAppleId: 123,
    bundleId: result.bundleId,
    productId: terms.productId,
    catalogVersion: "v1",
    creditMicros: 500,
    retryHash: digest(input.requestId),
    appAccountToken: result.appAccountToken,
  });
  expect(JSON.stringify(row)).not.toContain(bearer);
  expect(await issue(bearer, { ...input, requestId: input.requestId.toUpperCase() })).toEqual(result);
  expect((await issue(bearer, request())).appAccountToken).not.toBe(result.appAccountToken);
  expect(ledger.summary("alice")).toEqual(before);
  expect(ledger.db.prepare("SELECT * FROM orders WHERE id=?").get(input.requestId)).toEqual(order);
  expect(() => ledger.reserve("alice", "request", "fingerprint", 1)).toThrow("personal_credit_exhausted");
});

it("rejects conflicting owners and changed terms, including same-version repricing", async () => {
  const input = request();
  const result = await issue(bearer, input);
  await expect(issue(await signIn("bob"), input)).rejects.toThrow(/^apple_intent_conflict$/);
  for (const changed of [
    { appAppleId: 456 },
    { productId: "other" },
    { catalogVersion: "v2" },
    { creditMicros: 501 },
  ]) {
    const settings = { ...terms, ...changed };
    await expect(
      appleSandboxIntents(ledger, settings)(bearer, { ...request(settings), requestId: input.requestId }),
    ).rejects.toThrow(/^apple_intent_conflict$/);
  }
  revokeWalletSessions(ledger, "alice", null);
  const rotated = await signIn("alice");
  await expect(issue(bearer, input)).rejects.toThrow("invalid_pilot_token");
  expect(await issue(rotated, input)).toEqual(result);
});

it("requires explicit server configuration, authenticated wallet access and a matching offer", async () => {
  for (const invalid of [
    { enabled: false },
    { accountOrigin: undefined },
    { appAppleId: 0 },
    { productId: " " },
    { catalogVersion: "" },
    { creditMicros: 1.5 },
    { creditMicros: 1_000_000_001 },
    { environment: "Production" },
    { bundleId: "other" },
  ])
    expect(() => appleSandboxIntents(ledger, { ...terms, ...invalid })).toThrow("apple_sandbox_not_configured");
  for (const invalid of [
    { owner: "alice" },
    { appAccountToken: randomUUID() },
    { creditMicros: 1 },
    { requestId: "bad" },
    { catalogVersion: "old" },
    { productId: "other" },
  ])
    await expect(issue(bearer, { ...request(), ...invalid })).rejects.toThrow();
  await expect(issue(ledger.issueEngineToken("alice"), request())).rejects.toThrow("invalid_pilot_token");
  const session = "sbpilot_session_" + randomUUID();
  ledger.db
    .prepare("INSERT INTO wallet_sessions VALUES (?,?,?)")
    .run(digest(session), "alice", Date.now() + 60000);
  await expect(issue(session, request())).rejects.toThrow("invalid_pilot_token");
  await expect(issue(ledger.issue("alice"), request())).rejects.toThrow("invalid_pilot_token");
  expect(
    ledger.db.prepare("SELECT name FROM sqlite_master WHERE name='apple_sandbox_intents'").get(),
  ).toBeUndefined();
});

it("requires a fresh verified email on retries and rejects legacy keys even for the same owner", async () => {
  const input = request();
  await issue(bearer, input);
  await expect(issue(ledger.issue("alice"), input)).rejects.toThrow("invalid_pilot_token");
  vi.stubGlobal("fetch", () =>
    Response.json({ user: { id: "alice", email: "alice@example.test", emailVerified: false } }),
  );
  await expect(issue(bearer, input)).rejects.toThrow("invalid_pilot_token");
});

it.each(["during verification", "before writer lock"])("rejects a session revoked %s", async (phase) => {
  const other = new Ledger(file);
  try {
    const revoke = () => revokeWalletSessions(other, "alice", null);
    if (phase === "during verification") {
      vi.stubGlobal("fetch", async (...args) => {
        const response = accountFixture(...args);
        revoke();
        return response;
      });
    } else {
      const tx = ledger.tx.bind(ledger);
      ledger.tx = (work) => {
        revoke();
        return tx(work);
      };
    }
    await expect(issue(bearer, request())).rejects.toThrow("invalid_pilot_token");
    expect(
      other.db.prepare("SELECT name FROM sqlite_master WHERE name='apple_sandbox_intents'").get(),
    ).toBeUndefined();
  } finally {
    other.db.close();
  }
});

const modules = `
  import { accountFixture } from ${JSON.stringify(new URL("./apple-intent-account-fixture.mjs", import.meta.url).href)};
  globalThis.fetch = accountFixture;
  import { Ledger } from ${JSON.stringify(new URL("../../apps/ai-pilot/ledger.mjs", import.meta.url).href)};
  import { appleSandboxIntents } from ${JSON.stringify(new URL("../../apps/ai-pilot/apple-sandbox-intents.mjs", import.meta.url).href)};
`;
it.each([false, true])("serializes two independent SQLite writers (different owners %s)", async (different) => {
  const input = request();
  const second = different ? await signIn("bob") : bearer;
  const workers = [bearer, second].map(
    (token) =>
      new Worker(
        new URL(
          "data:text/javascript," +
            encodeURIComponent(
              modules +
                `
    import { parentPort, workerData } from "node:worker_threads";
    const { file, terms, token, input } = workerData;
    const ledger = new Ledger(file);
    parentPort.once("message", async () => {
      try { parentPort.postMessage(await appleSandboxIntents(ledger,terms)(token,input)); }
      catch (error) { parentPort.postMessage(error.message); }
      finally { ledger.db.close(); }
    });
    parentPort.postMessage("ready");
  `,
            ),
        ),
        { workerData: { file, terms, token, input }, execArgv: [] },
      ),
  );
  try {
    await Promise.all(workers.map((worker) => once(worker, "message")));
    const results = Promise.all(workers.map((worker) => once(worker, "message").then(([value]) => value)));
    workers.forEach((worker) => worker.postMessage("go"));
    const values = await results;
    const rows = ledger.db.prepare("SELECT appAccountToken,owner FROM apple_sandbox_intents").all();
    expect(rows).toHaveLength(1);
    const winner = rows[0].owner === "alice" ? 0 : 1;
    expect(values[winner].appAccountToken).toBe(rows[0].appAccountToken);
    expect(values[1 - winner]).toEqual(different ? "apple_intent_conflict" : values[winner]);
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
});

it.each([false, true])("recovers a process exit with no response (committed %s)", async (committed) => {
  const input = request();
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      modules +
        `
    import { readFileSync } from "node:fs";
    const {file,terms,bearer,input,committed} = JSON.parse(readFileSync(0,"utf8"));
    const ledger = new Ledger(file);
    if (!committed) {
      const tx = ledger.tx.bind(ledger);
      ledger.tx = work => tx(() => { work(); process.exit(42); });
    }
    await appleSandboxIntents(ledger,terms)(bearer,input);
    process.exit(43);
  `,
    ],
    { input: JSON.stringify({ file, terms, bearer, input, committed }) },
  );
  expect(child.status, child.stderr.toString()).toBe(committed ? 43 : 42);
  ledger.db.close();
  ledger = new Ledger(file);
  const saved = ledger.db.prepare("SELECT name FROM sqlite_master WHERE name='apple_sandbox_intents'").get();
  expect(Boolean(saved)).toBe(committed);
  const previous = saved && ledger.db.prepare("SELECT appAccountToken FROM apple_sandbox_intents").get();
  const retry = await appleSandboxIntents(ledger, terms)(bearer, input);
  if (committed) expect(retry.appAccountToken).toBe(previous.appAccountToken);
  expect(ledger.db.prepare("SELECT count(*) AS n FROM apple_sandbox_intents").get().n).toBe(1);
});
