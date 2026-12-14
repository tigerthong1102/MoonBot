import assert from "node:assert/strict";
import test from "node:test";
import { requireDraft } from "./draft-contract.mjs";

test("only an editor backed by a revision-capable engine can submit a previous answer", () => {
  const draft = { id: "sample", model: "chosen", text: "Summarize this" };
  const edit = { ...draft, task: "summary", previous: "Draft" };
  assert.doesNotThrow(() => requireDraft(draft));
  assert.throws(() => requireDraft(edit), /invalid_draft/);
  assert.throws(() => requireDraft({ ...edit, account: "a", period: "p" }, true, true), /invalid_draft/);
  for (const task of ["reply", "summary", "plan"]) {
    for (const previous of ["", "A prior answer"])
      assert.doesNotThrow(() => requireDraft({ ...draft, task, previous }, false, true));
  }
  for (const body of [
    { ...draft, previous: "" }, { ...draft, task: "reply" },
    { ...edit, tools: [] }, { ...edit, stream: true }, { ...edit, provider: "other" },
    { ...edit, task: "schedule" }, { ...edit, previous: {} }, { ...edit, model: ["other"] },
    { ...edit, previous: "語".repeat(4000) }, { ...edit, supportsDraftRevisions: true },
  ]) assert.throws(() => requireDraft(body, false, true), /invalid_draft/);
});
