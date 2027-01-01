// A limit-reset automation from chat: the bot's create_trigger, the request service's card and Undo, and the stopped
// turn's "Continue when your limit resets" route, which creates it in that same conversation.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { callTool, type ToolCallContext } from "./drivers/agents-call.ts";
import { LimitResetClock } from "./limit-resets.ts";
import { parseOpenCodeUsage } from "./plan-usage.ts";
import { RoutineRequestService, type RoutineRequestMessage, type RoutineRequestOptionCard, type RoutineRequestStore } from "./routine-requests.ts";
import { loadSchedule, savedContinuationReset } from "./routine-schedules.ts";
import { RoutineManager } from "./routines.ts";
import { continueAfterReset, continueInstructions, createLimitResetRoutes, pickUpInstructions } from "./routes/limit-resets.ts";
import { PASS, type RouteContext } from "./routes/table.ts";

const NOW = Date.parse("2026-10-19T10:00:00Z");
const HOUR = 3_600_000;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

class MemoryStore implements RoutineRequestStore {
  readonly threads = new Map<string, RoutineRequestMessage[]>();
  private sequence = 0;
  messagesFor(threadId: string) { return this.threads.get(threadId) ?? []; }
  appendMessage(threadId: string, message: { card: RoutineRequestOptionCard }) {
    const stored = { id: `message-${++this.sequence}`, card: message.card };
    this.threads.set(threadId, [...this.messagesFor(threadId), stored]);
    return stored;
  }
  patchMessage(threadId: string, messageId: string, patch: { card: RoutineRequestOptionCard }) {
    const message = this.messagesFor(threadId).find((candidate) => candidate.id === messageId);
    if (message) message.card = patch.card;
    return message ?? null;
  }
}

function harness(reset: number | null = NOW + 2 * HOUR, clock = new LimitResetClock({ accounts: () => [], now: () => NOW }), now = () => NOW) {
  const dir = mkdtempSync(join(tmpdir(), "omb-limit-requests-"));
  dirs.push(dir);
  if (reset !== null) clock.noteRefusal("claude", reset);
  const open = (activeClock = clock) => new RoutineManager({
    file: join(dir, "routines.json"), now, botState: () => "ready", createTask: () => null, startTurn: async () => {},
    limitResetAt: activeClock.resetAt.bind(activeClock), limitResetWindows: activeClock.continuationWindows.bind(activeClock),
  });
  const routines = open();
  const store = new MemoryStore();
  const service = new RoutineRequestService({
    store, routines, now, timeZone: () => "UTC",
    engines: { name: (engine) => engine === "claude" ? "Claude" : engine, resetAt: clock.resetAt.bind(clock), botEngine: () => "claude" },
  });
  return { clock, routines, store, service, open };
}

describe("create_trigger when=limit_reset", () => {
  function tool() {
    const calls: Array<{ path: string; body?: any }> = [];
    const client = {
      api: async () => ({}),
      apiResponse: async (path: string, init: RequestInit) => {
        calls.push({ path, body: JSON.parse(String(init.body)) });
        return { ok: true, status: 201, body: { resultId: "r-1", summary: "When Claude's usage limit resets" } };
      },
    };
    return { calls, context: { botId: "scout", threadId: "thread-1", externalRuntime: false, sharedComputers: false, client } as unknown as ToolCallContext };
  }

  it("sends a limit-reset schedule for the bot's own engine unless it names one", async () => {
    const { calls, context } = tool();
    const result = await callTool("create_trigger", { when: "limit_reset", name: "Finish the report", instructions: "Finish the report." }, context);
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("for when the limit resets (trigger id r-1). It applied at once");
    expect(calls[0]).toEqual({ path: "/api/internal/trigger-requests", body: {
      fromBotId: "scout", fromThreadId: "thread-1", action: "create", kind: "schedule",
      routine: { name: "Finish the report", instructions: "Finish the report.", schedule: { type: "limit_reset", repeat: "once" } },
    } });
    await callTool("create_trigger", { when: "limit_reset", name: "Each", instructions: "Do it.", engine: "codex", repeat: "every_reset" }, context);
    expect(calls[1]!.body.routine.schedule).toEqual({ type: "limit_reset", engine: "codex", repeat: "every_reset" });
  });

  it("refuses what a limit reset cannot take, and limit fields on other kinds, before anything is sent", async () => {
    const { calls, context } = tool();
    expect((await callTool("create_trigger", { when: "limit_reset", name: "A", instructions: "B", schedule: { type: "daily", time: "09:00" } }, context)).text)
      .toContain("takes no schedule");
    expect((await callTool("create_trigger", { when: "limit_reset", name: "A", instructions: "B", repeat: "hourly" }, context)).text).toContain("repeat must be");
    expect((await callTool("create_trigger", { when: "schedule", name: "A", instructions: "B", engine: "claude", schedule: { type: "daily", time: "09:00" } }, context)).text)
      .toBe("engine applies only to when=limit_reset.");
    expect(calls).toEqual([]);
  });

  it("accepts a limit-reset schedule in manage_trigger's changes", async () => {
    const { calls, context } = tool();
    await callTool("manage_trigger", { trigger_id: "r-1", action: "update", changes: { schedule: { type: "limit_reset", engine: "claude" } } }, context);
    expect(calls[0]!.body.changes).toEqual({ schedule: { type: "limit_reset", engine: "claude", repeat: "once" } });
  });
});

describe("the request service", () => {
  it("applies a limit-reset create on the bot's engine with the derived time, in words on its card", async () => {
    const { routines, store, service } = harness();
    const result = await service.submit({ botId: "scout", threadId: "thread-1", proposal: { action: "create", routine: {
      name: "Finish the report", instructions: "Finish the report.", schedule: { type: "limit_reset" },
    } } });
    const routine = routines.listRoutines()[0]!;
    expect(routine).toMatchObject({ sourceThreadId: "thread-1", nextRunAt: NOW + 2 * HOUR + 60_000, schedule: { type: "limit_reset", engine: "claude", repeat: "once" } });
    expect(result.detail).toContain("Schedule: When Claude's usage limit resets");
    expect(result.detail).toContain("Next run: Oct 19, 2026, 12:01 PM");
    expect(result.detail).toContain("continue in this conversation");
    const card = store.messagesFor("thread-1")[0]!.card!;
    expect(card).toMatchObject({ autoApplied: true, answered: "allow" });
    expect(card.routineRequest!.undo!.schedule).toEqual({ type: "limit_reset", engine: "claude", repeat: "once" });
    expect(service.undo({ botId: "scout", threadId: "thread-1", requestId: card.requestId! })).toMatchObject({ state: "undone" });
    expect(routines.listRoutines()).toEqual([]);
  });

  it("says plainly when the reset time is not known yet", async () => {
    const { service } = harness(null);
    const result = await service.submit({ botId: "scout", threadId: "thread-1", proposal: { action: "create", routine: {
      name: "Later", instructions: "Do the rest.", schedule: { type: "limit_reset", engine: "claude", repeat: "every_reset" },
    } } });
    expect(result.detail).toContain("Schedule: Each time Claude's usage limit resets");
    expect(result.detail).toContain("Next run: When that limit resets (the time is not known yet)");
  });

  it("refuses the same automation twice, and resumes one whose time is not known", async () => {
    const { routines, service } = harness(null);
    const proposal = { action: "create", routine: { name: "A", instructions: "Do it.", schedule: { type: "limit_reset", engine: "claude" } } } as const;
    await service.submit({ botId: "scout", threadId: "thread-1", proposal });
    await expect(service.submit({ botId: "scout", threadId: "thread-1", proposal })).rejects.toThrow(/already exists/);
    const id = routines.listRoutines()[0]!.id;
    await service.submit({ botId: "scout", threadId: "thread-1", proposal: { action: "pause", routineId: id } });
    await expect(service.submit({ botId: "scout", threadId: "thread-1", proposal: { action: "resume", routineId: id } })).resolves.toMatchObject({ state: "applied" });
  });
});

describe("the limit-reset routes", () => {
  function routes(reset: number | null = NOW + 2 * HOUR, clock?: LimitResetClock,
    botModel = (_botId: string) => ({ instanceId: "claude", model: "claude" }), threadSelection = botModel, now = () => NOW) {
    const h = harness(reset, clock, now);
    const created = vi.fn();
    const handler = createLimitResetRoutes({
      clock: clock ?? h.clock, now, routines: h.routines, requests: h.service, engineName: (engine) => engine === "claude" ? "Claude" : engine,
      threadTitle: (botId, threadId) => botId === "scout" && threadId === "thread-1" ? "Quarterly report" : null,
      threadSelection, routineSelection: (routine) => routine.modelSelection ?? botModel(routine.botId), created,
    });
    const call = async (method: string, path: string, body?: unknown) => {
      let status = 0, payload: any;
      const ctx = {
        req: {}, res: { setHeader: () => {} }, url: new URL(`http://x${path}`), path: path.split("?")[0], method, auth: { kind: "loopback", scopes: [] },
        json: (_res: unknown, code: number, value: unknown) => { status = code; payload = value; },
        readBody: async () => body ?? null,
      } as unknown as RouteContext;
      const out = await handler(ctx);
      return out === PASS ? null : { status, body: payload };
    };
    return { ...h, call, created };
  }

  it("waits for one shared refresh on first open after the paired device has been idle", async () => {
    let now = NOW;
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    const loadUsage = vi.fn(async () => {
      await pending;
      return { fetchedAt: new Date(now).toISOString(), providers: [] };
    });
    const clock = new LimitResetClock({
      accounts: () => [{ id: "codex", name: "Codex", driver: "codex", environment: {} }],
      now: () => now, loadUsage,
    });
    clock.noteUsage({ fetchedAt: new Date(now).toISOString(), providers: [] });
    expect(clock.report().checkedAt).toBe(NOW);
    now += 7 * 60_000;
    const { call } = routes(null, clock);
    const responses = [call("GET", "/api/limit-resets"), call("GET", "/api/limit-resets")];
    resume();
    for (const response of responses) expect(await response).toMatchObject({ status: 200, body: { checkedAt: now } });
    expect(loadUsage).toHaveBeenCalledTimes(1);
  });

  it("bypasses the five-minute cache only for a manual check", async () => {
    const { call, clock } = routes(null);
    const refresh = vi.spyOn(clock, "refresh");
    await call("GET", "/api/limit-resets");
    await call("GET", "/api/limit-resets");
    expect(refresh.mock.calls).toEqual([[false]]);
    await call("GET", "/api/limit-resets?refresh=1");
    expect(refresh.mock.calls).toEqual([[false], [true]]);
  });

  it("Try again now ends the engine's hold and answers with the limits as they are now (emails 1a1c2500, 1a1c136d)", async () => {
    const { call, clock } = routes();
    clock.noteRefusal("claude", NOW + 5 * HOUR);
    expect(clock.blockedUntil("claude")).not.toBeNull();
    const response = await call("POST", "/api/limit-resets/release", { engine: "claude" });
    expect(response).toMatchObject({ status: 200, body: { engines: expect.any(Array) } });
    expect(clock.blockedUntil("claude")).toBeNull();
    expect(await call("POST", "/api/limit-resets/release", {})).toMatchObject({ status: 400 });
  });

  it("Continue creates a one-time limit-reset automation in that same conversation, told the turn hit the limit", async () => {
    const { call, routines, store, created } = routes();
    const response = await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: "thread-1" });
    expect(response!.status).toBe(201);
    const routine = routines.listRoutines()[0]!;
    expect(response!.body.routine.id).toBe(routine.id);
    expect(routine).toMatchObject({
      name: "Continue “Quarterly report”", sourceThreadId: "thread-1", nextRunAt: NOW + 2 * HOUR + 60_000,
      schedule: { type: "limit_reset", engine: "claude", repeat: "once" },
    });
    expect(routine.prompt).toBe(continueInstructions("Quarterly report", "Claude"));
    expect(routine.prompt).toContain("cut off because Claude's usage limit was reached");
    expect(store.messagesFor("thread-1")[0]!.card).toMatchObject({ autoApplied: true });
    expect(created).toHaveBeenCalledWith(routine.id, expect.anything());
    const again = await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: "thread-1" });
    expect(again).toMatchObject({ status: 200, body: { routine: { id: routine.id } } });
    expect(routines.listRoutines()).toHaveLength(1);
  });

  const openCodeClock = (now = () => NOW) => new LimitResetClock({ accounts: () => [{ id: "go", name: "OpenCode", driver: "opencode", environment: {} }], now });
  const reportGo = (clock: LimitResetClock, until: number | null, ok = true, percent = 100) => clock.noteUsage({ fetchedAt: new Date(NOW).toISOString(), providers: [{
    id: "go", name: "OpenCode", driver: "opencode", ok, error: ok ? null : "offline",
    ...parseOpenCodeUsage({ usage: { monthly: { percent, resetsAt: until === null ? null : new Date(until).toISOString() } } }),
  }] });

  it.each([
    { model: "opencode/big-pickle", other: "opencode-go/kimi-k2", zen: true },
    { model: "typed::opencode-go/kimi-k2", other: "opencode/big-pickle", zen: false },
  ])("Continue follows the stopped thread's $model reset across restart and retiming", async ({ model, other, zen }) => {
    const clock = openCodeClock();
    const month = NOW + 20 * 24 * HOUR;
    reportGo(clock, month);
    clock.noteRefusal("go", NOW + 2 * HOUR);
    const { call, routines, store, open } = routes(null, clock, () => ({ instanceId: "go", model: other }), () => ({ instanceId: "go", model }));
    const response = await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: "thread-1", model: other, resetModel: other });
    const next = (zen ? NOW + 2 * HOUR : month) + 60_000;
    expect(response).toMatchObject({ status: 201, body: { routine: { nextRunAt: next, schedule: { resetModel: model, at: next } } } });
    expect(store.messagesFor("thread-1")[0]?.card?.subtitle).toContain(zen ? "Oct 19, 2026, 12:01 PM" : "Nov 8, 2026, 10:01 AM");
    routines.close();
    const restored = open();
    try {
      expect(restored.listRoutines()[0]).toMatchObject({ schedule: { resetModel: model }, nextRunAt: next });
      clock.noteRefusal("go", NOW + 3 * HOUR);
      reportGo(clock, month + 24 * HOUR);
      expect(restored.retimeLimitResets()).toBe(1);
      const retimed = (zen ? NOW + 3 * HOUR : month + 24 * HOUR) + 60_000;
      expect(restored.listRoutines()[0]?.nextRunAt).toBe(retimed);
      const saved = restored.update(restored.listRoutines()[0]!.id, { schedule: { type: "limit_reset", engine: "go", repeat: "once" } });
      expect(saved).toMatchObject({ nextRunAt: retimed, schedule: { resetModel: model } });
    } finally {
      restored.close();
      clock.stop();
    }
  });

  it("does not promise a consumed reset when resuming the stopped thread", async () => {
    const { routines, service, call, clock } = routes();
    try {
      const who = { botId: "scout", threadId: "thread-1" };
      await call("POST", "/api/limit-resets/continue", who);
      const routineId = routines.listRoutines()[0]!.id;
      await service.submit({ ...who, proposal: { action: "pause", routineId } });
      vi.spyOn(routines, "lastScheduledFor").mockReturnValue(NOW + 2 * HOUR + 60_000);
      const resume = await service.submit({ ...who, proposal: { action: "resume", routineId } });
      expect(resume.detail).toContain("Next run: When that limit resets (the time is not known yet)");
      expect(routines.listRoutines()[0]?.nextRunAt).toBeNull();
    } finally {
      routines.close();
      clock.stop();
    }
  });

  it("never schedules through an active account pause when the Go report is missing", () => {
    const clock = openCodeClock();
    try {
      clock.noteLimit("go", undefined);
      const saved = { at: NOW + 10 * 60_000, windows: [{ window: "monthly" as const, resetsAt: NOW + 10 * 60_000 }] };
      expect(clock.resetAt("go", "opencode-go/kimi-k2", saved)).toBe(NOW + HOUR);
      expect(clock.resetAt("go", "opencode-go/kimi-k2")).toBeNull();
    } finally {
      clock.stop();
    }
  });

  it("keeps a name-only monthly hold on upgrade until that same window reports again", () => {
    const clock = openCodeClock();
    const model = "opencode-go/kimi-k2";
    const old = loadSchedule({ type: "limit_reset", engine: "go", resetModel: model, repeat: "once",
      resetWindows: ["monthly"], at: NOW + 24 * HOUR + 60_000 }, NOW);
    if (old?.type !== "limit_reset") throw Error("Expected a saved continuation");
    const previous = savedContinuationReset(old, old);
    expect(previous?.windows).toEqual([{ window: "monthly", resetsAt: NOW + 24 * HOUR }]);
    try {
      clock.noteUsage({ fetchedAt: new Date(NOW).toISOString(), providers: [{
        id: "go", name: "OpenCode", driver: "opencode", ok: true, error: null,
        ...parseOpenCodeUsage({ usage: { rolling: { percent: 12, resetsAt: new Date(NOW + HOUR).toISOString() } } }),
      }] });
      expect(clock.resetAt("go", model, previous)).toBe(NOW + 24 * HOUR);
      reportGo(clock, NOW + 8 * HOUR);
      expect(clock.resetAt("go", model, previous)).toBe(NOW + 8 * HOUR);
    } finally {
      clock.stop();
    }
  });

  it.each([false, true])("retains dated and undated Go holds through partial reports (restart: %s)", async restart => {
    const clock = openCodeClock(), cold = openCodeClock();
    const { call, routines, open } = routes(null, clock, () => ({ instanceId: "go", model: "opencode-go/kimi-k2" }));
    const rolling = NOW + 4 * HOUR, month = NOW + HOUR;
    const report = (source: LimitResetClock, includeMonth: boolean) => source.noteUsage({
      fetchedAt: new Date(NOW).toISOString(), providers: [{
        id: "go", name: "OpenCode", driver: "opencode", ok: true, error: null,
        ...parseOpenCodeUsage({ usage: {
          rolling: { percent: 100, resetsAt: new Date(rolling).toISOString() },
          ...(includeMonth ? { monthly: { percent: 100, resetsAt: null } } : {}),
        } }),
      }],
    });
    let active = routines;
    try {
      report(clock, true);
      await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: "thread-1" });
      expect(active.listRoutines()[0]?.nextRunAt).toBeNull();
      if (restart) {
        routines.close();
        active = open(cold);
        expect(active.retimeLimitResets()).toBe(0);
        report(cold, false);
        active.retimeLimitResets();
        expect(active.listRoutines()[0]?.nextRunAt).toBeNull();
      }
      const source = restart ? cold : clock;
      reportGo(source, month);
      active.retimeLimitResets();
      expect(active.listRoutines()[0]?.nextRunAt).toBe(rolling + 60_000);
      reportGo(source, rolling + HOUR);
      active.retimeLimitResets();
      expect(active.listRoutines()[0]?.nextRunAt).toBe(rolling + HOUR + 60_000);
    } finally {
      active.close();
      clock.stop();
      cold.stop();
    }
  });

  it.each([null, NOW + 30 * 24 * HOUR])("continues after an undated full month recovers, irrespective of its next reset (%s)", async next => {
    const clock = openCodeClock();
    const { call, routines } = routes(null, clock, () => ({ instanceId: "go", model: "opencode-go/kimi-k2" }));
    try {
      reportGo(clock, null);
      await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: "thread-1" });
      const waiting = routines.listRoutines()[0]!;
      expect(waiting.nextRunAt).toBeNull();
      const recurring = routines.create({ name: "Brief", prompt: "Brief me.", botId: "scout",
        schedule: { type: "limit_reset", engine: "go", repeat: "every_reset" } });
      reportGo(clock, next, true, 5);
      routines.retimeLimitResets();
      expect(routines.routineHeld(waiting.id)?.nextRunAt).toBe(NOW + 60_000);
      expect(routines.routineHeld(recurring.id)?.nextRunAt).toBe(next === null ? null : next + 60_000);
      expect(routines.retimeLimitResets()).toBe(0);
    } finally {
      routines.close();
      clock.stop();
    }
  });

  it.each([false, true])("continues recovered Go work when a dated pause is released after retiming (failed poll: %s)", async failed => {
    const clock = openCodeClock();
    const { call, routines } = routes(null, clock, () => ({ instanceId: "go", model: "opencode-go/kimi-k2" }));
    try {
      reportGo(clock, null);
      await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: "thread-1" });
      const waiting = routines.listRoutines()[0]!;
      clock.noteRefusal("go", NOW + HOUR);
      reportGo(clock, null, true, 5);
      routines.retimeLimitResets();
      expect(routines.routineHeld(waiting.id)?.nextRunAt).toBe(NOW + HOUR + 60_000);
      if (failed) reportGo(clock, null, false);
      expect(routines.retimeLimitResets()).toBe(0);
      await call("POST", "/api/limit-resets/release", { engine: "go" });
      routines.retimeLimitResets();
      expect(routines.routineHeld(waiting.id)?.nextRunAt).toBe(NOW + 60_000);
      expect(routines.retimeLimitResets()).toBe(0);
    } finally {
      routines.close();
      clock.stop();
    }
  });

  it.each([
    { restart: false, deadline: "dated", end: "manual" },
    { restart: false, deadline: "dated", end: "expiry" },
    { restart: true, deadline: "dated", end: "manual" },
    { restart: true, deadline: "unknown", end: "manual" },
  ])("remembers Go recovery through a guessed pause ($deadline, $end, restart: $restart)", async ({ restart, deadline, end }) => {
    let time = NOW;
    const now = () => time;
    const clock = openCodeClock(now);
    const selection = () => ({ instanceId: "go", model: "opencode-go/kimi-k2" });
    const { call, routines, open } = routes(null, clock, selection, selection, now);
    let active = routines;
    const cold = openCodeClock(now);
    try {
      reportGo(clock, deadline === "dated" ? NOW + 10 * 60_000 : null);
      await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: "thread-1" });
      clock.noteLimit("go", undefined);
      time += 2 * 60_000;
      reportGo(clock, NOW + 30 * 24 * HOUR, true, 5);
      active.retimeLimitResets();
      expect(active.listRoutines()[0]?.nextRunAt).toBeNull();
      time = NOW + 12 * 60_000;
      if (restart) {
        active.close();
        cold.noteLimit("go", undefined);
        active = open(cold);
      }
      const source = restart ? cold : clock;
      active.retimeLimitResets();
      expect(active.listRoutines()[0]?.nextRunAt).toBeNull();
      if (end === "expiry") time = NOW + HOUR;
      else source.release("go");
      active.retimeLimitResets();
      const due = active.listRoutines()[0]?.nextRunAt;
      expect(due).toBeTypeOf("number");
      expect(due).toBeGreaterThanOrEqual(NOW + 3 * 60_000);
      expect(due).toBeLessThanOrEqual(time + 60_000);
      reportGo(source, NOW + 30 * 24 * HOUR, true, 5);
      expect(active.retimeLimitResets()).toBe(0);
      expect(active.listRoutines()[0]?.nextRunAt).toBe(due);
    } finally {
      active.close();
      clock.stop();
      cold.stop();
    }
  });

  it("keeps recovered Go work behind account pauses and anchors it to the reading time", () => {
    let now = NOW;
    const clock = openCodeClock(() => now);
    const model = "opencode-go/kimi-k2";
    const previous = { at: null, windows: [{ window: "monthly" as const, resetsAt: null }] };
    try {
      clock.noteLimit("go", undefined);
      reportGo(clock, NOW + 30 * 24 * HOUR, true, 5);
      expect(clock.resetAt("go", model, previous)).toBeNull();
      expect(clock.continuationWindows("go", model, previous)).toEqual([{ window: "monthly", resetsAt: NOW }]);
      clock.release("go");
      now += 10_000;
      expect(clock.resetAt("go", model, previous)).toBe(NOW);
      expect(clock.resetAt("go", "opencode/big-pickle", previous)).toBeNull();
      clock.noteRefusal("go", NOW + HOUR);
      expect(clock.resetAt("go", model, previous)).toBe(NOW + HOUR);
    } finally {
      clock.stop();
    }
  });

  it("does not assign a dated window's deadline to a different, newly undated hold", () => {
    const clock = openCodeClock();
    const model = "opencode-go/kimi-k2";
    const previous = { at: NOW + HOUR, windows: [{ window: "5-hour" as const, resetsAt: NOW + HOUR }] };
    try {
      clock.noteUsage({ fetchedAt: new Date(NOW).toISOString(), providers: [{
        id: "go", name: "OpenCode", driver: "opencode", ok: true, error: null,
        ...parseOpenCodeUsage({ usage: { monthly: { percent: 100, resetsAt: null } } }),
      }] });
      expect(clock.resetAt("go", model, previous)).toBeNull();
      expect(clock.continuationWindows("go", model, previous)).toEqual([
        ...previous.windows, { window: "monthly", resetsAt: null },
      ]);
    } finally {
      clock.stop();
    }
  });

  it("removes a longer rolling hold without losing the earlier monthly deadline across restart", async () => {
    const clock = openCodeClock(), cold = openCodeClock();
    const { call, routines, open } = routes(null, clock, () => ({ instanceId: "go", model: "opencode-go/kimi-k2" }));
    const rolling = (source: LimitResetClock, percent: number, resetsAt: string | null = new Date(NOW + 4 * HOUR).toISOString()) => source.noteUsage({
      fetchedAt: new Date(NOW).toISOString(), providers: [{
        id: "go", name: "OpenCode", driver: "opencode", ok: true, error: null,
        ...parseOpenCodeUsage({ usage: { rolling: { percent, resetsAt } } }),
      }],
    });
    try {
      reportGo(clock, NOW + 2 * HOUR);
      await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: "thread-1" });
      rolling(clock, 100);
      expect(routines.retimeLimitResets()).toBe(1);
      expect(routines.listRoutines()[0]?.nextRunAt).toBe(NOW + 4 * HOUR + 60_000);
    } finally {
      routines.close();
      clock.stop();
    }
    const restored = open(cold);
    try {
      for (const unknown of [null, "not-a-date", new Date(NOW - 1).toISOString()]) {
        rolling(cold, 100, unknown);
        expect(restored.retimeLimitResets()).toBe(0);
        expect(restored.listRoutines()[0]?.nextRunAt).toBe(NOW + 4 * HOUR + 60_000);
      }
      rolling(cold, 12);
      expect(restored.retimeLimitResets()).toBe(1);
      expect(restored.listRoutines()[0]?.nextRunAt).toBe(NOW + 2 * HOUR + 60_000);
      expect(restored.retimeLimitResets()).toBe(0);
    } finally {
      restored.close();
      cold.stop();
    }
  });

  it("keeps a Go continuation across a failed read and cold restart, then follows a new reset on resume", async () => {
    const clock = openCodeClock(), cold = openCodeClock();
    const month = NOW + 20 * 24 * HOUR;
    const who = { botId: "scout", threadId: "thread-1" };
    const { call, routines, open, service } = routes(null, clock, () => ({ instanceId: "go", model: "opencode-go/kimi-k2" }));
    reportGo(clock, month);
    clock.noteRefusal("go", NOW + 2 * HOUR);
    try {
      await call("POST", "/api/limit-resets/continue", who);
      const routineId = routines.listRoutines()[0]!.id;
      reportGo(clock, month, false);
      expect(routines.retimeLimitResets()).toBe(0);
      expect(routines.listRoutines()[0]?.nextRunAt).toBe(month + 60_000);
      await service.submit({ ...who, proposal: { action: "pause", routineId } });
      reportGo(clock, month - 24 * HOUR);
      const resume = await service.submit({ ...who, proposal: { action: "resume", routineId } });
      expect(resume.detail).toContain("Next run: Nov 7, 2026, 10:01 AM");
      expect(routines.listRoutines()[0]?.nextRunAt).toBe(month - 24 * HOUR + 60_000);
    } finally {
      routines.close();
      clock.stop();
    }
    const restored = open(cold);
    try {
      expect(restored.retimeLimitResets()).toBe(0);
      cold.noteRefusal("go", NOW + 3 * HOUR);
      expect(restored.retimeLimitResets()).toBe(0);
      const saved = restored.update(restored.listRoutines()[0]!.id, { schedule: { type: "limit_reset", engine: "go", repeat: "once" } });
      expect(saved?.nextRunAt).toBe(month - 24 * HOUR + 60_000);
      expect(saved?.schedule).toMatchObject({ resetWindows: [{ window: "monthly", resetsAt: month - 24 * HOUR }] });
      cold.noteUsage({ fetchedAt: new Date(NOW).toISOString(), providers: [{
        id: "go", name: "OpenCode", driver: "opencode", ok: true, error: null,
        ...parseOpenCodeUsage({ usage: { rolling: { percent: 12, resetsAt: new Date(NOW + 4 * HOUR).toISOString() } } }),
      }] });
      expect(restored.retimeLimitResets()).toBe(0);
      expect(restored.listRoutines()[0]?.nextRunAt).toBe(month - 24 * HOUR + 60_000);
      reportGo(cold, month);
      expect(restored.retimeLimitResets()).toBe(1);
      expect(restored.listRoutines()[0]?.nextRunAt).toBe(month + 60_000);
    } finally {
      restored.close();
      cold.stop();
    }
  });

  it("Continue refuses a conversation that is not the bot's", async () => {
    const { call } = routes();
    expect(await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: "other" })).toMatchObject({ status: 404 });
    expect(await call("POST", "/api/limit-resets/continue", { botId: "scout" })).toMatchObject({ status: 400 });
  });

  it("Continue takes ids exactly as sent, so a padded id cannot slip past a check made on the raw one", async () => {
    const { call, routines } = routes();
    expect(await call("POST", "/api/limit-resets/continue", { botId: "scout", threadId: " thread-1 " })).toMatchObject({ status: 400 });
    expect(await call("POST", "/api/limit-resets/continue", { botId: "scout ", threadId: "thread-1" })).toMatchObject({ status: 400 });
    expect(routines.listRoutines()).toHaveLength(0);
  });

  it("a pick-up after a teammate's limit waits on that teammate's engine; the conversation's own Continue reuses only one on its own engine", async () => {
    const h = harness();
    h.clock.noteRefusal("helper", NOW + HOUR);
    const deps = {
      clock: h.clock, now: () => NOW, routines: h.routines, requests: h.service, engineName: (engine: string) => engine === "claude" ? "Claude" : "Helper Claude",
      threadTitle: (botId: string, threadId: string) => botId === "scout" && threadId === "thread-1" ? "Quarterly report" : null,
      threadSelection: () => ({ instanceId: "claude", model: "claude" }), routineSelection: () => ({ instanceId: "claude", model: "claude" }),
    };
    const pick = await continueAfterReset(deps, "scout", "thread-1", undefined, { engine: "helper", who: "Builder" });
    expect(pick).toMatchObject({ ok: true, status: 201, routine: {
      name: "Pick up “Quarterly report”", sourceThreadId: "thread-1", prompt: pickUpInstructions("Quarterly report", "Builder", "Helper Claude"),
      schedule: { type: "limit_reset", engine: "helper", repeat: "once" }, nextRunAt: NOW + HOUR + 60_000,
    } });
    const pickId = pick.ok ? pick.routine!.id : "";
    expect(await continueAfterReset(deps, "scout", "thread-1", undefined, { engine: "helper", who: "Builder" })).toMatchObject({ status: 200, routine: { id: pickId } });
    const own = await continueAfterReset(deps, "scout", "thread-1");
    expect(own).toMatchObject({ status: 201, routine: { name: "Continue “Quarterly report”", schedule: { engine: "claude" } } });
    expect(await continueAfterReset(deps, "scout", "thread-1", undefined, { engine: "claude", who: "Builder" }))
      .toMatchObject({ status: 200, routine: { id: own.ok ? own.routine!.id : "" } });
    expect(h.routines.listRoutines()).toHaveLength(2);
  });

  it("defers Zen only through an account pause, never through the Go month on the same engine", async () => {
    const clock = new LimitResetClock({ accounts: () => [{ id: "go", name: "OpenCode", driver: "opencode", environment: {} }], now: () => NOW });
    const month = NOW + 20 * 24 * HOUR;
    clock.noteUsage({ fetchedAt: new Date(NOW).toISOString(), providers: [{
      id: "go", name: "OpenCode", driver: "opencode", ok: true, error: null,
      ...parseOpenCodeUsage({ usage: { monthly: { percent: 100, resetsAt: new Date(month).toISOString() } } }),
    }] });
    const { call, routines } = routes(null, clock, (botId) => ({ instanceId: "go", model: botId === "zen" ? "opencode/big-pickle" : "opencode-go/kimi-k2" }));
    const make = (botId: string) => routines.create({ name: botId, prompt: "Brief me.", botId, schedule: { type: "once", at: NOW + HOUR } });
    const zen = make("zen"), go = make("scout");
    const move = (routineId: string) => call("POST", "/api/limit-resets/after-reset", { routineId, engine: "go", model: "opencode-go/kimi-k2" });
    expect(await move(zen.id)).toMatchObject({ status: 409 });
    expect(routines.routineHeld(zen.id)?.nextRunAt).toBe(NOW + HOUR);
    clock.noteRefusal("go", NOW + 2 * HOUR);
    expect(await move(zen.id)).toMatchObject({ status: 200, body: { routine: { nextRunAt: NOW + 2 * HOUR + 60_000 } } });
    expect(await move(go.id)).toMatchObject({ status: 200, body: { routine: { nextRunAt: month + 60_000 } } });
    clock.stop();
  });

  it("lists each engine's limit and moves one automation past the reset", async () => {
    const { call, routines } = routes();
    expect((await call("GET", "/api/limit-resets"))!.body.engines).toEqual([expect.objectContaining({ engine: "claude", blocked: true, resetsAt: NOW + 2 * HOUR })]);
    const routine = routines.create({ name: "Brief", prompt: "Brief me.", botId: "scout", schedule: { type: "once", at: NOW + HOUR } });
    const moved = await call("POST", "/api/limit-resets/after-reset", { routineId: routine.id, engine: "claude" });
    expect(moved).toMatchObject({ status: 200, body: { routine: { nextRunAt: NOW + 2 * HOUR + 60_000 } } });
    expect(await call("POST", "/api/limit-resets/after-reset", { routineId: routine.id, engine: "codex" })).toMatchObject({ status: 409 });
    expect(await call("GET", "/api/elsewhere")).toBeNull();
  });
});
