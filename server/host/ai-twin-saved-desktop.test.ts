import { expect, it } from "vitest";
import { createSavedDesktopProofs } from "./ai-twin-saved-desktop.ts";

it("reuses a receipt only for the questions and aliases checked with that receipt", () => {
  const proofs = createSavedDesktopProofs();
  const source = { thread: "thread", message: "answer", digest: "digest", questions: ["When?", "What time?"] };
  const anchors = [{ id: "answer", digest: "receipt" }];
  proofs.remember(source, "stamp", anchors);
  expect(proofs.anchors(source, "stamp")).toEqual(anchors);
  expect(proofs.anchors({ ...source, questions: ["Where?"] }, "stamp")).toBeUndefined();
  expect(proofs.anchors({ ...source, questions: ["When?", "Where?"] }, "stamp")).toBeUndefined();
});
