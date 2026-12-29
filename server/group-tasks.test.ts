import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

let home: string;

async function freshStore() {
  home = mkdtempSync(join(tmpdir(), "omb-group-tasks-"));
  vi.resetModules();
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const { Store, UNTITLED_TASK } = await import("./store.ts");
  return { store: new Store(() => ({ instanceId: "claude", model: "m" })), Store, UNTITLED_TASK };
}

afterEach(async () => {
  // resetModules loads a new logger per test. Release this home's own
  // exit hook before the next isolated store is imported.
  const { flushNativeLogs } = await import("./drivers/native.ts");
  process.off("exit", flushNativeLogs);
  flushNativeLogs();
  const { closeMessageDb } = await import("./message-db.ts");
  closeMessageDb();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("channel tasks", () => {
  it("publishes changes in each task's status without sending the room again for every message", async () => {
    const { store } = await freshStore();
    const { watchRoomStatus } = await import("./ken-room-status.ts");
    const room = store.createGroup("Accounting", [store.createBot().id]);
    const first = room.threadId;
    const second = store.createGroupTask(room.id, "Expenses")!.threadId;
    const states: unknown[] = [];
    const stop = watchRoomStatus(store, () => states.push([store.roomPulse(first), store.roomPulse(second)]));
    try {
      for (let i = 0; i < 60; i++) {
        store.appendMessage(first, { role: "user", kind: "text", text: String(i) });
        await Promise.resolve();
      }
      expect(states).toEqual([["request", undefined]]);
      store.appendMessage(second, { role: "user", kind: "text", text: "Check" });
      await Promise.resolve();
      expect(states.at(-1)).toEqual(["request", "request"]);
      store.appendMessage(first, { role: "bot", kind: "text", text: "Reconciled" });
      const failed = store.appendMessage(second, { role: "bot", kind: "activity", tool: { name: "Verify", ok: false } });
      await Promise.resolve();
      expect(states.at(-1)).toEqual(["reply", "issue"]);
      store.patchMessage(second, failed.id, { tool: { name: "Verify", ok: true } });
      await Promise.resolve();
      expect(states.at(-1)).toEqual(["reply", undefined]);
      expect(states).toHaveLength(4);
    } finally { stop(); }
  });

  it("keeps a compact status in one task across restarts and guards stale edits", async () => {
    const { store, Store } = await freshStore();
    const { editKenBrief, kenRoomStatus, memberStatus } = await import("./ken-room-status.ts");
    const bot = store.createBot();
    const room = store.createGroup("ABC", [bot.id]);
    const other = store.createGroup("ABC", [bot.id]);
    const first = room.threadId;
    const task = store.patchGroupTask(room.id, first, { title: "Orders" })!;
    const update = { at: 0, progress: "Compared six pairs", blocker: "No advance", next: "Check ledger" };
    for (const progress of ["x".repeat(161), "<attached-file path='secret'/>", "abc\nxyz"]) {
      expect(() => editKenBrief(task, { ...update, progress })).toThrow();
    }
    const kenBrief = editKenBrief(task, update);
    store.patchGroupTask(room.id, first, { kenBrief });
    const sibling = store.createGroupTask(room.id, "Orders")!;
    const message = store.appendMessage(first, { role: "user", kind: "text", text: "NEVER_FORWARD_THIS_CHAT" });
    expect(kenRoomStatus(store, room.id, first)?.facts.last).toBe("request");
    expect(kenRoomStatus(store, room.id, sibling.threadId)?.facts.blocker).toBeUndefined();
    expect(kenRoomStatus(store, other.id, first)).toBeUndefined();
    expect(kenRoomStatus(store, other.id, other.threadId)?.facts.progress).toBeUndefined();
    expect(memberStatus(store, room, first)).toContain("No advance");
    expect(memberStatus(store, room, first)).toContain("changes in restricted balances");
    expect(memberStatus(store, room, first)).toContain("zero for internal transfers");
    expect(memberStatus(store, room, sibling.threadId)).not.toContain("changes in restricted balances");
    expect(memberStatus(store, room, first)).not.toContain(message.text);
    store.appendMessage(first, { role: "bot", kind: "activity", tool: { name: "Sensitive input", ok: false } });
    expect(kenRoomStatus(store, room.id, first)?.facts.last).toBe("issue");
    store.appendMessage(first, { role: "bot", kind: "text", text: "Still checking" });
    expect(kenRoomStatus(store, room.id, first)?.facts).toMatchObject({ last: "reply", state: "open" });
    const next = new Store(() => ({ instanceId: "claude", model: "m" }));
    expect(next.roomPulse(first)).toBe("reply");
    const restored = next.groupTaskByThread(room.id, first)!;
    expect(restored.kenBrief).toEqual(kenBrief);
    expect(() => editKenBrief(restored, update)).toThrow();
    const clear = editKenBrief(restored, { at: kenBrief.at, progress: "", blocker: "", next: "" });
    expect(clear.at).toBeGreaterThan(kenBrief.at);
    next.patchGroupTask(room.id, first, { kenBrief: clear });
    expect(memberStatus(next, room, first)).not.toContain("No advance");
    next.patchGroupTask(room.id, first, { archivedAt: 1 });
    expect(kenRoomStatus(next, room.id, first)).toBeUndefined();
  });

  it("keeps an issue visible on a cold start and reads only the selected path", async () => {
    const { store, Store } = await freshStore();
    const group = store.createGroup("Repair", [store.createBot().id]);
    const id = group.threadId;
    store.appendMessage(id, { role: "bot", kind: "activity", tool: { name: "Unreachable", ok: false } });
    const cold = () => new Store(() => ({ instanceId: "claude", model: "m" }));
    expect(cold().roomPulse(id)).toBe("issue");
    const ask = store.appendMessage(id, { role: "user", kind: "text", text: "Try again" });
    expect(cold().roomPulse(id, ask.id)).toBe("issue");
    expect(cold().roomPulse(id)).toBe("request");
    expect(cold().roomPulse("no-such-task")).toBeUndefined();
  });

  it("briefs a newly invited member on just the last 24 active messages, warm or cold", async () => {
    const { store, Store } = await freshStore();
    const { memberStatus, prepareMemberStatus } = await import("./ken-room-status.ts");
    const bot = store.createBot();
    const group = store.createGroup("Workshop", [bot.id]);
    const id = group.threadId;
    const ask = () => store.appendMessage(id, { role: "user", kind: "text", text: "Check again" });
    for (let i = 0; i < 40; i++) ask();
    const anchor = ask();
    const turn = prepareMemberStatus(store, group, id, bot.id);
    store.appendMessage(id, {
      role: "bot", kind: "text", from: { botId: bot.id, name: bot.name, color: bot.color },
      turnTerminal: true, turnId: "stock", text: "**Progress** Stock counted\n**Risk** Low supply\n**Next** Confirm quantities",
    });
    turn.finalize!("stock");
    const newcomer = store.createBot();
    const expanded = store.patchGroup(group.id, { memberIds: [bot.id, newcomer.id] })!;
    const { buildSystemPrompt } = await import("./system-prompt.ts");
    const prompt = (text: string) => buildSystemPrompt("Member", "", [{ id: "room-status", label: "Task status", text }]);
    const before = prompt(turn.text);
    const after = prompt(prepareMemberStatus(store, expanded, id).text);
    expect(after.text).toContain("Stock counted");
    expect(after.volatile).toContain("Stock counted");
    expect(before.volatile).not.toContain("Stock counted");
    expect(after.stable).toBe(before.stable);
    const cold = () => new Store(() => ({ instanceId: "claude", model: "m" }));
    for (const source of [store, cold()]) {
      expect(source.boundedActivePath(id, 24, 16_384)).toBeNull();
      expect(memberStatus(source, group, id)).toContain("Stock counted");
    }
    const selected = store.activeLeaf(id)!;
    store.branchMessage(id, anchor.id, "Other branch");
    for (let i = 0; i < 26; i++) ask();
    for (const source of [store, cold()]) expect(memberStatus(source, group, id)).not.toContain("Stock counted");
    expect(store.setActiveLeaf(id, selected)).toBe(selected);
    for (const source of [store, cold()]) expect(memberStatus(source, group, id)).toContain("Stock counted");
    for (let i = 0; i < 23; i++) ask();
    for (const source of [store, cold()]) expect(memberStatus(source, group, id)).toContain("Stock counted");
    ask();
    for (const source of [store, cold()]) expect(memberStatus(source, group, id)).not.toContain("Stock counted");
  });

  it("only reuses a verified Ken decision in the current branch until the owner revises it", async () => {
    const { store } = await freshStore();
    const { editKenBrief, prepareMemberStatus, memberStatus } = await import("./ken-room-status.ts");
    const bot = store.createBot();
    const group = store.createGroup("Workshop", [bot.id]);
    const id = group.threadId;
    const task = store.groupTaskByThread(group.id, id)!;
    const brief = editKenBrief(task, { at: 0, progress: "Trial", blocker: "", next: "Audit" });
    store.patchGroupTask(group.id, id, { kenBrief: brief });
    const turn = prepareMemberStatus(store, group, id, bot.id);
    const message = {
      role: "bot", kind: "text", from: { botId: bot.id, name: bot.name, color: bot.color },
      turnTerminal: true, turnId: "work", at: brief.at + 2,
      text: "**Progress** Check stock\n**Risk** Low supply\n**Next** Owner to verify",
    } as const;
    store.appendMessage(id, message);
    expect(prepareMemberStatus(store, group, id).finalize).toBeUndefined();
    turn.finalize!("work");
    expect(memberStatus(store, group, id)).toContain("Check stock");
    store.appendMessage(id, { ...message, kenDecision: "twin", text: "Ken\n" + message.text });
    expect(memberStatus(store, group, id)).not.toContain("Check stock");
    store.patchGroupTask(group.id, id, { kenBrief: editKenBrief(task, { ...brief, progress: "Changed" }) });
    store.appendMessage(id, { ...message, turnId: "outdated" });
    turn.finalize!("outdated");
    expect(store.messagesFor(id).at(-1)?.kenDecision).toBeUndefined();
  });

  it("gives a user-created channel one task while DMs stay single-threaded", async () => {
    const { store, UNTITLED_TASK } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const dm = store.createGroup("DM", [bot.id], true);

    expect(store.groupTasks(channel.id)).toEqual([
      expect.objectContaining({ threadId: channel.threadId, title: UNTITLED_TASK }),
    ]);
    expect(store.groupTasks(dm.id)).toEqual([]);
    expect(store.createGroupTask(dm.id)).toBeNull();
  });

  it("keeps transcripts, pins, and folders isolated while switching", async () => {
    const { store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const first = channel.threadId;
    store.appendMessage(first, { role: "user", kind: "text", text: "Plan launch" });
    store.titleGroupTaskFromFirstMessage(channel.id, "Plan launch", first);
    store.patchGroup(channel.id, { cwd: "/tmp/product" });
    expect(store.pinGroupCwd(channel.id, first)).toBe("/tmp/product");
    store.patchGroup(channel.id, { pinnedMessageId: "launch-pin" });

    const second = store.createGroupTask(channel.id)!;
    expect(second.threadId).not.toBe(first);
    expect(store.group(channel.id)).toMatchObject({ threadId: second.threadId });
    expect(store.group(channel.id)?.pinnedCwd).toBeUndefined();
    expect(store.group(channel.id)?.pinnedMessageId).toBeUndefined();
    expect(store.messagesFor(second.threadId)).toEqual([]);

    store.appendMessage(second.threadId, { role: "user", kind: "text", text: "Audit onboarding" });
    store.titleGroupTaskFromFirstMessage(channel.id, "Audit onboarding", second.threadId);
    store.patchGroup(channel.id, { pinnedMessageId: "audit-pin" });

    expect(store.switchGroupTask(channel.id, first)).toMatchObject({
      threadId: first,
      pinnedCwd: "/tmp/product",
      pinnedMessageId: "launch-pin",
    });
    expect(store.messagesFor(first).some((message) => message.text === "Plan launch")).toBe(true);
    expect(store.groupTaskByThread(channel.id, second.threadId)).toMatchObject({
      title: "Audit onboarding",
      pinnedMessageId: "audit-pin",
    });
    expect(store.groupByThread(second.threadId)?.id).toBe(channel.id);
  });

  it("renames and deletes tasks but never removes the final conversation", async () => {
    const { store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const first = channel.threadId;
    const second = store.createGroupTask(channel.id)!;
    store.appendMessage(second.threadId, { role: "user", kind: "text", text: "private branch" });

    expect(store.patchGroupTask(channel.id, second.threadId, { title: "  Research  " })?.title).toBe("Research");
    expect(store.deleteGroupTask(channel.id, second.threadId)).toMatchObject({ threadId: first });
    expect(store.messagesFor(second.threadId)).toEqual([]);
    expect(store.deleteGroupTask(channel.id, first)).toBeNull();
  });

  it("normalizes a supplied task title at the store boundary", async () => {
    const { store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const longTitle = "x".repeat(100);

    expect(store.createGroupTask(channel.id, `  ${longTitle}  `)?.title).toBe(longTitle.slice(0, 80));
  });

  it("can create a background task without changing the active conversation", async () => {
    const { store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const activeThreadId = channel.threadId;
    store.patchGroup(channel.id, { pinnedMessageId: "active-pin" });

    const background = store.createGroupTask(channel.id, "Daily team goal", false)!;

    expect(background.threadId).not.toBe(activeThreadId);
    expect(store.groupTaskByThread(channel.id, background.threadId)).toEqual(background);
    expect(store.group(channel.id)).toMatchObject({
      threadId: activeThreadId,
      pinnedMessageId: "active-pin",
    });
  });

  it("fails durable working goal cards after a process restart", async () => {
    const { store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const background = store.createGroupTask(channel.id, "Scheduled goal", false)!;
    const working = store.appendMessage(background.threadId, {
      role: "bot",
      kind: "goal.run",
      text: "Goal in progress",
      goalRun: {
        runId: "goal-working",
        goal: "Prepare the report",
        status: "working",
        coordinatorBotId: bot.id,
        coordinatorName: bot.name,
        turnCount: 2,
        maxTurns: 12,
        startedAt: 100,
      },
    });
    const settled = store.appendMessage(channel.threadId, {
      role: "bot",
      kind: "goal.run",
      text: "Goal completed",
      goalRun: {
        runId: "goal-complete",
        goal: "Ship the report",
        status: "completed",
        coordinatorBotId: bot.id,
        coordinatorName: bot.name,
        turnCount: 3,
        maxTurns: 12,
        startedAt: 50,
        finishedAt: 90,
      },
    });

    expect(store.reconcileInterruptedGroupGoals(undefined, "Restarted during this goal.", 200)).toBe(1);
    expect(store.messagesFor(background.threadId).find((message) => message.id === working.id)).toMatchObject({
      text: "Goal failed: Restarted during this goal.",
      goalRun: {
        status: "failed",
        detail: "Restarted during this goal.",
        turnCount: 2,
        finishedAt: 200,
      },
    });
    expect(store.messagesFor(channel.threadId).find((message) => message.id === settled.id)?.goalRun?.status)
      .toBe("completed");
  });

  it("keeps a longer turn limit on one conversation and reloads it", async () => {
    const { store, Store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const original = channel.threadId;
    const sibling = store.createGroupTask(channel.id)!;
    expect(store.patchGroupTask(channel.id, original, { turnTimeoutMinutes: 30 })?.turnTimeoutMinutes).toBe(30);
    expect(store.groupTaskByThread(channel.id, sibling.threadId)?.turnTimeoutMinutes).toBeUndefined();
    const dm = store.createGroup("DM", [bot.id], true);
    expect(store.patchGroup(dm.id, { turnTimeoutMinutes: 30 })?.turnTimeoutMinutes).toBe(30);

    const reloaded = new Store(() => ({ instanceId: "claude", model: "m" }));
    expect(reloaded.groupTaskByThread(channel.id, original)?.turnTimeoutMinutes).toBe(30);
    expect(reloaded.groupTaskByThread(channel.id, sibling.threadId)?.turnTimeoutMinutes).toBeUndefined();
    expect(reloaded.group(dm.id)?.turnTimeoutMinutes).toBe(30);
    expect(reloaded.patchGroupTask(channel.id, original, { turnTimeoutMinutes: null })?.turnTimeoutMinutes).toBeUndefined();
    expect(reloaded.patchGroup(dm.id, { turnTimeoutMinutes: null })?.turnTimeoutMinutes).toBeUndefined();
  });

  it("archives a channel thread, keeps it on reload, and unarchives it", async () => {
    const { store, Store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const original = channel.threadId;
    const sibling = store.createGroupTask(channel.id)!;
    expect(store.patchGroupTask(channel.id, sibling.threadId, { archivedAt: 1234 })?.archivedAt).toBe(1234);
    expect(store.groupTaskByThread(channel.id, original)?.archivedAt).toBeUndefined();

    const reloaded = new Store(() => ({ instanceId: "claude", model: "m" }));
    expect(reloaded.groupTaskByThread(channel.id, sibling.threadId)?.archivedAt).toBe(1234);
    expect(reloaded.patchGroupTask(channel.id, sibling.threadId, { archivedAt: null })).not.toHaveProperty("archivedAt");
  });

  it("adopts a legacy channel thread without losing its folder or pin", async () => {
    const { store, Store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Legacy", [bot.id]);
    store.appendMessage(channel.threadId, { role: "user", kind: "text", text: "Prepare the report" });
    const legacy = store.group(channel.id)!;
    delete legacy.tasks;
    legacy.pinnedCwd = "/tmp/legacy";
    legacy.pinnedMessageId = "legacy-pin";
    store.patchGroup(channel.id, { name: "Legacy saved" });

    const reloaded = new Store(() => ({ instanceId: "claude", model: "m" }));
    expect(reloaded.groupTasks(channel.id)).toEqual([
      expect.objectContaining({
        threadId: channel.threadId,
        title: "Prepare the report",
        pinnedCwd: "/tmp/legacy",
        pinnedMessageId: "legacy-pin",
      }),
    ]);
  });

  it("deleteGroupTasks removes several tasks in one pass with one group event", async () => {
    const { store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const first = channel.threadId;
    const b = store.createGroupTask(channel.id)!;
    const c = store.createGroupTask(channel.id)!;
    const d = store.createGroupTask(channel.id)!;
    for (const t of [b, c]) store.appendMessage(t.threadId, { role: "user", kind: "text", text: "x" });
    const events: Array<{ type: string; threadId?: string }> = [];
    store.onChange((change) => events.push(change as { type: string; threadId?: string }));

    const result = store.deleteGroupTasks(channel.id, [b.threadId, c.threadId, c.threadId, "nope"])!;

    expect(result.deleted).toEqual([b.threadId, c.threadId]);
    expect(result.missing).toEqual(["nope"]);
    expect(store.groupTasks(channel.id).map((t) => t.threadId)).toEqual([d.threadId, first]);
    expect(store.messagesFor(b.threadId)).toEqual([]);
    expect(store.group(channel.id)!.threadId).toBe(d.threadId);
    expect(events.filter((e) => e.type === "group")).toHaveLength(1);
    expect(events.filter((e) => e.type === "thread.deleted").map((e) => e.threadId)).toEqual([b.threadId, c.threadId]);
  });

  it("deleteGroupTasks moves the active conversation to a survivor and refuses to delete every task", async () => {
    const { store } = await freshStore();
    const bot = store.createBot();
    const channel = store.createGroup("Product", [bot.id]);
    const first = channel.threadId;
    const second = store.createGroupTask(channel.id)!;
    expect(store.group(channel.id)!.threadId).toBe(second.threadId);

    expect(store.deleteGroupTasks(channel.id, [first, second.threadId])).toBeNull();
    expect(store.groupTasks(channel.id)).toHaveLength(2);

    const result = store.deleteGroupTasks(channel.id, [second.threadId])!;
    expect(result.deleted).toEqual([second.threadId]);
    expect(store.group(channel.id)!.threadId).toBe(first);
  });

  it("deleteGroupTasks ignores direct-message groups and unknown groups", async () => {
    const { store } = await freshStore();
    const bot = store.createBot();
    const dm = store.createGroup("DM", [bot.id], true);
    expect(store.deleteGroupTasks(dm.id, [dm.threadId])).toBeNull();
    expect(store.deleteGroupTasks("no-such-group", ["a"])).toBeNull();
  });
});
