import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import test from "node:test";
import { receiveTwinReview } from "./twin-owner-review.mjs";

test("requires every page and rejects interrupted, navigated or replaced owner windows", async () => {
  for (const mode of ["approve", "reject", "navigate", "replace", "exit", "cancel"]) {
    const proc = new EventEmitter(), webContents = new EventEmitter();
    proc.postMessage = message => proc.emit("reply", message);
    const window = { webContents, isDestroyed: () => false };
    const request = { type: "twin-owner-review", id: mode, payload: JSON.stringify({
      from: "phone", input: { question: "hello\u202e" + "x".repeat(600) + "end" },
    }) };
    const pages = [];
    let current = true;
    const reply = once(proc, "reply");
    receiveTwinReview(proc, request, window, () => current, key => key, async (_, page) => {
      pages.push(page.detail);
      if (mode === "navigate") webContents.emit("did-start-navigation");
      if (mode === "exit") proc.emit("exit");
      if (mode === "replace") current = false;
      if (mode === "cancel") receiveTwinReview(proc, { ...request, cancel: true });
      return { response: mode === "reject" ? 0 : 1 };
    });
    assert.deepEqual(await reply, [{ type: request.type, id: mode, approved: mode === "approve" }]);
    assert.match(pages[0], /\\u202e/);
    if (mode === "approve") {
      assert.ok(pages.length > 1);
      assert.match(pages.at(-1), /end/);
    }
    await new Promise(resolve => setImmediate(resolve));
  }
});
