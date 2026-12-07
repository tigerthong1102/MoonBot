import assert from "node:assert/strict";
import test from "node:test";
import { confirmInboxPages, reviewPages } from "./twin-inbox-review.mjs";

test("RTL text survives, and controls remain distinct from literal escapes", () => {
  const raw = "שלום\u202eX\u2069\u200b\n";
  const shown = reviewPages([raw]).join("").replaceAll("\n", "");
  assert.equal(JSON.parse(shown), raw);
  assert.match(shown, /שלום\\u202eX\\u2069\\u200b\\n/u);
  assert.notDeepEqual(reviewPages([raw]), reviewPages(["שלום\\u202eX\\u2069\\u200b\\n"]));
});

test("native approval requires every page including the end of a long unbroken question", async () => {
  const fields = ["room", "😀".repeat(495) + "FINAL"];
  const pages = reviewPages(fields);
  assert.ok(pages.length > 1);
  assert.equal(pages.join("").replaceAll("\n", ""), fields.map(value => JSON.stringify(value)).join(""));
  const seen = [];
  const options = { fields, current: () => true, signal: new AbortController().signal, translate: key => key,
    show: async page => { seen.push(page); return { response: 1 }; } };
  assert.equal(await confirmInboxPages(options), true);
  assert.deepEqual(seen.map(page => page.detail), reviewPages(fields, ["commandAllowlist.provider", "model.simple.model"]));
  assert.ok(seen.every(page => page.cancelId === 0 && page.defaultId === 0));
  assert.ok(seen.slice(0, -1).every(page => page.buttons[1] === "inbox.action.next"));
  assert.equal(seen.at(-1).buttons[1], "personalInbox.allowGeneration");
  assert.equal(await confirmInboxPages({ ...options, show: async page => ({ response: page.buttons[1] === "personalInbox.allowGeneration" ? 0 : 1 }) }), false);
});

test("publishing requires the destination and complete reply through the final page", async () => {
  const seen = [];
  const options = {
    purpose: "publish", current: () => true, signal: new AbortController().signal, translate: key => key,
    fields: ["title", "room-id", "question", "x".repeat(640) + "\u202eEND"],
    show: async page => { seen.push(page); return { response: 1 }; },
  };
  assert.equal(await confirmInboxPages(options), true);
  const text = seen.map(page => page.detail).join("").replaceAll("\n", "");
  for (const value of ["room-id", "question", "\\u202eEND"]) assert.ok(text.includes(value));
  assert.equal(seen.at(-1).buttons[1], "personalInbox.publishReviewed");
  assert.ok(seen.slice(0, -1).every(page => page.buttons[1] === "inbox.action.next"));
  assert.equal(await confirmInboxPages({ ...options, show: async page => ({
    response: page.buttons[1] === "personalInbox.publishReviewed" ? 0 : 1,
  }) }), false);
});

test("lesson release reviews the full answer and named recipient before approval", async () => {
  const pages = [];
  const fields = ["provider", "model", "https://example.test", "room", "room-id", "recipient-id",
    "question", "x".repeat(700) + "ANSWER-END", "plain"];
  const options = {
    purpose: "release", fields, current: () => true, signal: new AbortController().signal,
    translate: key => key,
    show: async page => { pages.push(page); return { response: 1 }; },
  };
  assert.equal(await confirmInboxPages(options), true);
  const shown = pages.map(page => page.detail).join("").replaceAll("\n", "");
  for (const value of ["recipient-id", "question", "ANSWER-END", "plain"]) assert.ok(shown.includes(value));
  assert.equal(pages.at(-1).buttons[1], "personalInbox.shareLesson");
  assert.equal(await confirmInboxPages({ ...options, show: async page => ({
    response: page.buttons[1] === "personalInbox.shareLesson" ? 0 : 1,
  }) }), false);
});
