import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "../config.ts";
import { Store } from "../store.ts";
import { activityAfterSignInBlock, pendingSetupTurn } from "./sign-in-activity.ts";

describe("activityAfterSignInBlock", () => {
  it("keeps a signed-out person turn visibly waiting, not idle", () => {
    expect(activityAfterSignInBlock(true)).toBe("waiting-on-you");
  });

  it("leaves other failures as idle", () => {
    expect(activityAfterSignInBlock(false)).toBe("idle");
  });
});

describe("setup errors before the engine's final result", () => {
  const request = { turnId: "turn", generations: new Set(["generation"]), origin: { kind: "user", request: "Draft" } } as const;

  it("waits for the active person turn to distinguish sign-in from a terminal setup failure", () => {
    expect(pendingSetupTurn(request, "turn", false)).toBe(true);
    expect(activityAfterSignInBlock(true, true)).toBe("waiting-on-you");
    expect(activityAfterSignInBlock(false, true)).toBe("dead");
  });

  it("does not defer unowned, stale, stopped, or internal turns", () => {
    expect(pendingSetupTurn(undefined, "turn", false)).toBe(false);
    expect(pendingSetupTurn(request, undefined, false)).toBe(false);
    expect(pendingSetupTurn({ ...request, turnId: null }, "turn", false)).toBe(false);
    expect(pendingSetupTurn(request, "replacement", false)).toBe(false);
    expect(pendingSetupTurn({ ...request, stopped: true }, "turn", false)).toBe(false);
    expect(pendingSetupTurn({ ...request, origin: undefined }, "turn", false)).toBe(false);
    expect(pendingSetupTurn(request, "turn", true)).toBe(false);
  });
});

describe("settled sign-in waiting activity", () => {
  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

  it("shows waiting-on-you without holding the execution slot (sign-in resume needs the thread free)", () => {
    const store = new Store(() => ({ instanceId: "claude", model: "claude-sonnet-5" }));
    const bot = store.createBot();
    const threadId = store.createTask(bot.id, "Work", false)!.threadId;
    const activity = activityAfterSignInBlock(true);
    store.setTaskActivity(bot.id, threadId, activity, activity === "waiting-on-you");
    expect(store.taskByThread(bot.id, threadId)).toMatchObject({ activity: "waiting-on-you", busy: false });
  });
});
