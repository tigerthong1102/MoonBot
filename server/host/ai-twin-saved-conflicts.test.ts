import { expect, it } from "vitest";
import { savedTwinConflicts, summarizeTwinConflicts } from "./ai-twin-saved-conflicts.ts";

it("requires a safe question for a contradiction split across sources", () => {
  const build = (thread: string, hash: string, evidenceOnly = true) => summarizeTwinConflicts(thread, [
    { thread, message: "q", text: "When is the deadline?", ts: 0, ...(evidenceOnly && { evidenceOnly: true as const }) },
    { thread, message: "a", text: "A: Every Friday.", ts: 1, replyToId: "q", evidenceOnly: true, evidenceHash: hash },
  ]);
  const sources = new Map([["a", build("a", "first")], ["b", build("b", "second")]]);
  expect(savedTwinConflicts(sources, [])).toBeUndefined();
  sources.set("a", build("a", "first", false));
  expect(savedTwinConflicts(sources, [])).toEqual(new Set());
});
