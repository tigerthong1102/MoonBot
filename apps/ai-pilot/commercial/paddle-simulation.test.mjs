import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { billing, simulationReceiver, verifyEvent } from "./paddle.mjs";
import { config, fixture, id } from "./paddle-fixture.mjs";

const options = {
  environment: "sandbox",
  traffic_source: "simulation",
  endpoint_secret_key: "pdl_ntfset_fixture",
};
function delivery(prefix, kind = "transaction.completed", n = 1) {
  const raw = Buffer.from(
    JSON.stringify({
      event_type: kind,
      event_id: id(prefix, n),
      occurred_at: new Date().toISOString(),
      data: { id: id(kind.startsWith("subscription") ? "sub" : "txn"), custom_data: { text: "private" } },
    }),
  );
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", options.endpoint_secret_key)
    .update(ts + ":")
    .update(raw)
    .digest("hex");
  return [raw, "ts=" + ts + ";h1=" + sig];
}
test("only the isolated sandbox simulator accepts simulation IDs and retains metadata once", (t) => {
  const { s } = fixture();
  t.after(() => s.db.close());
  const liveQueue = billing(s, { ...config, webhookSecret: options.endpoint_secret_key }, async () => assert.fail());
  const rows = [];
  const accept = simulationReceiver(options, (row) => rows.push(row)).accept;
  for (const traffic_source of ["platform", "all", null])
    assert.throws(() => simulationReceiver({ ...options, traffic_source }, () => {}), /simulation_only/);
  assert.throws(() => simulationReceiver({ ...options, environment: "live" }, () => {}), /simulation_only/);
  assert.throws(() => accept(...delivery("evt")), /paddle_id/);
  const first = delivery("ntfsimevt");
  assert.throws(() => verifyEvent(...first, options.endpoint_secret_key), /paddle_id/);
  assert.throws(() => liveQueue.accept(...first), /paddle_id/);
  assert.throws(() => accept(first[0], "ts=0;h1=bad"), /invalid_signature/);
  accept(...first);
  accept(...first);
  accept(...delivery("ntfsimevt", "subscription.past_due", 2));
  assert.deepEqual(
    rows.map((r) => r.kind),
    ["transaction.completed", "subscription.past_due"],
  );
  assert.deepEqual(Object.keys(rows[0]).sort(), ["id", "kind", "occurred"]);
  assert.equal(JSON.stringify(rows).includes("private"), false);
  assert.equal(s.get("SELECT count(*) n FROM ai_events").n, 0);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 0);
});
test("a failed simulation recorder can retry the same signed event", () => {
  let tries = 0;
  const receiver = simulationReceiver(options, () => {
    if (++tries === 1) throw Error("unavailable");
  });
  const args = delivery("ntfsimevt");
  assert.throws(() => receiver.accept(...args), /unavailable/);
  receiver.accept(...args);
  receiver.accept(...args);
  assert.equal(tries, 2);
});
