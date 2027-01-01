import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { openRouter } from "./inference.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";

test("managed transport sends one reserved request, no clone, cross-key use or second send", async (t) => {
  const { draft, s, options, calls } = inferenceFixture();
  t.after(() => s.db.close());
  let sent = 0;
  const send = openRouter(async (url, init) => {
    sent++;
    assert.ok(s.current("a").pending > 0);
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    const { body, id } = calls[0];
    assert.deepEqual(JSON.parse(init.body), body);
    return Response.json({
      id,
      model: body.model,
      choices: [{ message: { content: "Draft" } }],
      usage: { cost: 0.0000033 },
    });
  });
  options.dispatch = async (path, key, body) => {
    await assert.rejects(send(path, key, { ...body }), /unmetered_operation/);
    await assert.rejects(send(path, key + "-other", body), /unmetered_operation/);
    const limit = body.max_tokens;
    body.max_tokens = limit + 1;
    await assert.rejects(send(path, key, body), /unmetered_operation/);
    body.max_tokens = limit;
    const result = await send(path, key, body);
    await assert.rejects(send(path, key, body), /unmetered_operation/);
    return result;
  };
  assert.equal((await draft("a")).cost, 4);
  assert.equal(s.current("a").pending, 0);
  assert.equal(sent, 1);
});
test("new billable provider operations require explicit accounting support", async () => {
  let sent = 0;
  const send = openRouter(async () => {
    sent++;
    return Response.json({});
  });
  for (const endpoint of [
    "chat/completions",
    "responses",
    "embeddings",
    "images/generations",
    "audio/speech",
    "completions",
    "chat/completions?stream=true",
  ]) {
    await assert.rejects(send(endpoint, "fixture", { model: "fixture" }), /unmetered_operation/);
    await assert.rejects(send(endpoint), /unmetered_operation/);
  }
  assert.equal(sent, 0);
  await send("credits", "fixture");
  assert.equal(sent, 1);
});

test("managed modules add no unreviewed provider transports or external SDK imports", () => {
  const base = new URL("./", import.meta.url);
  const transports = [];
  const dependencies = new Set();
  for (const file of readdirSync(base, { recursive: true })) {
    if (!/\.[cm]?[jt]sx?$/.test(file) || /(?:\.test|-fixture)\.mjs$/.test(file)) continue;
    const name = file.replaceAll("\\", "/");
    const src = readFileSync(new URL(name, base), "utf8");
    for (const match of src.matchAll(
      /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|openRouter|chat\/completions|OPENROUTER_MANAGEMENT_KEY)\b/g,
    ))
      transports.push(name + " " + match[1]);
    for (const [, module] of src.matchAll(/(?:\bfrom\s*|\b(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)) {
      if (!module.startsWith("./")) dependencies.add(module);
    }
  }
  assert.deepEqual(
    transports.sort(),
    [
      "account.js fetch",
      "account.js fetch",
      "check-staging.mjs fetch",
      "check-staging.mjs OPENROUTER_MANAGEMENT_KEY",
      "check-staging.mjs OPENROUTER_MANAGEMENT_KEY",
      "check-staging.mjs openRouter",
      "check-staging.mjs openRouter",
      "checkout.js fetch",
      "deployment.mjs fetch",
      "dodo-api.mjs fetch", // Fixed Dodo hosts, no redirects or client-supplied destinations.
      ...Array(2).fill("friend-referrals.mjs fetch"), // Only the configured issuer receives referral codes, with redirects disabled.
      "inference.mjs fetch",
      ...Array(4).fill("inference.mjs chat/completions"),
      ...Array(3).fill("inference.mjs openRouter"),
      "live-companion.mjs fetch", // Only the configured identity service receives mobile sign-in requests.
      "live-runtime.mjs OPENROUTER_MANAGEMENT_KEY",
      "paddle.mjs fetch",
      "payos-api.mjs fetch",
      "payos-check.mjs fetch",
      "recurring.mjs fetch",
      "runtime.mjs OPENROUTER_MANAGEMENT_KEY",
    ].sort(),
  );
  assert.deepEqual(
    [...dependencies].sort(),
    [
      "../../../electron/control-plane-client.mjs",
      "../../../shared/friend-invites/currency.mjs",
      "../../../shared/friend-invites/rewards.mjs",
      "../account-usage.mjs",
      "../ledger.mjs",
      "../mobile-ai-routines.mjs",
      "../mobile-schedule-issuer.mjs",
      "../mobile-sessions.mjs",
      "../mobile-stream.mjs",
      "../mobile.mjs",
      "../opc-commercial.mjs",
      "../opc-language.mjs",
      "../opc-market-guidance.mjs",
      "../opc-roles.js",
      "../opc-work.mjs",
      "../request-body.mjs",
      "../restore-guard.mjs",
      "../router.mjs",
      "node:assert/strict",
      "node:crypto",
      "node:fs",
      "node:http",
      "node:module",
      "node:os",
      "node:path",
      "node:perf_hooks",
      "node:sqlite",
      "node:url", // Encode only the verified checkpoint path for SQLite immutable mode.
    ].sort(),
  );
});
