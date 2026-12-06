import { expect, it } from "vitest";
import type { Message } from "./store.ts";
import { isTwinTurnMetadata } from "./twin-turn-metadata.ts";

const owners = new Set(["request"]);
const activity: Message = { id: "tool", at: 1, role: "bot", kind: "activity", turnId: "turn",
  requestMessageId: "request", tool: { name: "Bash", output: "Q: Misleading?\nA: Tool-authored." } };

it("admits only a bot turn record bound to a user request, never relayed or automated metadata", () => {
  expect(isTwinTurnMetadata(activity, owners, "bot", "thread")).toBe(true);
  for (const change of [{ role: "user" }, { turnId: undefined }, { requestMessageId: "other" },
    { kind: "options" }, { fromApp: { origin: "outside" } }, { webhookPost: true }, { automated: true },
    { via: "api" }, { roomRequest: { id: "other", phase: "result" } }, { workBotReviewHold: true }]) {
    expect(isTwinTurnMetadata({ ...activity, ...change } as Message, owners, "bot", "thread")).toBe(false);
  }
});
