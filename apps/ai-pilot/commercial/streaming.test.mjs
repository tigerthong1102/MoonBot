import test from "node:test";
import assert from "node:assert/strict";
import { receiveChat } from "./streaming.mjs";

test("anomalous stream records one valid receipt before rejecting metadata without exposing text", async () => {
  for (const patch of [
    { model: "unexpected" },
    { usage: { is_byok: true } },
    { id: "invalid" },
    { id: ["gen-qa"] },
  ]) {
    const text = [],
      ids = [];
    const frame = { id: "gen-qa", model: "openai/gpt-6-luna", choices: [{ delta: { content: "private" } }], ...patch };
    const response = new Response("data: " + JSON.stringify(frame) + "\n\n", {
      headers: { "Content-Type": "text/event-stream" },
    });
    await assert.rejects(
      receiveChat(
        response,
        "openai/gpt-6-luna",
        (part) => text.push(part),
        (id) => ids.push(id),
      ),
      /pending_reconciliation/,
    );
    assert.deepEqual(text, []);
    assert.deepEqual(ids, patch.id ? [] : ["gen-qa"]);
  }
});
