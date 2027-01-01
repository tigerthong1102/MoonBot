import { expect, it, vi } from "vitest";
import { hasSharedCouncilCap, invokeRoomCouncil } from "./host/room-council.ts";
import { boardPatch, boardState, councilRequest, councilSeat, runCouncil, seats, watchBoard } from "./room-council.ts";

vi.mock("./model-manifest/manifest.ts", () => ({ currentPrices: () => ({ prices: {}, aliases: new Map() }) }));
vi.mock("./agents-turn.ts", () => ({ directTurnKind: vi.fn() }));

it("requires an explicit chair with two CEOs and excludes the other CEO from both rounds", async () => {
  const calls: string[] = [];
  const member = (id: string, seat: "Ken" | "Claude" | "Grok") => ({
    id, seat, model: id, ceo: seat === "Ken", title: seat === "Ken" ? "CEO" : "",
    ask: async () => { calls.push(id); return "Assess"; },
  });
  const members = [member("a", "Ken"), member("b", "Ken"), member("c", "Claude"), member("d", "Grok")];
  const ask = (chairId?: string) => runCouncil({ members, board: true, critique: true, question: "Approve?",
    signal: new AbortController().signal, post: () => {}, notice: () => {}, chairId });
  expect(boardState(members, undefined, x => x)).toBe("setup");
  expect(boardState(members, "b", x => x)).toBe("ready");
  expect(boardState(members, "b", x => x.id === "b" ? undefined : x)).toBe("setup");
  await ask();
  expect(calls).toEqual([]);
  await ask("b");
  expect(calls).toEqual(["c", "d", "c", "d", "b"]);
  calls.length = 0;
  members[2]!.model = "vendor/B";
  expect(boardState(members, "b", x => x)).toBe("setup");
  await ask("b");
  expect(calls).toEqual([]);
  await ask("a");
  expect(calls).toEqual(["c", "d", "c", "d", "a"]);
});

it("requires all three distinct seats before spending anything and rejects unsupported agent drivers", async () => {
  expect(councilSeat("grok-acp", "grok-agent")).toBeUndefined();
  expect(councilRequest("/councillor heckles")).toBeNull();
  const notices: string[] = [];
  await runCouncil({ question: "Why?", critique: false, members: [], signal: new AbortController().signal, post: () => { throw Error(); }, notice: x => notices.push(x) });
  expect(notices[0]).toContain("Claude, GPT, Grok");
});

it("keeps a missing ballot out of the chair’s evidence and preserves minority opinions", async () => {
  let summary = "";
  const members = seats.map(seat => ({ seat, model: seat, id: seat, ask: async (prompt: string) => {
    if (seat === "Grok") throw Error("disconnected");
    if (prompt.includes("Chair this council")) summary = prompt;
    return seat === "GPT" ? "hold" : "launch";
  } }));
  const errors: string[] = [];
  await runCouncil({ question: "Launch?", critique: false, members, signal: new AbortController().signal, post: () => {}, notice: x => errors.push(x) });
  expect(errors).toHaveLength(1);
  expect(summary).toContain("disagreement");
  expect(summary).toContain('"text":"hold"');
  expect(summary).toContain('"text":"launch"');
  expect(summary).not.toContain('"seat":"Grok"');
});

it("requires an explicit board and an independent quorum before Ken can decide", async () => {
  expect(councilRequest("Board advice")).toBeNull();
  expect(councilRequest("/council Budget")).toEqual({ question: "Budget", critique: false });
  expect(councilRequest("/council --critique Budget")).toEqual({ question: "Budget", critique: true });
  expect(councilRequest("/council --board Budget")).toEqual({ question: "Budget", critique: true, board: true });
  const pitches: string[] = [], votes: string[] = [], notices: string[] = [];
  const peer = (seat: typeof seats[number], id: string) => ({ seat, id, model: id, ask: async (prompt: string) => {
    pitches.push(prompt);
    if (prompt.includes("Critique the arguments") && seat === "Claude") throw Error("Offline");
    return "Hold";
  } });
  const head = { ...peer("GPT", "ken"), ceo: true, ask: async () => { votes.push("CEO"); return "Decision"; } };
  const input = { question: "Change process?", board: true, critique: true, signal: new AbortController().signal,
    post: () => {}, notice: (message: string) => notices.push(message) };
  await runCouncil({ ...input, members: [head, peer("Claude","a"), peer("Claude","b")] });
  expect(pitches).toEqual([]);
  await runCouncil({ ...input, members: [head, peer("Claude","a"), peer("Grok","b")] });
  expect(pitches).toHaveLength(4);
  expect(votes).toEqual([]);
  expect(notices.at(-1)).toContain("At least two");
});

it("uses distinct models from one family only for a saved board and keeps ballot attribution separate", async () => {
  const posts: string[] = [], notices: string[] = [], prompts: string[] = [];
  const members = ["gpt-chief", "gpt-a", "gpt-b"].map((model, i) => ({
    id: String(i), title: i ? "" : "CEO", model, ceo: i === 0, seat: i ? "GPT" as const : "Ken" as const,
    ask: async (prompt: string) => { prompts.push(prompt); return model; },
  }));
  const ids = members.map(m => m.id);
  const patch = () => boardPatch({ kenBoardIds: ids, expectedKenBoardIds: [], expectedMemberIds: ids },
    { memberIds: ids }, ids, id => members[Number(id)]);
  expect(boardState(members, "0", x => x)).toBe("setup");
  expect(boardState(members, "0", x => x, true)).toBe("ready");
  const run = () => runCouncil({ board: true, selectedCount: 3, critique: true, question: "Reallocate?",
    members, signal: new AbortController().signal, post: m => posts.push(m.model), notice: n => notices.push(n) });
  expect(patch()).toEqual({ kenBoardIds: ids });
  await run();
  expect(posts).toEqual(["gpt-a", "gpt-b", "gpt-a", "gpt-b", "gpt-chief"]);
  expect(prompts[2]).toContain("You are GPT · gpt-a.");
  expect(prompts[3]).toContain("You are GPT · gpt-b.");
  members[2]!.model = "vendor/GPT-A";
  expect(patch).toThrow();
  expect(boardState(members, "0", x => x, true)).toBe("setup");
  await run();
  members.pop();
  await run();
  expect(notices).toHaveLength(2);
  expect(prompts).toHaveLength(5);
});

it("applies effective shared limits only when they cover a person waiting for a council", () => {
  const saved = { stops: "everything" as const, server: { dailyTokens: 20 } };
  expect(hasSharedCouncilCap(saved, undefined, {})).toBe(true);
  expect(hasSharedCouncilCap(saved, undefined, { OMB_USAGE_CAP_STOPS: "unattended" })).toBe(false);
  expect(hasSharedCouncilCap(saved, undefined, { OMB_USAGE_CAP_DAILY_TOKENS: "0" })).toBe(false);
  expect(hasSharedCouncilCap(undefined, undefined, { OMB_USAGE_CAP_STOPS: "everything", OMB_USAGE_CAP_MONTHLY_USD: "1" })).toBe(true);
  expect(hasSharedCouncilCap({ server: saved.server }, 0, {})).toBe(false);
  expect(hasSharedCouncilCap({ stops: "everything", bots: { a: saved.server } }, 0, {})).toBe(false);
  expect(hasSharedCouncilCap({ stops: "unattended" }, 10, {})).toBe(true);
});

it("checks the first delayed receipt before starting more interactive seats without a run cap", async () => {
  type Input = Parameters<typeof invokeRoomCouncil>[0];
  const members = seats.map(id => ({ id, name: id })) as unknown as Input["members"];
  const room = { id: "room", name: "Room" };
  const history = vi.fn(() => []);
  const store = {
    groupByThread: () => room, group: () => room, groupTaskByThread: () => ({}),
    boundedActivePath: history, roomPulse: () => undefined, appendMessage: () => {},
  } as unknown as Input["store"];
  const instance = { driverKind: "openai-compat", instanceId: "fixture" } as NonNullable<ReturnType<Input["eligible"]>>["instance"];
  const server = { dailyTokens: 20 };
  let started = 0, booked = 0;
  await invokeRoomCouncil({
    store, members, threadId: "thread", messageId: "question", signal: new AbortController().signal, botIds: new Set(),
    question: { question: "Check", critique: true }, cap: () => undefined, prices: () => null,
    sharedCap: hasSharedCouncilCap({ stops: "everything", server }, undefined, {}),
    checkBudget() { if (booked >= server.dailyTokens) throw new Error("Daily cap reached"); },
    book(row) { booked += row.input + row.output; }, refreshUsage: async () => {},
    eligible(id) {
      const seat = seats.find(s => s === id)!;
      return { bot: members.find(m => m.id === id)!, seat, model: id, instance, async call(_prompt, options) {
        started++;
        await new Promise<void>(resolve => setImmediate(resolve));
        options?.onUsage?.({ model: id, input: 12, output: 8, costUsd: 0.01 });
        return "Checked";
      } };
    },
  });
  expect(started).toBe(1);
  expect(booked).toBe(20);
  expect(history).toHaveBeenCalledTimes(1);
});

it.each([true, false])("waits for receipts only for a metered council (serialize=%s)", async serialize => {
  let active = 0, peak = 0;
  const members = seats.map(seat => ({ id: seat, model: seat, seat, ask: async () => {
    peak = Math.max(peak, ++active);
    await new Promise<void>(resolve => setImmediate(resolve));
    active--;
    return "Checked";
  } }));
  const phases: string[] = [];
  await runCouncil({ members, serialize, question: "Check", signal: new AbortController().signal, critique: true,
    post: (_, phase) => { phases.push(phase); }, notice: () => {} });
  expect(peak).toBe(serialize ? 1 : 3);
  expect(phases).toEqual(["answer", "answer", "answer", "critique", "critique", "critique", "summary"]);
});

it("drops queued calls when the owner cancels", async () => {
  const controller = new AbortController();
  let started = 0;
  const members = seats.map(seat => ({ id: seat, model: seat, seat, ask: async () => {
    started++;
    controller.abort();
    return "Cancelled";
  } }));
  await runCouncil({ members, serialize: true, question: "Check", signal: controller.signal, critique: true,
    post: () => { throw Error("Unexpected post"); }, notice: () => {} });
  expect(started).toBe(1);
});

it("does not apply a seat or duty to a model changed on a second device during save", () => {
  const ids = ["ken", "risk", "finance"];
  const expected = ids.map(id => [id, "provider", id]);
  const patch = (models: unknown) => boardPatch({
    kenBoardIds: ids, expectedMemberIds: ids, expectedKenBoardIds: [], expectedKenBoardModels: models,
    kenBoardTasks: { risk: "Check risk" },
  }, { memberIds: ids }, ids, id => ({
    seat: id === "ken" ? "Ken" : "GPT", model: id, bot: { modelSelection: { instanceId: "provider", model: id } },
  }));
  expect(patch(expected).kenBoardIds).toEqual(ids);
  for (const row of [["risk", "provider", "changed"], ["risk", "different", "risk"], ["other", "provider", "risk"]]) {
    expect(() => patch([expected[0], row, expected[2]])).toThrow(/models changed/);
  }
  expect(() => patch([])).toThrow(/models changed/);
});

it("saves assignments for current directors only and checks competing edits independently of roster changes", () => {
  const ids = ["ken", "a", "b", "c", "d", "e"];
  const room = { memberIds: ids, kenBoardIds: ids, kenBoardTasks: { a: "Reconcile cash", b: "Test capacity" } };
  const patch = (tasks: unknown, before: unknown = room.kenBoardTasks) => boardPatch({
    kenBoardIds: ids, expectedKenBoardIds: ids, expectedMemberIds: ids, kenBoardTasks: tasks, expectedKenBoardTasks: before,
  }, room, ids, id => ({ seat: id === "ken" ? "Ken" : "GPT", model: "model-" + id }));
  expect(patch({ c: "  Test churn  " }, { b: "Test capacity", a: "Reconcile cash" })).toEqual({
    kenBoardIds: ids, kenBoardTasks: { c: "Test churn" },
  });
  expect(patch({})).toEqual({ kenBoardIds: ids, kenBoardTasks: {} });
  for (const bad of [{ ken: "Decide" }, { other: "Read" }, { a: " " }, { c: "x".repeat(501) }, { c: 4 }, [], undefined]) {
    expect(() => patch(bad)).toThrow();
  }
  expect(() => patch({ a: "Do this" }, { a: "old" })).toThrow(/changed/);
});

it.each([4, 7, 19])("uses every one of %i explicit directors with scoped instructions and bounded peer ballots", async n => {
  let inflight = 0, peak = 0;
  const notes: string[] = [];
  const prompts: string[][] = Array.from({ length: n + 1 }, () => []);
  const members = prompts.map((log, i) => ({
    id: String(i), ceo: i === 0, seat: i ? "GPT" as const : "Ken" as const, model: "model-" + i,
    task: i && i < n ? "audit-" + i + "-cohort" : undefined,
    ask: async (prompt: string) => {
      log.push(prompt);
      peak = Math.max(peak, ++inflight);
      await Promise.resolve();
      inflight--;
      return "ballot-" + i + "-record";
    },
  }));
  const ids = members.map(m => m.id);
  expect(boardPatch({ kenBoardIds: ids, expectedKenBoardIds: [], expectedMemberIds: ids },
    { memberIds: ids }, ids, id => members[Number(id)])).toEqual({ kenBoardIds: ids });
  await runCouncil({ board: true, members, selectedCount: ids.length, question: "Review growth", critique: true,
    signal: new AbortController().signal, post: () => {}, notice: text => notes.push(text) });
  expect(peak).toBe(3);
  expect(notes).toEqual([]);
  expect(prompts.flat()).toHaveLength(2 * n + 1);
  const [summary] = prompts[0]!;
  expect(summary).toContain("Chair this council");
  for (let i = 1; i <= n; i++) {
    const [first, second] = prompts[i]!;
    expect(first).not.toMatch(/ballot-\d+-record|undefined/);
    const task = members[i]!.task;
    for (const prompt of [first!, second!]) {
      expect(prompt.match(/audit-\d+-cohort/g) ?? []).toEqual(task ? [task] : []);
    }
    expect(second!.match(/ballot-\d+-record/g)).toHaveLength(3);
    expect(summary).toContain("ballot-" + i + "-record");
    if (task) expect(summary).toContain(task);
  }
});

it("refuses stale models before billing and ignores an equivalent change in assignment ordering", async () => {
  const room = { memberIds: ["ken", "a", "b"], kenBoardIds: ["ken", "a", "b"], kenBoardTasks: { a: "Cash", b: "Changes" } };
  const selection = { instanceId: "private", model: "old" };
  const current = watchBoard(() => room, () => selection);
  room.kenBoardTasks = { b: "Changes", a: "Cash" };
  expect(current()).toBe(true);
  selection.model = "new";
  const ask = vi.fn(async () => "Reply");
  const members = room.memberIds.map(id => ({ seat: id === "ken" ? "Ken" as const : "GPT" as const,
    model: id, id, ceo: id === "ken", ask }));
  const notices: string[] = [];
  await runCouncil({ members, boardCurrent: current, board: true, selectedCount: 3, critique: true,
    signal: new AbortController().signal, question: "Propose?", post: vi.fn(), notice: msg => notices.push(msg) });
  expect(ask).not.toHaveBeenCalled();
  expect(notices).toEqual(["AI Council settings changed. Review the current settings before asking again."]);
});

it("flags truncated evidence and keeps closing dissent for both peers and Ken", async () => {
  const prompts: string[] = [];
  const members = ["ken", "a", "b", "c"].map(id => ({
    seat: id === "ken" ? "Ken" as const : "GPT" as const, model: id, id, ceo: id === "ken",
    ask: async (prompt: string) => {
      prompts.push(prompt);
      return id === "b" && !prompt.includes("Critique the arguments") ? "x".repeat(12500) + " Oppose purchase" : "N/A – missing receipt";
    },
  }));
  await runCouncil({ members, board: true, selectedCount: 4, critique: true,
    signal: new AbortController().signal, question: "Approve?", post: vi.fn(), notice: vi.fn() });
  expect(prompts).toHaveLength(7);
  for (const prompt of prompts.slice(3)) {
    expect(prompt).toContain("Oppose purchase");
    expect(prompt).toContain('"truncated":true');
  }
  expect(prompts.at(-1)).toContain("defer conclusions requiring omitted text");
});

it.each(["...", "N/A", "n / a.", "**N/A**", "N.A.", "(n/a)"])("marks a missing critique as partial advice and never counts %s as a ballot", async placeholder => {
  const prompts: string[] = [];
  const members = ["ken", "a", "b", "c", "d"].map(id => ({
    seat: id === "ken" ? "Ken" as const : "GPT" as const, model: id, id, ceo: id === "ken",
    ask: async (prompt: string) => {
      prompts.push(prompt);
      if (id === "d" || (id === "c" && prompt.includes("Critique the arguments"))) return placeholder;
      return "Check the invoice";
    },
  }));
  await runCouncil({ members, board: true, selectedCount: 5, critique: true,
    signal: new AbortController().signal, question: "Approve?", post: vi.fn(), notice: vi.fn() });
  expect(prompts).toHaveLength(8);
  expect(prompts.at(-1)).toContain("Partial review only");
  expect(prompts.at(-1)).toContain('"missingCritiques":["GPT · c","GPT · d"]');
});
