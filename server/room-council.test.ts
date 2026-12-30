import { expect, it, vi } from "vitest";
import { hasSharedCouncilCap, invokeRoomCouncil } from "./host/room-council.ts";
import { boardPatch, boardState, councilRequest, councilSeat, runCouncil, seats } from "./room-council.ts";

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
