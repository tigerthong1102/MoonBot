import assert from "node:assert/strict";
import test from "node:test";
import { visibleReviewText } from "../cloudflare/control-plane/inbox/public/twin-exact.js";

test("the Inbox reviewer sees invisible controls and can distinguish literal escapes", () => {
  const original = "Question\u202ehidden\u200b\nanswer";
  const shown = visibleReviewText(original);
  assert.match(shown, /\\u202e/);
  assert.match(shown, /\\u200b/);
  assert.match(shown, /\\n/);
  assert.equal(JSON.parse(shown), original);
  assert.notEqual(shown, visibleReviewText("Question\\u202ehidden\\u200b\\nanswer"));
});
