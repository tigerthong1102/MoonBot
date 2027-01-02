// Modified for StartupBot.
// @vitest-environment happy-dom
import { createElement, type Dispatch } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, AppState, BotAnnouncement, Message } from "./store";

class FixtureEventSource {
  static opened: FixtureEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string; lastEventId?: string }) => void) | null = null;
  constructor(readonly url: string) { FixtureEventSource.opened.push(this); }
  close() {}
  send(frame: object, id?: string) { this.onmessage?.({ data: JSON.stringify(frame), lastEventId: id }); }
}

const allowKey = "provider-tool:claude:linear:list_issues:0123456789abcdef";
const approval: Message = {
  id: "approval", role: "bot", kind: "options", at: 1,
  card: { title: "Approval needed", subtitle: "list issues", options: ["Allow", "Deny"], requestId: "request-1", allowKey },
};
const bot: BotAnnouncement = {
  id: "bot", threadId: "thread", name: "Fixture", title: "", description: "",
  notifications: true, unread: false, color: "green",
  modelSelection: { instanceId: "fake", model: "m" },
  tasks: [{ threadId: "thread", title: "Thread", createdAt: 1 }],
  messages: [approval],
};

let saveGrant: () => Promise<Response>;
let decision: () => Promise<Response> = () => json({ ok: true });
let listRead: (() => Promise<Response>) | undefined;
let botRead: () => Promise<Response> = () => json({});
const writes: string[] = [];
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

const { StoreProvider, useStore } = await import("./store");

let seen!: AppState;
let dispatch!: Dispatch<Action>;
function Probe() {
  ({ state: seen, dispatch } = useStore());
  return null;
}
let root: Root;
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

beforeAll(async () => {
  vi.stubGlobal("EventSource", FixtureEventSource);
  vi.stubGlobal("fetch", (path: string, options?: RequestInit) => {
    if (options?.method && options.method !== "GET") writes.push(path);
    if (path.startsWith("/api/bots?")) return listRead?.() ?? json({ bots: [bot], groups: [] });
    if (path === "/api/bots/bot/always-allow") return saveGrant();
    if (path.endsWith("/respond")) return decision();
    if (path === "/api/groups" && options?.method === "POST") {
      return json({ group: { id: "other-group", threadId: "other-thread", name: "Other", memberIds: [bot.id], messages: [] } });
    }
    if (path.startsWith("/api/bots/new-bot?")) return botRead();
    return json({});
  });
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root.render(createElement(StoreProvider, null, createElement(Probe))));
  await settle();
  FixtureEventSource.opened[0].send({ kind: "hello", resumed: false, cursor: "run:0" });
  await settle();
});
beforeEach(() => {
  writes.length = 0;
  decision = () => json({ ok: true });
  botRead = () => json({});
  flushSync(() => dispatch({ type: "error", message: null }));
});
afterAll(() => {
  root.unmount();
  vi.unstubAllGlobals();
});

const alwaysAllow = (onError?: (message: string) => void) => flushSync(() => dispatch({
  type: "decideRequest", threadId: "thread", requestId: "request-1", behavior: "allow",
  alwaysAllow: { botId: "bot", key: allowKey }, onError,
}));

it("releases a pending decision when the server reports an unavailable request over HTTP 200", async () => {
  decision = () => json({ ok: true, outcome: "unavailable" });
  const onError = vi.fn();
  flushSync(() => dispatch({ type: "decideRequest", threadId: "thread", requestId: "gone", behavior: "deny", onError }));
  await settle();
  expect(onError).toHaveBeenCalledOnce();
  expect(writes).toEqual(["/api/threads/thread/respond"]);
});

describe("Always allow on an approval card", () => {
  it("saves the grant and then approves the request", async () => {
    let finishSave!: (response: Response) => void;
    saveGrant = () => new Promise((resolve) => { finishSave = resolve; });
    alwaysAllow();
    await settle();
    expect(writes).toEqual(["/api/bots/bot/always-allow"]);
    finishSave(new Response(JSON.stringify({ bot }), { status: 200 }));
    await settle();
    expect(writes).toEqual(["/api/bots/bot/always-allow", "/api/threads/thread/respond"]);
    expect(seen.error).toBeNull();
  });

  it("leaves the request waiting when the grant could not be saved", async () => {
    saveGrant = () => json({ error: "This bot already always-allows 200 tools." }, 400);
    const onError = vi.fn();
    alwaysAllow(onError);
    await settle();
    expect(writes).toEqual(["/api/bots/bot/always-allow"]);
    expect(seen.error).toContain("200 tools");
    expect(onError).toHaveBeenCalledOnce();
  });
});


describe("opening a newly created work bot", () => {
  it("opens the new bot when the transferred work is held for review", async () => {
    decision = () => json({ routingState: "held_for_review", result: { state: "applied", bots: [{ id: "new-bot", action: "created" }] } });
    botRead = () => json({ bot: { ...bot, id: "new-bot", threadId: "new-thread", tasks: [{ threadId: "new-thread", title: "Thread", createdAt: 1 }], messages: [] } });
    flushSync(() => dispatch({ type: "decideRequest", threadId: "thread", requestId: "held-review", behavior: "allow", openCreatedBot: true }));
    await settle();
    expect(seen.selectedId).toBe("new-bot");
  });
  it("keeps the receipt without opening a late transcript after the timeout", async () => {
    const delayed = Promise.withResolvers<Response>();
    const result = { state: "applied", bots: [{ id: "new-bot", action: "created" }] };
    decision = () => json({ routingState: "dispatched", result });
    botRead = () => delayed.promise;
    vi.useFakeTimers();
    try {
      flushSync(() => dispatch({ type: "select", id: "bot" }));
      flushSync(() => dispatch({ type: "decideRequest", threadId: "thread", requestId: "late", behavior: "allow", openCreatedBot: true }));
      await vi.advanceTimersByTimeAsync(31_000);
      expect(seen.workDecisions?.get(JSON.stringify(["thread", "late"]))).toMatchObject({
        phase: "applied", result, navigationError: expect.any(String),
      });
      delayed.resolve(await json({ bot: { ...bot, id: "new-bot", threadId: "new-thread", messages: [] } }));
      await vi.advanceTimersByTimeAsync(10);
      expect(seen.selectedId).toBe("bot");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not open a bot when its transcript snapshot is missing", async () => {
    decision = () => json({ routingState: "dispatched", result: { state: "applied", bots: [{ id: "new-bot", action: "created" }] } });
    botRead = () => json({ bot: { ...bot, id: "new-bot", threadId: "new-thread", messages: undefined } });
    const onError = vi.fn();
    flushSync(() => dispatch({ type: "select", id: "bot" }));
    flushSync(() => dispatch({ type: "decideRequest", threadId: "thread", requestId: "missing-transcript", behavior: "allow", openCreatedBot: true, onError }));
    await settle();
    expect(seen.selectedId).toBe("bot");
    expect(onError).toHaveBeenCalledOnce();
    expect(seen.workDecisions?.get(JSON.stringify(["thread", "missing-transcript"]))).toMatchObject({
      phase: "applied", navigationError: onError.mock.calls[0][0],
    });
  });

  it.each(["navigates", "clears the source", "clears from another device", "clears during sync", "clears before another sync", "deletes the target during sync"])("does not change conversations after the user %s while the bot loads", async action => {
    let release!: (response: Response) => void;
    decision = () => json({ routingState: "dispatched", result: { state: "applied", bots: [{ id: "new-bot", action: "created" }] } });
    botRead = () => new Promise(resolve => { release = resolve; });
    flushSync(() => dispatch({ type: "decideRequest", threadId: "thread", requestId: action, behavior: "allow", openCreatedBot: true }));
    await settle();
    let restore: ((res: Response) => void) | undefined;
    if (action.endsWith("sync")) {
      listRead = () => new Promise(resolve => { restore = resolve; });
      FixtureEventSource.opened[0].send({ kind: "hello", resumed: false, cursor: "run:2" });
      await settle();
      expect(restore).toBeTypeOf("function");
    }
    const live = FixtureEventSource.opened[0];
    if (action === "deletes the target during sync") live.send({ kind: "bot.deleted", botId: "new-bot" }, "run:3");
    else if (action === "clears from another device" || restore) live.send({ kind: "messages.cleared", threadId: "thread" }, restore ? "run:3" : "run:1");
    else flushSync(() => dispatch(action === "navigates" ? { type: "select", id: "bot" } : { type: "messagesCleared", threadId: "thread" }));
    if (action === "clears before another sync") live.send({ kind: "hello", resumed: false, cursor: "run:4" });
    const created = { ...bot, id: "new-bot", threadId: "new-thread", tasks: [{ threadId: "new-thread", title: "Thread", createdAt: 1 }], messages: [] };
    release(new Response(JSON.stringify({ bot: created }), { status: 200 }));
    await settle();
    const selected = seen.selectedId;
    const opened = writes.some(path => path === "/api/bots/new-bot/read");
    listRead = undefined;
    restore?.(new Response(JSON.stringify({ bots: [bot], groups: [] }), { status: 200 }));
    await settle();
    expect(selected).toBe("bot");
    expect(opened).toBe(false);
    expect(seen.selectedId).toBe("bot");
  });

  it.each(["duplicate", "create group"])("keeps the chat chosen by %s while a handoff is loading", async action => {
    const read = Promise.withResolvers<Response>();
    decision = () => json({ routingState: "dispatched", result: { state: "applied", bots: [{ id: "new-bot", action: "created" }] } });
    const lookup = vi.fn(() => read.promise);
    botRead = lookup;
    flushSync(() => dispatch({ type: "decideRequest", threadId: "thread", requestId: action, behavior: "allow", openCreatedBot: true }));
    await settle();
    expect(lookup).toHaveBeenCalledTimes(1);
    const id = action === "duplicate" ? "copy" : "other-group";
    flushSync(() => dispatch(action === "duplicate"
      ? { type: "botAdded", bot: { ...bot, id, threadId: "copy-thread", messages: [] } }
      : { type: "createGroup", memberIds: [bot.id] }));
    await settle();
    expect(seen.selectedId).toBe(id);
    read.resolve(await json({ bot: { ...bot, id: "new-bot", threadId: "new-thread", messages: [] } }));
    await settle();
    try {
      expect(seen.selectedId).toBe(id);
      expect(writes).not.toContain("/api/bots/new-bot/read");
    } finally {
      flushSync(() => dispatch({ type: "select", id: bot.id }));
    }
  });

  it("waits for the bot to be readable before selecting it", async () => {
    let release!: (response: Response) => void;
    decision = () => json({ routingState: "dispatched", result: { state: "applied", bots: [{ id: "new-bot", action: "created" }] } });
    botRead = () => new Promise(resolve => { release = resolve; });
    flushSync(() => dispatch({ type: "decideRequest", threadId: "thread", requestId: "available", behavior: "allow", openCreatedBot: true }));
    await settle();
    expect(seen.selectedId).not.toBe("new-bot");
    const created = { ...bot, id: "new-bot", threadId: "new-thread", tasks: [{ threadId: "new-thread", title: "Thread", createdAt: 1 }], messages: [] };
    release(new Response(JSON.stringify({ bot: created }), { status: 200 }));
    await settle();
    expect(seen.selectedId).toBe("new-bot");
    expect(seen.bots.some(candidate => candidate.id === "new-bot")).toBe(true);
  });
});

it("posts a handoff decision only once across two cards, then accepts a retry after refusal", async () => {
  let release!: (response: Response) => void;
  decision = () => new Promise(resolve => { release = resolve; });
  const onError = vi.fn();
  const send = () => dispatch({ type: "decideRequest", threadId: "thread", requestId: "handoff", behavior: "allow", openCreatedBot: true, onError });
  flushSync(() => { send(); send(); });
  await settle();
  expect(writes.filter(path => path.endsWith("/respond"))).toHaveLength(1);
  const key = JSON.stringify(["thread", "handoff"]);
  expect(seen.workDecisions?.get(key)?.phase).toBe("pending");
  flushSync(() => dispatch({ type: "select", id: "bot" }));
  release(await json({ error: "Transfer unavailable" }, 409));
  await settle();
  expect(onError).toHaveBeenCalledOnce();
  expect(seen.error).toBeNull();
  expect(seen.workDecisions?.get(key)).toEqual({ phase: "failed", error: onError.mock.calls[0][0] });
  const result = { state: "applied", bots: [], newTeams: [] };
  decision = () => json({ ok: true, result });
  flushSync(send);
  await settle();
  expect(writes.filter(path => path.endsWith("/respond"))).toHaveLength(2);
  expect(seen.workDecisions?.get(key)).toEqual({ phase: "applied", result });
});

it.each([
  ["not-settled", { settlementPending: true, message: "Still processing" }],
  ["interrupted", { routingState: "interrupted" }],
] as const)("scopes a %s routing warning to the original offer after navigation", async (requestId, response) => {
  let release!: (response: Response) => void;
  decision = () => new Promise(resolve => { release = resolve; });
  const send = () => dispatch({ type: "decideRequest", threadId: "thread", requestId, behavior: "allow", openCreatedBot: true });
  flushSync(send);
  await settle();
  flushSync(() => dispatch({ type: "select", id: "bot" }));
  release(await json(response));
  await settle();
  expect(seen.workDecisions?.get(JSON.stringify(["thread", requestId]))).toEqual({ phase: "applied", error: expect.any(String) });
  expect(seen.error).toBeNull();
  flushSync(send);
  await settle();
  expect(writes.filter(path => path.endsWith("/respond"))).toHaveLength(1);
});

it.each(["allow", "deny"] as const)("keeps the %s response until the live card catches up", async behavior => {
  const requestId = "before-stream-" + behavior;
  const result = { state: behavior === "allow" ? "applied" : "denied", bots: [], newTeams: [] };
  decision = () => json({ ok: true, result });
  const send = () => dispatch({ type: "decideRequest", threadId: "thread", requestId, behavior, openCreatedBot: behavior === "allow" });
  flushSync(send);
  await settle();
  flushSync(send);
  await settle();
  expect(writes.filter(path => path.endsWith("/respond"))).toHaveLength(1);
  const key = JSON.stringify(["thread", requestId]);
  expect(seen.workDecisions?.get(key)).toEqual({ phase: "applied", result });
  flushSync(() => dispatch({ type: "workDecision", key }));
  expect(seen.workDecisions?.has(key)).toBe(false);
});
