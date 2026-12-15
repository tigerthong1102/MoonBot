import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkPayos } from "./payos-check.mjs";

// The operator CLI needs POSIX ownership and private files. Windows must refuse
// these operations before writing an order or contacting payOS.
const hasUid = typeof process.getuid === "function";
const privateStateTest = hasUid ? test : test.skip;
const create = ["create-test-2000"];
const status = ["status"];
const id = "a".repeat(32);
const checkoutUrl = "https://pay.payos.vn/web/" + id;
const endpoint = "https://api-merchant.payos.vn/v2/payment-requests";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "payos-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  const env = {
    PAYOS_TEST_STATE: path,
    PAYOS_TEST_ORIGIN: "https://test.example",
    PAYOS_CLIENT_ID: "mock-client",
    PAYOS_API_KEY: "mock-api",
    PAYOS_CHECKSUM_KEY: "mock-checksum",
  };
  const state = () => JSON.parse(readFileSync(path, "utf8"));
  const calls = [];
  const options = {};
  const http = async (url, init) => {
    const body = init.body && JSON.parse(init.body);
    const { orderCode } = state();
    calls.push({ url, method: init.method, body, orderCode, mode: statSync(path).mode & 0o777 });
    if (options.timeout) throw new Error("mock-private");
    const data = {
      orderCode,
      amount: 2000,
      accountName: "mock-private",
      ...(body
        ? { status: "PENDING", paymentLinkId: id, checkoutUrl, currency: "VND" }
        : { status: "PAID", id, amountPaid: 2000, amountRemaining: 0 }),
      ...options.patch,
    };
    const query = Object.keys(data)
      .sort()
      .map((k) => k + "=" + data[k])
      .join("&");
    const signature = createHmac("sha256", env.PAYOS_CHECKSUM_KEY).update(query).digest("hex");
    return Response.json({ code: "00", data, signature: options.invalid ? "0".repeat(64) : signature });
  };
  const run = (args, overrides) => checkPayos(args, { ...env, ...overrides }, http);
  return { dir, path, env, state, calls, options, run };
}

test("default validates configuration offline without creating a file, extra arguments fail closed", async (t) => {
  const { run, calls, path } = fixture(t);
  await assert.rejects(run(create, { PAYOS_CLIENT_ID: "" }), /payos_config/);
  await assert.rejects(run(create, { PAYOS_TEST_ORIGIN: "http://unsafe.example" }), /payos_test_origin/);
  await assert.rejects(run(create, { PAYOS_TEST_ORIGIN: "https://unsafe.example/path" }), /payos_test_origin/);
  await assert.rejects(run(create, { PAYOS_TEST_STATE: "state.json" }), /payos_test_state/);
  await assert.rejects(run(["create-test-1500"]), /payos_test_command/);
  await assert.rejects(run([...create, "5000"]), /payos_test_command/);
  await assert.rejects(run([...status, "111"]), /payos_test_command/);
  if (hasUid) {
    assert.deepEqual(await run([]), { mode: "configuration_only", connected: false, stateExists: false });
    await assert.rejects(run(status), /ENOENT/);
  } else {
    for (const command of [[], create, ["create-test-1000"], status]) {
      await assert.rejects(run(command), /payos_test_directory/);
    }
  }
  assert.equal(existsSync(path), false);
  assert.equal(calls.length, 0);
});

privateStateTest("a single durable 2000 VND intent precedes the POST, status checks only its signed payment", async (t) => {
  const { run, calls, state, path } = fixture(t);
  const [one, two] = await Promise.allSettled([run(create), run(create)]);
  assert.deepEqual(one.value, { mode: "test_link_saved", connected: true, amount: 2000, status: "PENDING" });
  assert.equal(two.reason.message, "payos_test_exists");
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, endpoint);
  assert.equal(call.method, "POST");
  assert.equal(call.mode, 0o600);
  assert.equal(call.body.orderCode, call.orderCode);
  assert.equal(call.body.amount, 2000);
  assert.equal(call.body.description, "SBTEST");
  assert.equal(call.body.returnUrl, "https://test.example/");
  assert.equal(call.body.cancelUrl, "https://test.example/");
  assert.ok(call.body.expiredAt > Date.now() / 1000);
  assert.equal(state().checkoutUrl, checkoutUrl);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(path, "utf8"), /mock-/);
  assert.deepEqual(await run(status), {
    mode: "test_link_status",
    connected: true,
    amount: 2000,
    status: "PAID",
    confirmed: true,
  });
  assert.equal(calls[1].method, "GET");
  assert.equal(calls[1].url, endpoint + "/" + call.orderCode);
  await assert.rejects(run(create), /payos_test_exists/);
  assert.equal(calls.length, 2);
});

privateStateTest("timeout leaves a durable order for read-only reconciliation without a second POST", async (t) => {
  const { run, options, calls, state } = fixture(t);
  options.timeout = true;
  await assert.rejects(run(create), /payos_unavailable/);
  assert.equal(state().checkoutUrl, undefined);
  options.timeout = false;
  await assert.rejects(run(create), /payos_test_exists/);
  const review = await run(status);
  assert.equal(review.mode, "unbound_order_review");
  assert.equal(review.confirmed, false);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "GET"],
  );
  assert.equal(calls[0].orderCode, calls[1].orderCode);
});

privateStateTest("bad signatures, wrong amounts and mismatched payment links never confirm", async (t) => {
  const { run, options } = fixture(t);
  await run(create);
  options.invalid = true;
  await assert.rejects(run(status), /payos_response/);
  options.invalid = false;
  options.patch = { id: "b".repeat(32) };
  await assert.rejects(run(status), /payos_test_mismatch/);
  options.patch = { amount: 1000, amountPaid: 1000 };
  await assert.rejects(run(status), /payos_test_mismatch/);
  options.patch = { status: "PENDING", amountPaid: 0, amountRemaining: 2000 };
  assert.equal((await run(status)).confirmed, false);
});

privateStateTest("reject a changed channel, order or state permissions before reading any remote order", async (t) => {
  const { run, state, path, calls } = fixture(t);
  await run(create);
  await assert.rejects(run(status, { PAYOS_CLIENT_ID: "other" }), /payos_test_state/);
  chmodSync(path, 0o644);
  await assert.rejects(run(status), /payos_test_state/);
  chmodSync(path, 0o600);
  writeFileSync(path, JSON.stringify({ ...state(), orderCode: 555 }));
  await assert.rejects(run(status), /payos_test_state/);
  assert.equal(calls.length, 1);
});

privateStateTest("refuses shared directories, repository paths and symlink state", async (t) => {
  const { run, path, dir, calls } = fixture(t);
  chmodSync(dir, 0o755);
  await assert.rejects(run(create), /payos_test_directory/);
  chmodSync(dir, 0o700);
  symlinkSync(join(dir, "missing"), path);
  await assert.rejects(run(create), /payos_test_exists/);
  await assert.rejects(run(status));
  mkdirSync(join(dir, ".git"));
  await assert.rejects(run(create), /payos_test_directory/);
  assert.equal(calls.length, 0);
});

test("CLI reports only fixed failure codes, never the private path or credentials", (t) => {
  const { env } = fixture(t);
  const script = fileURLToPath(new URL("./payos-check.mjs", import.meta.url));
  const cli = (...args) =>
    spawnSync(process.execPath, ["--no-warnings", script, ...args], {
      env: { ...env, SystemRoot: process.env.SystemRoot },
      encoding: "utf8",
    });
  const check = cli();
  if (process.platform === "win32") {
    for (const result of [check, cli("status")]) {
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr.trim(), "payos_test_directory");
    }
    return;
  }
  assert.equal(check.status, 0);
  assert.deepEqual(JSON.parse(check.stdout), { mode: "configuration_only", connected: false, stateExists: false });
  assert.equal(check.stderr, "");
  const result = cli("status");
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim(), "payos_test_state");
});

privateStateTest("1000 VND stays bound to the original order even when another amount is requested", async (t) => {
  const { run, options, calls, state } = fixture(t);
  options.patch = { amount: 1000 };
  const created = await run(["create-test-1000"]);
  assert.equal(created.amount, 1000);
  assert.equal(calls[0].body.amount, 1000);
  assert.equal(state().amount, 1000);
  await assert.rejects(run(create), /payos_test_exists/);
  options.patch = {};
  await assert.rejects(run(status), /payos_test_mismatch/);
  options.patch = { amount: 1000, amountPaid: 1000 };
  assert.deepEqual(await run(status), {
    mode: "test_link_status",
    connected: true,
    amount: 1000,
    status: "PAID",
    confirmed: true,
  });
  assert.deepEqual(calls.map((c) => c.method), ["POST", "GET", "GET"]);
});

privateStateTest("a 1000 VND request never falls back to 2000 on a different response amount", async (t) => {
  const { run, state, calls } = fixture(t);
  await assert.rejects(run(["create-test-1000"]), /payos_response/);
  assert.equal(state().amount, 1000);
  assert.equal(state().checkoutUrl, undefined);
  await assert.rejects(run(create), /payos_test_exists/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.amount, 1000);
});
