import test from "node:test";
import assert from "node:assert/strict";
import { consumeMobileStream } from "../mobile-stream.mjs";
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

function streamOf(parts, finish = "stop") {
  const body = parts.map((content, index) => {
    const choice = { delta: { content }, finish_reason: index === parts.length - 1 ? finish : null };
    return "data: " + JSON.stringify({ id: "gen-qa", choices: [choice] }) + "\n\n";
  });
  return new Response(body.join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
}

test("the response limit counts UTF-8 across deltas, including split and unmatched surrogates", async () => {
  const limit = 128 * 1024;
  for (const tail of [["à", "ệ"], ["😀"], ["\ud83d", "\ude00"], ["\ud83d", "", "\ude00"],
    ["\ud800", "\ud83d", "\ude00"], ["\ud800", "x"], ["x", "\udc00"], ["\udfff"]]) {
    for (const extra of [0, 1]) {
      const parts = ["a".repeat(limit - Buffer.byteLength(tail.join("")) + extra), ...tail];
      const sent = [];
      const result = consumeMobileStream(streamOf(parts), { delta: part => sent.push(part) });
      if (extra) await assert.rejects(result, /response_too_large/);
      else assert.equal((await result).choices[0].message.content, parts.join("").toWellFormed());
      const expected = extra ? parts.slice(0, -1).join("").replace(/[\ud800-\udbff]$/, "") : parts.join("");
      assert.equal(sent.join(""), expected.toWellFormed());
      assert.ok(sent.every(part => part.length && part.isWellFormed()));
    }
  }
});

test("streaming a short answer preserves a withheld period if the answer continues or reaches its limit", async () => {
  for (const [parts, finish, expected] of [
    [["USD."], "stop", ["USD"]],
    [["USD.", " Next"], "stop", ["USD", ". Next"]],
    [["USD."], "length", ["USD", "."]],
  ]) {
    const sent = [];
    const result = await consumeMobileStream(streamOf(parts, finish), {
      shortAnswer: "currency", delta: part => sent.push(part),
    });
    assert.deepEqual(sent, expected);
    assert.equal(result.choices[0].message.content, expected.join(""));
  }
});

test("a split scalar delays only the trailing surrogate until the next delta", async () => {
  for (const [parts, expected] of [
    [["Hi \ud83d", "", "\ude00!"], ["Hi ", "😀!"]],
    [["\ud83d", "a"], ["�a"]],
    [["OK\ud83d"], ["OK", "�"]],
  ]) {
    const sent = [];
    const result = await consumeMobileStream(streamOf(parts), { delta: part => sent.push(part) });
    assert.deepEqual(sent, expected);
    assert.equal(result.choices[0].message.content, sent.join(""));
  }
});
