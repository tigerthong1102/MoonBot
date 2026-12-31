import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionApprovals, kenReviews, kenRunCap } from "./ken-reviews.ts";
import type { RouteContext } from "./pass.ts";
import type { Meter } from "../host/room-council.ts";
import type { Store, StoreChange } from "../store.ts";
import { applyPendingWorkspaceRestore, commitPendingWorkspaceRestore, createWorkspaceBackup, stageWorkspaceBackup } from "../workspace-backup.ts";

const folders: string[] = [];
afterEach(() => {
  while (folders.length) rmSync(folders.pop()!, { force: true, recursive: true });
});

function make(usd?: { cap: number; charge: number }) {
  const directory = mkdtempSync(join(tmpdir(), "ken-review-"));
  folders.push(directory);
  const file = join(directory, "ken-reviews.json");
  const first = Date.UTC(2025, 0, 1);
  const people = ["ken", "cfo", "ops"].map(id => ({ id, model: "gpt-" + id, instance: "local", connection: "connection1" }));
  const config = { goal: "Verify working capital", chair: "ken", staff: ["cfo", "ops"], advisers: [],
    unit: "CAD", warning: 5, language: "en", first, everyDays: 7 };
  const statement = { asOf: first, source: "Bank A", unit: "CAD", opening: 60, receipts: 40, payments: 20, statement: 80,
    restricted: 10, due: 30, receivables: 900, floor: 25, capacity: [1], limit: 1, offers: [], risks: [], context: "Internal" };
  const control = { defer: false, basis: "No offers", connection: "connection1", capped: false, closed: false, archived: false, paused: false, shared: "Earlier case", cap: 1000, periodOnly: false, now: first };
  const room = { id: "group", name: "One", get memberIds() { return people.map(a => a.id); } };
  const missing = new Set<string>();
  const history = vi.fn(() => []), pulse = vi.fn(() => undefined);
  let emit = (_event: StoreChange) => {};
  const store = {
    onChange(listener: typeof emit) { emit = listener; return () => {}; },
    group: () => room,
    groupTaskByThread: (_group: string, thread: string) => missing.has(thread) ? undefined : {
      closedAt: control.closed ? first : undefined, archivedAt: control.archived ? first : undefined,
    },
    boundedActivePath: history, roomPulse: pulse,
  } as unknown as Store;
  const instance = { driverKind: "openai-compat", instanceId: "local" };
  const calls: string[] = [];
  const signals: AbortSignal[] = [];
  const book = vi.fn();
  const beforeUsage = vi.fn<() => Promise<void>>();
  const meter = (): Omit<Meter, "checkBudget"> => ({
    threadId: "task", prices: () => null, refreshUsage: async () => {}, cap: () => usd ? { usd: usd.cap } : control.periodOnly ? {} : { tokens: control.cap },
    book, eligible: ((id: string) => {
      const actor = people.find(a => a.id === id);
      if (!actor || control.paused) return;
      return { bot: { id, name: id }, instance, seat: id.startsWith("ken") ? "Ken" : "GPT", model: actor.model,
        async call(prompt: string, opts: { signal: AbortSignal; timeoutMs: number; beforeRequest(): void; requireIsolatedText: boolean; onUsage(usage: unknown): void }) {
          opts.beforeRequest();
          expect(opts.timeoutMs).toBe(240000);
          expect(opts.requireIsolatedText).toBe(true);
          calls.push(prompt);
          signals.push(opts.signal);
          await beforeUsage();
          if (control.periodOnly) await new Promise(resolve => setTimeout(resolve, 5));
          opts.onUsage({ model: actor.model, input: 12, output: 8, costUsd: usd?.charge ?? 0.01 });
          if (id === "ops") return JSON.stringify({ pick: 0, constraint: "Available" });
          if (id === "cfo") return JSON.stringify({ available: 40, variance: 0, warning: "Balance reconciled" });
          if (prompt.includes("As Ken delegate")) return JSON.stringify({ finance: "cfo", operations: "ops", instructions: "Review" });
          return JSON.stringify({ pick: control.defer ? null : 0, basis: control.basis, next: "Check demand", reverse: "New offer" });
        } };
    }) as Meter["eligible"],
  });
  const open = () => kenReviews({ directory, store, meter, connections: () => () => control.connection,
    assertBudget(_id, personWaiting) {
      if (control.periodOnly && book.mock.calls.length >= 2) throw Object.assign(new Error("Daily budget"), { code: "spend_cap" });
      if (!personWaiting && control.capped) throw new Error("Unattended cap reached");
    },
    now: () => control.now, shared: (_room, _thread, id) => id === "excerpt" ? { id, text: control.shared } : { id: "later", text: "Later unrelated lesson" } });
  let host = open();
  async function request(body?: unknown, owner = true, thread = "task") {
    let code = 0, result: Record<string, any> = {};
    const ctx = { path: "/api/ken-reviews/group/" + thread, method: body ? "POST" : "GET",
      auth: { kind: "loopback", desktopOwner: owner }, res: { setHeader() {} },
      readBody: async () => body, json: (_res: unknown, status: number, value: Record<string, any>) => {
        code = status; result = value;
      } } as unknown as RouteContext;
    await host.handler(ctx);
    return { code, ...result } as { code: number; schedule?: Record<string, any> };
  }
  const setup = { action: "setup", key: "", revision: 0, data: config, approval: people };
  const submit = async (action: string, data?: object) => {
    const { key, revision } = (await request()).schedule!;
    return request({ key, revision, action, data });
  };
  return { setup, directory, file, request, submit, statement, people, control, calls, signals, book, beforeUsage, missing, history, pulse, room,
    emit: (event: StoreChange) => emit(event), restart: () => { host = open(); }, tick: () => host.tick() };
}

it.each(["waiting", "running"])("requires the right consent for a same-home backup taken while %s", async state => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  const { key, revision } = (await x.request()).schedule!;
  const options = { password: "review test fixture only" };
  let backup!: Awaited<ReturnType<typeof createWorkspaceBackup>>;
  const capture = async () => { backup = await createWorkspaceBackup(x.directory, options); };
  if (state === "running") x.beforeUsage.mockImplementationOnce(capture);
  else await capture();
  await x.tick();
  expect(x.calls).toHaveLength(4);
  const staged = await stageWorkspaceBackup(x.directory, backup.path, options);
  commitPendingWorkspaceRestore(x.directory, staged.id);
  applyPendingWorkspaceRestore(x.directory);
  x.restart();
  await x.tick();
  expect(x.calls).toHaveLength(4);
  const restored = (await x.request()).schedule!;
  expect(restored).toMatchObject({ state: "paused", pending: true, revision: revision + (state === "running" ? 2 : 1) });
  expect(restored.key).not.toBe(key);
  expect((await x.request({ action: "resume", key, revision })).code).toBe(409);
  if (state === "running") {
    expect(restored.failure).toBe("interrupted");
    expect((await x.submit("resume")).code).toBe(409);
    expect((await x.submit("resume", { retry: true })).code).toBe(200);
  } else {
    expect(restored.failure).toBeUndefined();
    expect((await x.submit("resume")).code).toBe(200);
  }
  await x.tick();
  expect(x.calls).toHaveLength(8);
}, 30_000);

it("reads history once per dispatch but still invalidates changed context before calling a second person", async () => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  expect(x.history).not.toHaveBeenCalled();
  x.beforeUsage.mockImplementationOnce(async () => { x.room.name = "Different scope"; });
  await x.tick();
  expect(x.calls).toHaveLength(1);
  expect((await x.request()).schedule).toMatchObject({ state: "blocked", failure: "review" });
  expect(x.history).toHaveBeenCalledTimes(1);
  expect(x.pulse).toHaveBeenCalledTimes(1);
});

it("preserves a plain pause and resume before any request starts", async () => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  expect((await x.submit("pause")).code).toBe(200);
  x.restart();
  await x.tick();
  expect(x.calls).toHaveLength(0);
  expect((await x.request()).schedule?.failure).toBeUndefined();
  expect((await x.submit("resume")).code).toBe(200);
  await x.tick();
  expect(x.book).toHaveBeenCalledTimes(4);
});

it.each([[0.45, 3], [0.450000001, 4]])("checks the USD %s cap before Ken makes his final call", async (cap, calls) => {
  const x = make({ cap, charge: 0.15 });
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  expect(x.calls).toHaveLength(calls);
  expect(x.book).toHaveBeenCalledTimes(calls);
  const schedule = (await x.request()).schedule;
  if (calls === 3) {
    expect(schedule).toMatchObject({ count: 0, pending: true, failure: "budget" });
    expect((await x.submit("resume")).code).toBe(409);
    await x.tick();
    expect(x.calls).toHaveLength(3);
  } else {
    expect(schedule).toMatchObject({ count: 1, pending: false });
  }
});

it("stops before the chair when irregularly priced receipts exactly consume the allowance", async () => {
  const price = { cap: 0.45, charge: 0 };
  const x = make(price);
  const charges = [0.12600000000000003, 0.1395, 0.18449999999999997];
  x.beforeUsage.mockImplementation(async () => { price.charge = charges.shift() ?? 1; });
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  expect(x.calls).toHaveLength(3);
  expect(x.book).toHaveBeenCalledTimes(3);
  expect((await x.request()).schedule).toMatchObject({ count: 0, pending: true, failure: "budget" });
});

it("requires consent when the receipt reaches the cap after a pause", async () => {
  const x = make();
  x.control.cap = 20;
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  x.beforeUsage.mockImplementationOnce(async () => { await x.submit("pause"); });
  await x.tick();
  expect(x.signals[0]?.aborted).toBe(true);
  expect(x.book).toHaveBeenCalledTimes(1);
  expect((await x.request()).schedule).toMatchObject({ state: "paused", failure: "interrupted", pending: true, count: 0 });
  expect((await x.submit("resume")).code).toBe(409);
  x.control.cap = 1000;
  x.restart();
  await x.submit("pause");
  expect((await x.submit("resume", { retry: "true" })).code).toBe(409);
  expect((await x.submit("resume", { retry: true, extra: 1 })).code).toBe(409);
  await x.tick();
  expect(x.calls).toHaveLength(1);
  expect((await x.submit("resume", { retry: true })).code).toBe(200);
  await Promise.all([x.tick(), x.tick()]);
  expect(x.book).toHaveBeenCalledTimes(5);
  expect((await x.request()).schedule).toMatchObject({ state: "waiting", pending: false, count: 1 });
});

it("requires consent after a provider timeout even if only an earlier call reported usage", async () => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  x.beforeUsage.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new DOMException("Timeout", "TimeoutError"));
  await x.tick();
  expect(x.book.mock.calls.length).toBeGreaterThan(0);
  const charged = x.book.mock.calls.length;
  x.restart();
  expect((await x.request()).schedule).toMatchObject({ state: "blocked", failure: "review", pending: true });
  expect((await x.submit("resume")).code).toBe(409);
  await x.tick();
  expect(x.book).toHaveBeenCalledTimes(charged);
  expect((await x.submit("resume", { retry: true })).code).toBe(200);
  await x.tick();
  expect((await x.request()).schedule).toMatchObject({ state: "waiting", pending: false, count: 1 });
});

it("retains the retry requirement when replacing the statement after a crash", async () => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  const [entry] = JSON.parse(readFileSync(x.file, "utf8"));
  writeFileSync(x.file, JSON.stringify([{ ...entry, state: "running" }]));
  x.restart();
  const { key, revision } = (await x.request()).schedule!;
  expect((await x.submit("resume")).code).toBe(409);
  expect((await x.submit("statement", { ...x.statement, source: "Bank B" })).code).toBe(200);
  expect((await x.request()).schedule).toMatchObject({ state: "blocked", failure: "interrupted", pending: true });
  expect((await x.request({ key, revision, action: "resume", data: { retry: true } })).code).toBe(409);
  expect((await x.submit("resume")).code).toBe(409);
  await x.tick();
  expect(x.calls).toHaveLength(0);
  expect((await x.submit("resume", { retry: true })).code).toBe(200);
  await x.tick();
  expect((await x.request()).schedule?.last.source).toBe("Bank B");
});

it("aborts a deleted task during a metered request and removes only its journal", async () => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.request(x.setup, true, "other");
  x.book.mockImplementationOnce(() => x.emit({ type: "thread.deleted", threadId: "task" }));
  await x.tick();
  expect(x.signals[0]?.aborted).toBe(true);
  expect(x.book).toHaveBeenCalledTimes(1);
  expect(JSON.parse(readFileSync(x.file, "utf8"))).toEqual([expect.objectContaining({ threadId: "other" })]);
  x.restart();
  await x.tick();
  expect(x.calls).toHaveLength(1);
  x.emit({ type: "group.deleted", groupId: "group" });
  expect(JSON.parse(readFileSync(x.file, "utf8"))).toEqual([]);
});

it("reclaims orphaned slots on restart while retaining closed tasks", async () => {
  const x = make();
  await x.request(x.setup);
  const [entry] = JSON.parse(readFileSync(x.file, "utf8"));
  const rows = Array.from({ length: 99 }, (_, i) => ({ ...entry, threadId: String(i) }));
  writeFileSync(x.file, JSON.stringify([entry, ...rows]));
  x.control.closed = true;
  x.missing.add("0");
  x.restart();
  expect(JSON.parse(readFileSync(x.file, "utf8"))).toHaveLength(99);
  expect((await x.request()).schedule?.key).toBe(entry.key);
  x.control.closed = false;
  expect((await x.request(x.setup, true, "new")).code).toBe(200);
  expect((await x.request(x.setup, true, "overflow")).code).toBe(409);
});

it("runs a real timer tick after restart with owner consent and posts the reports only to the scoped decision", async () => {
  const x = make();
  expect((await x.request(undefined, false)).code).toBe(403);
  expect((await x.request(x.setup, false)).code).toBe(403);
  expect(existsSync(x.file)).toBe(false);
  expect((await x.request({ ...x.setup, approval: [] })).code).toBe(409);
  expect((await x.request(x.setup)).code).toBe(200);
  expect((await x.request(x.setup)).code).toBe(409);
  if (process.platform !== "win32") expect(statSync(x.file).mode & 0o777).toBe(0o600);
  expect((await x.submit("statement", x.statement)).code).toBe(200);
  x.restart();
  await Promise.all([x.tick(), x.tick()]);
  expect(x.book).toHaveBeenCalledTimes(4);
  expect(x.calls.at(-1)).toContain("Balance reconciled");
  expect((await x.request()).schedule?.count).toBe(1);
  expect((await x.request(undefined, true, "other")).schedule).toBeUndefined();
  x.restart();
  await x.tick();
  expect(x.calls).toHaveLength(4);
  expect((await x.submit("remove")).code).toBe(200);
  expect(JSON.parse(readFileSync(x.file, "utf8"))).toEqual([]);
});

it("changes approval when the destination changes even under an existing connection name", () => {
  const key = (url: string) => connectionApprovals({ team: { driver: "openai-compat", config: { url } } })("team");
  expect(key("https://one.example")).not.toBe(key("https://two.example"));
  expect(key("https://one.example")).not.toContain("one.example");
  expect(connectionApprovals({})("team")).toBeUndefined();
});

it("invalidates stale connection approval before setup and after restart even for the same model name", async () => {
  const x = make();
  x.control.connection = "changed";
  expect((await x.request(x.setup)).code).toBe(409);
  x.control.connection = "connection1";
  expect((await x.request(x.setup)).code).toBe(200);
  await x.submit("statement", x.statement);
  x.control.connection = "changed";
  x.restart();
  await x.tick();
  expect((await x.request()).schedule?.state).toBe("blocked");
  expect((await x.submit("resume")).code).toBe(409);
  expect(x.calls).toHaveLength(0);
});

it.each(["closed", "archived"] as const)("keeps reports readable and removable while a task is %s", async state => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  expect(x.calls.join(" ")).not.toContain("connection1");
  x.control[state] = true;
  x.control.paused = true;
  x.restart();
  const report = await x.request();
  expect(report.schedule?.last.source).toBe("Bank A");
  expect(report).toMatchObject({ seats: [], closed: true });
  expect((await x.request(undefined, false)).code).toBe(403);
  for (const action of ["pause", "update", "resume", "statement", "close", "discard"]) expect((await x.submit(action)).code).toBe(409);
  expect((await x.submit("remove")).code).toBe(200);
  expect((await x.request()).schedule).toBeUndefined();
});

it("does not run, edit or leak a pending archived schedule after restart", async () => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  x.control.archived = true;
  x.restart();
  await x.tick();
  expect(x.calls).toHaveLength(0);
  expect(await x.request()).toMatchObject({ code: 200, seats: [], closed: true, schedule: { pending: true } });
  expect((await x.submit("discard")).code).toBe(409);
  expect((await x.submit("resume")).code).toBe(409);
  x.missing.add("task");
  expect((await x.request()).code).toBe(409);
});

it("requires a fresh selection and consent to replace an unavailable chair without losing results", async () => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  const successor = { ...x.people[0], id: "ken-next" };
  x.people.push(successor);
  const { key, revision } = (await x.request()).schedule!;
  const replace = () => x.request({ key, revision, action: "update", data: { ...x.setup.data, chair: successor.id },
    approval: x.people.filter(p => p.id !== "ken") });
  expect((await replace()).code).toBe(409);
  x.people.shift();
  expect((await replace()).code).toBe(200);
  expect((await x.request()).schedule?.count).toBe(1);
});

it("pins the approved lesson when a newer answer exists and keeps scores after reapproval", async () => {
  const x = make();
  const data = { ...x.setup.data, twin: { sharedId: "excerpt", growth: "Margin", risk: "Low", lessons: [] } };
  expect((await x.request({ ...x.setup, data })).code).toBe(200);
  await x.submit("statement", x.statement);
  expect((await x.submit("discard")).code).toBe(409);
  await x.tick();
  expect(x.calls.at(-1)).toContain("Earlier case");
  expect(x.calls.at(-1)).not.toContain("Later unrelated lesson");
  x.control.now += 7 * 86400000;
  const fresh = { ...x.statement, source: "Bank B", asOf: x.control.now };
  await x.submit("statement", fresh);
  x.people[2].model = "different";
  await x.tick();
  expect((await x.request()).schedule?.state).toBe("blocked");
  expect((await x.submit("discard")).code).toBe(200);
  const { key, revision } = (await x.request()).schedule!;
  expect((await x.request({ key, revision, action: "update", data: { ...data, first: x.control.now }, approval: x.people })).code).toBe(200);
  await x.tick();
  expect(x.calls).toHaveLength(4);
  expect((await x.request()).schedule?.count).toBe(1);
  await x.submit("statement", fresh);
  await x.tick();
  expect((await x.request()).schedule?.count).toBe(2);
  expect(x.calls).toHaveLength(8);
});

it.each(["seat", "model", "close", "lesson", "cap", "crash", "unattended"] as const)("blocks a stale or unauthorized schedule after %s", async reason => {
  const x = make();
  await x.request({ ...x.setup, data: { ...x.setup.data, twin: { sharedId: "excerpt", growth: "Margin", risk: "Low", lessons: [] } } });
  await x.submit("statement", x.statement);
  if (reason === "seat") x.control.paused = true;
  if (reason === "model") x.people[2].model = "other";
  if (reason === "close") x.control.closed = true;
  if (reason === "lesson") x.control.shared = "";
  if (reason === "unattended") x.control.capped = true;
  if (reason === "cap") x.control.cap = 20;
  if (reason === "crash") {
    const data = JSON.parse(readFileSync(x.file, "utf8"));
    data[0].state = "running";
    writeFileSync(x.file, JSON.stringify(data));
    x.restart();
  }
  await x.tick();
  await x.tick();
  expect(x.calls).toHaveLength(reason === "cap" ? 1 : 0);
  expect(JSON.parse(readFileSync(x.file, "utf8"))[0].state).toBe("blocked");
});

it.each(["reconcile", "expired", "liquidity"])("keeps a corrected %s statement paused until the owner resumes", async reason => {
  const x = make();
  await x.request(x.setup);
  const wrong = reason === "liquidity" ? { floor: 41 } : reason === "reconcile" ? { receipts: 41 } : {};
  await x.submit("statement", { ...x.statement, ...wrong });
  if (reason === "expired") x.control.now += 86_400_001;
  await x.tick();
  expect((await x.request()).schedule).toMatchObject({ state: "blocked", failure: reason });
  expect((await x.submit("statement", { ...x.statement, asOf: x.control.now })).code).toBe(200);
  x.restart();
  await x.tick();
  expect(x.calls).toHaveLength(0);
  const snapshot = (await x.request()).schedule!;
  expect(snapshot).toMatchObject({ state: "paused", pending: true, count: 0 });
  expect(snapshot.failure).toBeUndefined();
  await x.submit("resume");
  await Promise.all([x.tick(), x.tick()]);
  expect(x.calls).toHaveLength(4);
  expect((await x.request()).schedule).toMatchObject({ state: "waiting", count: 1, pending: false });
});

it("keeps earlier advice historical after changing the objective until a new report is ready", async () => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  const { key, revision } = (await x.request()).schedule!;
  const data = { ...x.setup.data, goal: "Protect service continuity. Suspend new sales." };
  expect((await x.request({ ...x.setup, action: "update", key, revision, data })).code).toBe(200);
  x.restart();
  expect((await x.request()).schedule).toMatchObject({ superseded: true, count: 1, config: { goal: data.goal } });
  x.control.now++;
  await x.submit("statement", { ...x.statement, asOf: x.control.now, source: "New scope" });
  await x.tick();
  const { schedule } = await x.request();
  expect(schedule?.count).toBe(2);
  expect(schedule?.superseded).toBeFalsy();
});

it("distinguishes an unsupported decision without publishing it or spending again on restart", async () => {
  const x = make();
  x.control.basis = "Ken has transferred the funds.";
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  x.restart();
  await x.tick();
  const { schedule } = await x.request();
  expect(schedule).toMatchObject({ state: "blocked", failure: "review", invalidDecision: true, count: 0, retryConsent: true });
  expect(JSON.stringify(schedule)).not.toContain(x.control.basis);
  expect((await x.submit("resume")).code).toBe(409);
  expect(x.calls).toHaveLength(4);
  x.control.basis = "No offers";
  expect((await x.submit("resume", { retry: true })).code).toBe(200);
  await x.tick();
  expect((await x.request()).schedule?.invalidDecision).toBeUndefined();
  expect((await x.request()).schedule?.count).toBe(1);
});

it("exposes the same upload window that statement validation enforces", async () => {
  const x = make();
  const first = x.control.now + 7 * 86_400_000;
  expect((await x.request({ ...x.setup, data: { ...x.setup.data, first } })).code).toBe(200);
  const opens = first - 86_400_000;
  expect((await x.request()).schedule?.statementOpensAt).toBe(opens);
  x.control.now = opens - 1;
  expect((await x.submit("statement", { ...x.statement, asOf: x.control.now })).code).toBe(409);
  x.control.now = opens;
  expect((await x.request()).schedule?.statementOpensAt).toBeUndefined();
  expect((await x.submit("statement", { ...x.statement, asOf: opens })).code).toBe(200);
});

it("only reconsiders an active recommendation early after pause, fresh evidence and cost consent", async () => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  const { due } = (await x.request()).schedule!;
  x.control.now += 86400000;
  const update = { ...x.statement, asOf: x.control.now, source: "Revised evidence" };
  expect((await x.request()).schedule?.statementOpensAt).toBe(due - 86_400_000);
  expect((await x.submit("correct", update)).code).toBe(409);
  await x.submit("pause");
  expect((await x.submit("correct", x.statement)).code).toBe(409);
  expect((await x.submit("statement", update)).code).toBe(409);
  expect((await x.submit("correct", update)).code).toBe(200);
  x.restart();
  await x.tick();
  expect(x.calls).toHaveLength(4);
  const pending = (await x.request()).schedule!;
  expect(pending).toMatchObject({ retryConsent: true, pending: true, state: "paused" });
  expect(pending.pendingStatement).toEqual({ source: update.source, asOf: update.asOf });
  expect(pending.statementOpensAt).toBeUndefined();
  expect((await x.submit("resume")).code).toBe(409);
  expect((await x.submit("resume", { retry: true })).code).toBe(200);
  await Promise.all([x.tick(), x.tick()]);
  expect(x.calls).toHaveLength(7);
  expect((await x.request()).schedule).toMatchObject({ count: 2, pending: false, due });
});

it.each(["expired", "reconcile", "liquidity"])("clears a corrected %s failure without losing early review consent", async failure => {
  const x = make();
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  await x.submit("pause");
  x.control.now += 86400000;
  const clean = { ...x.statement, source: "Adjustment", asOf: x.control.now };
  const change = failure === "reconcile" ? { opening: 1 } : failure === "liquidity" ? { floor: 41 } : {};
  expect((await x.submit("correct", { ...clean, ...change })).code).toBe(200);
  if (failure === "expired") x.control.now += 86400001;
  await x.submit("resume", { retry: true });
  await x.tick();
  expect((await x.request()).schedule).toMatchObject({ state: "blocked", failure });
  expect((await x.submit("statement", { ...clean, asOf: x.control.now })).code).toBe(200);
  const { schedule } = await x.request();
  expect(schedule).toMatchObject({ state: "paused", pending: true, retryConsent: true });
  expect(schedule?.failure).toBeUndefined();
  expect((await x.submit("resume")).code).toBe(409);
  expect(x.calls).toHaveLength(4);
  expect((await x.submit("resume", { retry: true })).code).toBe(200);
  await x.tick();
  expect(x.calls).toHaveLength(7);
});

it("allows fresh evidence after deferral only on explicit resume, keeping the next regular date", async () => {
  const x = make();
  x.control.defer = true;
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  const due = x.control.now + 7 * 86_400_000;
  expect((await x.request()).schedule).toMatchObject({ state: "paused", due, count: 1 });
  x.control.now += 2 * 86_400_000;
  const update = { ...x.statement, asOf: x.control.now, source: "Inspection" };
  expect((await x.request()).schedule?.statementOpensAt).toBeUndefined();
  expect((await x.submit("statement", { ...update, asOf: x.control.now - 86_400_001 })).code).toBe(409);
  expect((await x.submit("statement", update)).code).toBe(200);
  x.restart();
  await x.tick();
  expect(x.calls).toHaveLength(4);
  await x.submit("discard");
  expect((await x.request()).schedule).toMatchObject({ state: "paused", due, pending: false });
  await x.submit("statement", update);
  x.control.defer = false;
  expect((await x.submit("resume")).code).toBe(200);
  await Promise.all([x.tick(), x.tick()]);
  expect(x.calls).toHaveLength(7);
  expect((await x.request()).schedule).toMatchObject({ state: "waiting", due, pending: false, count: 2 });
  await x.submit("pause");
  expect((await x.submit("statement", { ...update, asOf: ++x.control.now, source: "Unscheduled" })).code).toBe(409);
});

it("recognizes shared limits even without a per-run cap", () => {
  expect(kenRunCap(undefined, undefined, {})).toBeUndefined();
  expect(kenRunCap({ run: { tokens: 0 }, bots: {} }, 0, { OMB_USAGE_CAP_DAILY_USD: "0" })).toBeUndefined();
  expect(kenRunCap({ server: { dailyUsd: 5 } }, undefined, { OMB_USAGE_CAP_DAILY_USD: "0" })).toBeUndefined();
  expect(kenRunCap({ bots: { one: { monthlyTokens: 5 } } }, undefined, {})).toEqual({});
  expect(kenRunCap(undefined, 50, {})).toEqual({});
  expect(kenRunCap(undefined, undefined, { OMB_USAGE_CAP_DAILY_USD: "10" })).toEqual({});
  expect(kenRunCap({ server: { monthlyTokens: 100 } })).toEqual({});
  expect(kenRunCap({ run: { tokens: 50 } })).toEqual({ tokens: 50 });
});

it("waits for delayed receipts under period-only caps and requires consent on retry", async () => {
  const x = make();
  x.control.periodOnly = true;
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  expect(x.calls).toHaveLength(2);
  expect(x.book).toHaveBeenCalledTimes(2);
  expect((await x.request()).schedule).toMatchObject({ state: "blocked", failure: "budget", pending: true });
  x.restart();
  x.control.periodOnly = false;
  expect((await x.submit("resume")).code).toBe(409);
  await x.tick();
  expect(x.calls).toHaveLength(2);
  expect((await x.submit("resume", { retry: true })).code).toBe(200);
});

it("requires fresh owner consent after a metered stop, even after restarting", async () => {
  const x = make();
  x.control.cap = 60;
  await x.request(x.setup);
  await x.submit("statement", x.statement);
  await x.tick();
  expect(x.calls).toHaveLength(3);
  expect((await x.request()).schedule).toMatchObject({ state: "blocked", failure: "budget", pending: true });
  x.restart();
  x.control.cap = 1000;
  expect((await x.submit("resume")).code).toBe(409);
  expect((await x.submit("statement", x.statement)).code).toBe(200);
  expect((await x.request()).schedule).toMatchObject({ failure: "budget", pending: true });
  expect((await x.submit("resume")).code).toBe(409);
  await x.tick();
  expect(x.calls).toHaveLength(3);
  expect((await x.submit("resume", { retry: true })).code).toBe(200);
  await x.tick();
  expect(x.calls).toHaveLength(7);
  expect((await x.request()).schedule).toMatchObject({ state: "waiting", pending: false });
});

it.each(["waiting", "paused", "running", "blocked", "legacy"])(
  "requires fresh selection on restored %s statements before any metered work", async state => {
    const x = make();
    await x.request(x.setup);
    const { key, revision } = (await x.request()).schedule!;
    const data = { ...x.statement, offers: ["BLOCKED", "OK"].map((id, i) => ({
      id, cost: 5, advance: 0, credit: 0, revenue: i ? 30 : 999, requires: [1], eligible: true,
    })) };
    const reviewScope = { source: data.source, asOf: data.asOf, offers: ["OK"], covers: [] };
    const body = { action: "statement", key, revision, data, reviewScope };
    expect((await x.submit("statement", data)).code).toBe(409);
    expect((await x.submit("statement", { ...data, reviewScope })).code).toBe(409);
    expect((await x.request(body, false)).code).not.toBe(200);
    expect((await x.request({ ...body, key: "another" })).code).toBe(409);
    expect((await x.request({ ...body, revision: revision + 1 })).code).toBe(409);
    expect(x.calls).toHaveLength(0);
    expect((await x.request(body)).code).toBe(200);
    expect((await x.request(body)).code).toBe(409);
    const previous = (await x.request()).schedule!;
    const [saved] = JSON.parse(readFileSync(x.file, "utf8"));
    expect(saved.latest).not.toHaveProperty("reviewScope");
    if (state === "legacy") saved.latest.reviewScope = { ...reviewScope, offers: ["BLOCKED", "OK"] };
    else saved.state = state;
    if (state === "blocked") saved.failure = "budget";
    writeFileSync(x.file, JSON.stringify([saved]));
    x.restart();
    await Promise.all([x.tick(), x.tick()]);
    const restored = (await x.request()).schedule!;
    expect(restored).toMatchObject({ pending: true, selectionRequired: true, count: 0 });
    expect(JSON.parse(readFileSync(x.file, "utf8"))[0].latest).not.toHaveProperty("reviewScope");
    if (state === "running") expect(restored).toMatchObject({ failure: "interrupted", retryConsent: true });
    if (state === "waiting" || state === "legacy") {
      expect(restored).toMatchObject({ state: "blocked", failure: "approval" });
    }
    if (state === "paused") expect(restored.state).toBe("paused");
    if (state === "blocked") expect(restored).toMatchObject({ state, failure: "budget", retryConsent: true });
    expect(restored.revision).toBe(previous.revision + 1);
    expect((await x.request({ ...body, revision: previous.revision })).code).toBe(409);
    expect((await x.submit("resume")).code).toBe(409);
    expect((await x.submit("resume", { retry: true })).code).toBe(409);
    expect((await x.submit("statement", data)).code).toBe(409);
    expect((await x.request({ ...body, revision: restored.revision })).code).toBe(200);
    expect((await x.request()).schedule!.selectionRequired).toBeUndefined();
    await x.tick();
    expect(x.calls).toHaveLength(0);
    expect(x.book).not.toHaveBeenCalled();
    const retry = state === "running" || state === "blocked";
    if (retry) expect((await x.submit("resume")).code).toBe(409);
    expect((await x.submit("resume", retry ? { retry: true } : undefined)).code).toBe(200);
    await x.tick();
    const last = (await x.request()).schedule!.last;
    expect(last.analysis.options[last.decision.pick].jobs).toEqual(["OK"]);
    expect(x.calls).toHaveLength(4);
  });

it.each([{ offers: null }, { risks: undefined }, { source: { invalid: true } }])(
  "isolates malformed restored books from the next schedule (%j)", async corrupt => {
    const x = make();
    await x.request(x.setup);
    await x.submit("statement", x.statement);
    const [valid] = JSON.parse(readFileSync(x.file, "utf8"));
    const invalid = { ...valid, key: "broken", threadId: "broken", latest: { ...valid.latest, ...corrupt } };
    writeFileSync(x.file, JSON.stringify([invalid, valid]));
    x.restart();
    await x.tick();
    const [blocked, completed] = JSON.parse(readFileSync(x.file, "utf8"));
    expect(blocked).toMatchObject({ state: "blocked", failure: "malformed" });
    expect(completed.results).toHaveLength(1);
    expect(x.calls).toHaveLength(4);
  });

it("invalidates a paused risk-only selection without changing the next review date", async () => {
  const x = make();
  await x.request(x.setup);
  const data = { ...x.statement, risks: [{ id: "M", signal: "Delay", cost: 1, avoidedBps: 1000,
    exposure: [3, 4, 5], probabilityBps: [1000, 2000, 3000], source: "Survey" }] };
  const reviewScope = { source: data.source, asOf: data.asOf, offers: [], covers: ["M"] };
  const { key, revision } = (await x.request()).schedule!;
  const body = { action: "statement", key, revision, data, reviewScope };
  expect((await x.request(body)).code).toBe(200);
  expect((await x.submit("pause")).code).toBe(200);
  const paused = (await x.request()).schedule!;
  x.restart();
  const fresh = (await x.request()).schedule!;
  expect(fresh).toMatchObject({ state: "paused", due: paused.due, selectionRequired: true, revision: paused.revision + 1 });
  expect((await x.request({ ...body, revision: paused.revision })).code).toBe(409);
  expect((await x.submit("resume")).code).toBe(409);
  await x.tick();
  expect(x.book).not.toHaveBeenCalled();
  expect(x.calls).toHaveLength(0);
  expect((await x.request({ ...body, revision: fresh.revision })).code).toBe(200);
  expect((await x.submit("resume")).code).toBe(200);
});
