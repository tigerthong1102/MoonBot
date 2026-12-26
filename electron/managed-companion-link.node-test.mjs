import assert from "node:assert/strict";
import test from "node:test";
import { createManagedCompanionLink, managedConnectionSummary } from "./managed-companion-start.mjs";

const endpoint = "https://phone.example.test";
const access = { endpoint, token: "fixture-only" };
const ready = { status: "ready", configured: true, ready: true, url: endpoint };

function link(options) {
  return createManagedCompanionLink({
    generation: () => 1,
    desired: () => true,
    access: () => access,
    target: () => "loopback",
    connector: () => assert.fail("Unexpected tunnel start"),
    running: () => true,
    advertised: () => null,
    update: () => assert.fail("Unexpected address update"),
    state: () => ({ enabled: false }),
    managed: () => ready,
    ...options,
  });
}

test("renderer connection state omits the tunnel credentials", () => {
  assert.deepEqual(managedConnectionSummary(null, null), { status: "unconfigured", configured: false, ready: false });
  assert.deepEqual(managedConnectionSummary(access, null), {
    status: "stopped", configured: true, ready: false, url: endpoint,
  });
  const status = { ...access, status: "ready", configured: true, ready: true, retryInMs: 42, error: "fixture" };
  assert.deepEqual(managedConnectionSummary(access, status), { ...ready, retryInMs: 42, error: "fixture" });
});

test("a missing route or origin never starts the connector", async () => {
  await link({ access: () => null, target: () => assert.fail("No route") }).start();
  await link({ target: () => null }).start();
});

test("a failed address update leaves the queue usable and superseded work is skipped", async () => {
  let generation = 1;
  const pending = Promise.withResolvers();
  const seen = [];
  const connection = link({
    generation: () => generation,
    update(url) {
      seen.push(url);
      return seen.length === 1 ? pending.promise : { enabled: true };
    },
  });
  const first = connection.reconcile(endpoint);
  await Promise.resolve();
  const stale = connection.reconcile("https://old.example.test");
  generation++;
  const fresh = connection.reconcile("https://new.example.test");
  assert.deepEqual(seen, [endpoint]);
  pending.reject(new Error("fixture failure"));
  await assert.rejects(first, /fixture failure/);
  assert.deepEqual(await stale, { enabled: false });
  assert.deepEqual(await fresh, { enabled: true, managedConnection: ready });
  assert.deepEqual(seen, [endpoint, "https://new.example.test"]);
});

test("only a running, desired link advertises a changed address", async () => {
  for (const options of [{ running: () => false }, { desired: () => false }, { advertised: () => endpoint }]) {
    assert.deepEqual(await link(options).reconcile(endpoint), { enabled: false });
  }
  const seen = [];
  const connection = link({
    connector: () => ({
      async start(input) {
        assert.deepEqual(input, { ...access, originTarget: "loopback" });
        return { ready: true, endpoint };
      },
    }),
    update(url) { seen.push(url); return {}; },
  });
  assert.deepEqual(await connection.start(), ready);
  assert.deepEqual(seen, [endpoint]);
  await connection.start({ waitForVerification: false });
  assert.deepEqual(seen, [endpoint]);
});
