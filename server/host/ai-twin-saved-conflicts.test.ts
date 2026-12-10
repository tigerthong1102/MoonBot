import { expect, it, vi } from "vitest";
import { createSavedConflictFacts, savedTwinConflicts, summarizeTwinConflicts } from "./ai-twin-saved-conflicts.ts";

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

it("shares the bounded question cache across sources and releases expired capacity", () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1);
  try {
    const cache = createSavedConflictFacts(), facts = summarizeTwinConflicts("a", []);
    const anchor = { id: "message", digest: "digest" };
    for (let i = 0; i < 1_536; i++) facts.answers.set(String(i), "hash");
    for (let i = 0; i < 16; i++) cache.put(String(i), "stamp", facts, anchor);
    expect(cache.get("15", "stamp")).toBeDefined();
    expect(cache.put("next", "stamp", facts, anchor)).toBe(false);
    expect(cache.get("next", "stamp")).toBeUndefined();
    clock.mockReturnValue(60_001);
    expect(cache.put("next", "stamp", facts, anchor)).toBe(true);
    expect(cache.get("next", "stamp")).toBeDefined();
    expect(cache.get("15", "stamp")).toBeUndefined();
  } finally { clock.mockRestore(); }
});
