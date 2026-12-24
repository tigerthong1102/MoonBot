import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "./store";
import { applyGroupPatch, groupPatchPath, roomMessagePin } from "./thread-edits";

const fork = { id: "design", threadId: "side" };
const room = { ...fork, threadId: "main", pinnedMessageId: "old",
  tasks: [{ threadId: "main", pinnedMessageId: "old" }, { threadId: "side" }] };

describe("room message pins", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("addresses the displayed panel and leaves the main pin alone on the web", () => {
    vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
    const action = roomMessagePin(fork, "copied");
    expect(groupPatchPath(action)).toBe("/api/groups/design/tasks/side");
    const before = { groups: [room] } as unknown as AppState;
    const both = applyGroupPatch(before, action);
    expect(both.groups[0]?.pinnedMessageId).toBe("old");
    expect(both.groups[0]?.tasks?.map(t => t.pinnedMessageId)).toEqual(["old", "copied"]);
    expect(applyGroupPatch(both, roomMessagePin(fork, "")).groups).toEqual(before.groups);
    const changed = applyGroupPatch(both, roomMessagePin(room, "next"));
    expect(changed.groups[0]?.pinnedMessageId).toBe("next");
    expect(changed.groups[0]?.tasks?.map(t => t.pinnedMessageId)).toEqual(["next", "copied"]);
  });

  it("retains the native PATCH contract", () => {
    vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "");
    const action = roomMessagePin(room, "");
    expect(groupPatchPath(action)).toBe("/api/groups/design");
    expect(action).toEqual({ type: "patchGroup", groupId: room.id, patch: { pinnedMessageId: "" } });
  });
});
