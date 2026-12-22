import test from "node:test";
import assert from "node:assert/strict";
import { registerPrivateTwin } from "./inbox-private-twin.mjs";

function bridge() {
  let handler, job;
  const origin = "https://inbox.example.test",
    mainFrame = { url: origin };
  const input = {
    account: "owner",
    room: "b834f43a-c8a4-41bf-84cb-cb96dbdd789a",
    title: "Test",
    question: "What time is the planning meeting?",
  };
  const twin = { id: "local", revision: 3 },
    provider = { name: "Offline", destination: "http://127.0.0.1:11434", model: "on-device", key: "approved" };
  const reviews = [];
  const runtime = {};
  const owner = { id: "owner" };
  registerPrivateTwin({
    page: {
      ipc: {
        handle: (_, fn) => {
          handler = fn;
        },
      },
      mainFrame,
    },
    origin,
    active: () => true,
    account: async () => owner.id,
    inboxProof: () => ({}),
    localRuntime: () => runtime,
    translate: (k) => k,
    show: async (options) => {
      reviews.push(options.detail);
      return { response: owner.approved ? 1 : 0 };
    },
    localRequest: async (route, options) => {
      assert.equal(route, "/api/ai-twin/inbox-generated");
      if (options.body) {
        job = JSON.parse(options.body);
        return Response.json({ answer: "Could you confirm whether 5 PM works?" });
      }
      return Response.json({ twin, provider });
    },
  });
  return {
    draft: () => handler({ senderFrame: mainFrame }, input),
    twin,
    provider,
    owner,
    reviews,
    job: () => job,
    input,
  };
}
test("only the approved selection reaches the local Twin, producing an unsent draft", async () => {
  const q = bridge();
  assert.equal(await q.draft(), null);
  assert.equal(q.job(), undefined);
  q.owner.approved = true;
  const result = await q.draft();
  assert.match(result.answer, /5 PM/);
  assert.match(q.reviews.join(""), /127\.0\.0\.1/);
  assert.equal(q.job().question, q.input.question);
  assert.equal(q.job().context, undefined);
  assert.equal(q.job().room, undefined);
});
test("no text is sent when the provider is remote, the Twin is paused, or the account has changed", async () => {
  for (const change of [
    (q) => {
      q.provider.destination = "https://provider.example.test";
    },
    (q) => {
      q.twin.paused = true;
    },
    (q) => {
      q.owner.id = "other";
    },
  ]) {
    const q = bridge();
    q.owner.approved = true;
    change(q);
    assert.equal((await q.draft())?.answer, undefined);
    assert.equal(q.job(), undefined);
    assert.equal(q.reviews.length, 0);
  }
});
