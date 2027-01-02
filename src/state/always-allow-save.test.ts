// Modified for StartupBot.
// @vitest-environment happy-dom
import { createElement, type Dispatch } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, AppState, BotAnnouncement, Message, OptionCardData } from "./store";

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
let forkRead: (() => Promise<Response>) | undefined;
let listRead: (() => Promise<Response>) | undefined;
let createGroupRequest: (() => Promise<Response>) | undefined;
let createBotRequest: (() => Promise<Response>) | undefined;
let patchCreatedBot: (() => Promise<Response>) | undefined;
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
    if (path === "/api/bots/bot/tasks/thread/forks" && forkRead) return forkRead();
    if (path.startsWith("/api/threads/beside/messages?")) return json({ messages: [], hasMore: false, activeLeafId: null });
    if (path === "/api/bot-defaults") return json({ defaults: { profile: {}, memory: {}, skills: [], routines: [] },
      modelSelection: { instanceId: "fake", model: "m" }, suggestedName: "Scout" });
    if (path === "/api/bots" && options?.method === "POST" && createBotRequest) return createBotRequest();
    if (path.startsWith("/api/bots/copy-") && options?.method === "PATCH" && patchCreatedBot) return patchCreatedBot();
    if (path === "/api/groups" && options?.method === "POST") {
      if (createGroupRequest) return createGroupRequest();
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
  createGroupRequest = createBotRequest = patchCreatedBot = undefined;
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
      delayed.resolve(await json({ bot: { ...bot, id: "new-bot", threadId: "new-thread", tasks: [{ threadId: "new-thread", title: "Thread", createdAt: 1 }], messages: [] } }));
      await vi.advanceTimersByTimeAsync(10);
      expect(seen.selectedId).toBe("bot");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not open a bot when its transcript snapshot is missing", async () => {
    decision = () => json({ routingState: "dispatched", result: { state: "applied", bots: [{ id: "new-bot", action: "created" }] } });
    botRead = () => json({ bot: { ...bot, id: "new-bot", threadId: "new-thread", tasks: [{ threadId: "new-thread", title: "Thread", createdAt: 1 }], messages: undefined } });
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

  describe.each(["decision", "transcript"])("while the %s is pending", phase => {
    const panels = {
      settings: "toggleSettings", computer: "toggleComputer", inspector: "toggleInspector",
      activity: "toggleActivity", notifications: "toggleNotifications", appSettings: "toggleAppSettings",
      plugins: "togglePlugins", shortcuts: "toggleShortcuts", tour: "toggleTour", welcome: "toggleWelcome", cloudHelp: "cloudHowTo",
    } as const;
    it.each(["fork", "fork then close", "fork request", "stream", "empty close", "cloud plan",
      "bot section", "app section", "plugin surface", "branch", "search hit",
      "data result", "sign in", "plugin search", "cloud link", "phone pairing", "main branch", "main stream", "main unchanged", ...Object.keys(panels)])(
      "respects %s without repeating the handoff", async surface => {
        const late = Promise.withResolvers<Response>();
        const fork = Promise.withResolvers<Response>();
        const requestId = `${phase}:${surface}`;
        const workOffer: OptionCardData = {
          title: "Work", subtitle: "Details", options: ["Create", "Cancel"], requestId,
          teamSetupRequest: {
            version: 1, requestId, botId: bot.id, threadId: bot.threadId, reason: "Work", createdAt: 1,
            requesterRevision: "r1", newTeams: [], workBotOffer: { icon: "box", topic: "Work", sourceMessageId: "source" },
            operations: [{ action: "create", botId: "new-bot", threadId: "new-thread", fields: { name: "Jade" } }],
          },
        };
        const result = { state: "applied", bots: [{ id: "new-bot", name: "Jade", action: "created" }], newTeams: [] };
        const receipt = { ...workOffer, teamSetupRequest: { ...workOffer.teamSetupRequest, result } };
        const answer = { routingState: "dispatched", result };
        const target = { bot: { ...bot, id: "new-bot", threadId: "new-thread", tasks: [{ threadId: "new-thread", title: "Thread", createdAt: 1 }], messages: [] } };
        const panel = panels[surface as keyof typeof panels];
        const allowOpen = ["stream", "empty close", "main stream", "main unchanged"].includes(surface);
        const mainBranch = ["main branch", "main stream", "main unchanged"].includes(surface);
        const waitingOnDecision = phase === "decision";
        const openFork = () => flushSync(() => dispatch({ type: "openForkPanel", kind: "bot", ownerId: bot.id, threadId: "beside" }));
        decision = () => waitingOnDecision ? late.promise : json(answer);
        const lookup = vi.fn(() => waitingOnDecision ? json(target) : late.promise);
        botRead = lookup;
        forkRead = () => fork.promise;
        try {
          flushSync(() => dispatch({ type: "select", id: bot.id }));
          if (mainBranch) flushSync(() => dispatch({ type: "botAdded", bot: { ...bot, activeLeafId: "approval",
            messages: [approval, { id: "branch-alt", role: "user", kind: "text", text: "Other branch", at: 2 }] } }));
          if (surface === "stream" || surface === "branch" || surface === "search hit") openFork();
          if (surface === "bot section") flushSync(() => dispatch({ type: "toggleSettings", open: true, section: "overview" }));
          if (surface === "app section") flushSync(() => dispatch({ type: "toggleAppSettings", open: true, section: "overview" }));
          if (surface === "plugin surface" || surface === "plugin search") flushSync(() => dispatch({ type: "togglePlugins", open: true, surface: "apps" }));
          if (surface === "data result" || surface === "sign in") flushSync(() => dispatch({ type: "toggleComputer", open: true }));
          if (surface === "cloud link") flushSync(() => dispatch({ type: "toggleAppSettings", open: true, section: "cloudAccount" }));
          if (surface === "phone pairing") flushSync(() => dispatch({ type: "toggleAppSettings", open: true, section: "phone" }));
          flushSync(() => dispatch({ type: "decideRequest", threadId: bot.threadId, requestId, workOffer, behavior: "allow", openCreatedBot: true }));
          await settle();
          expect(lookup).toHaveBeenCalledTimes(waitingOnDecision ? 0 : 1);
          expect(writes.filter(path => path.endsWith("/respond"))).toEqual(["/api/threads/thread/respond"]);
          if (panel) flushSync(() => dispatch({ type: panel, open: true }));
          if (surface === "cloud plan") flushSync(() => dispatch({ type: "openCloudAdd", source: "app_settings" }));
          if (surface === "fork" || surface === "fork then close") openFork();
          if (surface === "empty close" || surface === "fork then close") flushSync(() => dispatch({ type: "closeForkPanel" }));
          if (surface === "bot section") flushSync(() => dispatch({ type: "toggleSettings", open: true, section: "memory" }));
          if (surface === "app section") flushSync(() => dispatch({ type: "toggleAppSettings", open: true, section: "privacy" }));
          if (surface === "plugin surface") flushSync(() => dispatch({ type: "togglePlugins", open: true, surface: "mcp" }));
          if (surface === "plugin search") flushSync(() => dispatch({ type: "togglePlugins", open: true, surface: "apps", search: "fixture app" }));
          if (surface === "data result") flushSync(() => dispatch({ type: "openDataResult", botId: bot.id, cardId: "data-card" }));
          if (surface === "sign in") flushSync(() => dispatch({ type: "openSignIn", botId: bot.id, messageId: "signin", url: "https://example.invalid/", site: "fixture", place: "local" }));
          if (surface === "cloud link") flushSync(() => dispatch({ type: "toggleAppSettings", open: true, section: "cloudAccount", cloudLink: true }));
          if (surface === "phone pairing") flushSync(() => dispatch({ type: "toggleAppSettings", open: true, section: "phone", phonePairing: true }));
          if (surface === "branch") flushSync(() => dispatch({ type: "forkPanelActive", threadId: "beside", activeLeafId: "updated" }));
          if (surface === "search hit") flushSync(() => dispatch({ type: "focusMessage", threadId: "beside", messageId: "hit" }));
          if (surface === "stream") {
            FixtureEventSource.opened[0].send({ kind: "thread", threadId: "beside", activeLeafId: "updated" });
            await vi.waitFor(() => expect(seen.forkPanel?.activeLeafId).toBe("updated"));
          }
          if (surface === "main branch" || surface === "main unchanged") {
            flushSync(() => dispatch({ type: "switchBranch", botId: bot.id, threadId: bot.threadId,
              messageId: surface === "main branch" ? "branch-alt" : "approval" }));
            expect(seen.bots.find(item => item.id === bot.id)?.activeLeafId).toBe(surface === "main branch" ? "branch-alt" : "approval");
          }
          if (surface === "main stream") {
            FixtureEventSource.opened[0].send({ kind: "thread", threadId: bot.threadId, activeLeafId: "branch-alt" });
            await vi.waitFor(() => expect(seen.bots.find(item => item.id === bot.id)?.activeLeafId).toBe("branch-alt"));
          }
          if (surface === "fork request") {
            flushSync(() => dispatch({ type: "forkMessage", kind: "bot", ownerId: bot.id, threadId: bot.threadId }));
            await settle();
            expect(writes).toContain("/api/bots/bot/tasks/thread/forks");
          }
          expect(seen.selectedId).toBe(bot.id);
          late.resolve(await json(waitingOnDecision ? answer : target));
          await settle();
          expect(seen.workDecisions?.get(JSON.stringify([bot.threadId, requestId]))).toEqual({
            phase: "applied", routingState: "dispatched", result, receipt,
          });
          expect(writes.filter(path => path.endsWith("/respond"))).toEqual(["/api/threads/thread/respond"]);
          expect(seen.selectedId).toBe(allowOpen ? "new-bot" : bot.id);
          expect(writes.includes("/api/bots/new-bot/read")).toBe(allowOpen);
          if (surface === "fork") expect(seen.forkPanel).toMatchObject({ threadId: "beside", loadFailed: false });
          if (surface === "data result") expect(seen.dataResultFocus).toMatchObject({ botId: bot.id, id: "data-card" });
          if (surface === "sign in") expect(seen.signInFocus).toMatchObject({ botId: bot.id, messageId: "signin" });
          if (surface === "plugin search") expect(seen.pluginsSearch).toBe("fixture app");
          if (surface === "cloud link") expect(seen.appSettingsCloudLink).toBeGreaterThan(0);
          if (surface === "phone pairing") expect(seen.appSettingsPhonePairing).toBeGreaterThan(0);
          if (surface === "main branch") expect(seen.bots.find(item => item.id === bot.id)?.activeLeafId).toBe("branch-alt");
        } finally {
          late.resolve(await json(waitingOnDecision ? answer : target));
          fork.resolve(await json({ task: { threadId: "beside" } }));
          await settle();
          forkRead = undefined;
          if (surface === "cloud plan") flushSync(() => dispatch({ type: "closeCloudAdd" }));
          if (panel) flushSync(() => dispatch({ type: panel, open: false }));
          if (surface === "bot section") flushSync(() => dispatch({ type: "toggleSettings", open: false, section: "overview" }));
          if (surface === "app section") flushSync(() => dispatch({ type: "toggleAppSettings", open: false, section: "overview" }));
          if (surface === "plugin surface" || surface === "plugin search") flushSync(() => dispatch({ type: "togglePlugins", open: false, surface: "apps" }));
          if (surface === "data result" || surface === "sign in") flushSync(() => dispatch({ type: "toggleComputer", open: false }));
          if (surface === "cloud link" || surface === "phone pairing") flushSync(() => dispatch({ type: "toggleAppSettings", open: false, section: "overview" }));
          if (mainBranch) flushSync(() => dispatch({ type: "botAdded", bot: { ...bot, messages: [approval] } }));
          flushSync(() => dispatch({ type: "select", id: bot.id }));
        }
      },
    );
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
      ? { type: "botAdded", bot: { ...bot, id, threadId: "copy-thread", tasks: [{ threadId: "copy-thread", title: "Copy", createdAt: 1 }], messages: [] } }
      : { type: "createGroup", memberIds: [bot.id] }));
    await settle();
    expect(seen.selectedId).toBe(id);
    read.resolve(await json({ bot: { ...bot, id: "new-bot", threadId: "new-thread", tasks: [{ threadId: "new-thread", title: "Thread", createdAt: 1 }], messages: [] } }));
    await settle();
    try {
      expect(seen.selectedId).toBe(id);
      expect(writes).not.toContain("/api/bots/new-bot/read");
    } finally {
      flushSync(() => dispatch({ type: "select", id: bot.id }));
    }
  });

  describe.each(["decision", "transcript"])("while creating another conversation and the %s is pending", phase => {
    it.each(["duplicate", "group", "new bot", "preserved new bot", "missing duplicate", "empty group", "failed duplicate", "failed group"])(
      "honors the focus of %s before the creation response", async kind => {
        const late = Promise.withResolvers<Response>();
        const creation = Promise.withResolvers<Response>();
        const requestId = `create:${phase}:${kind}`;
        const workOffer: OptionCardData = {
          title: "Work", subtitle: "Details", options: ["Create", "Cancel"], requestId,
          teamSetupRequest: {
            version: 1, requestId, botId: bot.id, threadId: bot.threadId, reason: "Work", createdAt: 1,
            requesterRevision: "r1", newTeams: [], workBotOffer: { icon: "box", topic: "Work", sourceMessageId: "source" },
            operations: [{ action: "create", botId: "new-bot", threadId: "new-thread", fields: { name: "Jade" } }],
          },
        };
        const result = { state: "applied", bots: [{ id: "new-bot", name: "Jade", action: "created" }], newTeams: [] };
        const receipt = { ...workOffer, teamSetupRequest: { ...workOffer.teamSetupRequest, result } };
        const answer = { routingState: "dispatched", result };
        const target = { bot: { ...bot, id: "new-bot", threadId: "new-thread", tasks: [{ threadId: "new-thread", title: "Thread", createdAt: 1 }], messages: [] } };
        const copyId = `copy-${phase}-${kind.replaceAll(" ", "-")}`, groupId = `group-${phase}-${kind.replaceAll(" ", "-")}`;
        const copy = { ...bot, id: copyId, threadId: copyId + "-thread", tasks: [{ threadId: copyId + "-thread", title: "Copy", createdAt: 1 }], messages: [] };
        const group = { id: groupId, threadId: groupId + "-thread", name: "Other", memberIds: [bot.id], messages: [] };
        const groupKind = kind.endsWith("group");
        const failed = kind.startsWith("failed");
        const selectedAfterCreation = groupKind ? group.id : copy.id;
        const willCreate = !["missing duplicate", "empty group"].includes(kind) && !failed;
        const willSelect = !["missing duplicate", "empty group", "preserved new bot"].includes(kind);
        const status = failed || kind === "empty group" ? 400 : 200;
        const creationResult = status === 400 ? { error: "Fixture refused creation" } : groupKind ? { group } : { bot: copy };
        const waitingOnDecision = phase === "decision";
        decision = () => waitingOnDecision ? late.promise : json(answer);
        const lookup = vi.fn(() => waitingOnDecision ? json(target) : late.promise);
        botRead = lookup;
        const create = vi.fn(() => creation.promise);
        if (groupKind) createGroupRequest = create;
        else { createBotRequest = create; patchCreatedBot = () => json({ bot: copy }); }
        try {
          flushSync(() => dispatch({ type: "select", id: bot.id }));
          flushSync(() => dispatch({ type: "decideRequest", threadId: bot.threadId, requestId, workOffer, behavior: "allow", openCreatedBot: true }));
          await settle();
          expect(lookup).toHaveBeenCalledTimes(waitingOnDecision ? 0 : 1);
          expect(writes.filter(path => path.endsWith("/respond"))).toEqual(["/api/threads/thread/respond"]);
          flushSync(() => dispatch(groupKind ? { type: "createGroup", memberIds: kind === "empty group" ? [] : [bot.id] }
            : kind.endsWith("duplicate") ? { type: "duplicateBot", botId: kind === "missing duplicate" ? "missing" : bot.id }
              : { type: "newBot", preserveSelection: kind === "preserved new bot" }));
          if (kind === "missing duplicate") { await settle(); expect(create).not.toHaveBeenCalled(); }
          else await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
          expect(seen.selectedId).toBe(bot.id);
          late.resolve(await json(waitingOnDecision ? answer : target));
          await settle();
          expect(seen.workDecisions?.get(JSON.stringify([bot.threadId, requestId]))).toEqual({ phase: "applied", routingState: "dispatched", result, receipt });
          expect(writes.filter(path => path.endsWith("/respond"))).toEqual(["/api/threads/thread/respond"]);
          expect(seen.selectedId).toBe(willSelect ? bot.id : "new-bot");
          expect(writes.filter(path => path === "/api/bots/new-bot/read")).toHaveLength(willSelect ? 0 : 1);
          expect(lookup).toHaveBeenCalledTimes(willSelect && waitingOnDecision ? 0 : 1);
          creation.resolve(await json(creationResult, status));
          if (willCreate) await vi.waitFor(() => expect(groupKind ? seen.groups.some(item => item.id === group.id)
            : seen.bots.some(item => item.id === copy.id)).toBe(true));
          await settle();
          expect(seen.selectedId).toBe(willSelect ? failed ? bot.id : selectedAfterCreation : "new-bot");
          expect(writes.filter(path => path.endsWith("/respond"))).toEqual(["/api/threads/thread/respond"]);
          expect(writes.filter(path => path === "/api/bots/new-bot/read")).toHaveLength(willSelect ? 0 : 1);
        } finally {
          late.resolve(await json(waitingOnDecision ? answer : target));
          creation.resolve(await json(creationResult, status));
          await settle();
          createGroupRequest = createBotRequest = patchCreatedBot = undefined;
          flushSync(() => dispatch({ type: "select", id: bot.id }));
        }
      },
    );
  });

  describe.each(["duplicate", "group", "new bot"])("when %s creation started first", kind => {
    it.each(["chat", "handoff"])("does not replace the newer %s with its late creation", async newer => {
      const create = Promise.withResolvers<Response>(), late = Promise.withResolvers<Response>();
      const requestId = `newer:${kind}:${newer}`;
      const copyId = `copy-reverse-${kind.replaceAll(" ", "-")}-${newer}`, groupId = `group-reverse-${kind}-${newer}`;
      const copy = { ...bot, id: copyId, threadId: copyId + "-thread", tasks: [{ threadId: copyId + "-thread", title: "Copy", createdAt: 1 }], messages: [] };
      const group = { id: groupId, threadId: groupId + "-thread", name: "Other", memberIds: [bot.id], messages: [] };
      const created = kind === "group" ? { group } : { bot: copy };
      const workResult = { state: "applied", bots: [{ id: "new-bot", action: "created" }] };
      const response = { routingState: "dispatched", result: workResult };
      const lookup = vi.fn(() => json({ bot: { ...bot, id: "new-bot", threadId: "new-thread", tasks: [{ threadId: "new-thread", title: "Thread", createdAt: 1 }], messages: [] } }));
      decision = () => late.promise;
      botRead = lookup;
      const pending = vi.fn(() => create.promise), onCreated = vi.fn();
      if (kind === "group") createGroupRequest = pending;
      else { createBotRequest = pending; patchCreatedBot = () => json({ bot: copy }); }
      try {
        flushSync(() => dispatch({ type: "select", id: bot.id }));
        flushSync(() => dispatch(kind === "group" ? { type: "createGroup", memberIds: [bot.id] }
          : kind === "duplicate" ? { type: "duplicateBot", botId: bot.id } : { type: "newBot", onCreated }));
        await vi.waitFor(() => expect(pending).toHaveBeenCalledOnce());
        if (newer === "chat") {
          flushSync(() => dispatch({ type: "botAdded", bot: { ...bot, id: "other-chat", threadId: "other-chat-thread", messages: [] }, preserveSelection: true }));
          flushSync(() => dispatch({ type: "select", id: "other-chat" }));
        } else {
          flushSync(() => dispatch({ type: "decideRequest", threadId: bot.threadId, requestId, behavior: "allow", openCreatedBot: true }));
          await settle();
          expect(writes.filter(path => path.endsWith("/respond"))).toEqual(["/api/threads/thread/respond"]);
        }
        create.resolve(await json(created));
        await vi.waitFor(() => expect(kind === "group" ? seen.groups.some(item => item.id === group.id) : seen.bots.some(item => item.id === copy.id)).toBe(true));
        if (kind === "new bot") await vi.waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
        await settle();
        expect(seen.selectedId).toBe(newer === "chat" ? "other-chat" : bot.id);
        if (newer === "handoff") {
          late.resolve(await json(response));
          await settle();
          expect(seen.workDecisions?.get(JSON.stringify([bot.threadId, requestId]))).toMatchObject({ phase: "applied", result: workResult });
          expect(seen.selectedId).toBe("new-bot");
          expect(writes.filter(path => path === "/api/bots/new-bot/read")).toHaveLength(1);
          expect(writes.filter(path => path.endsWith("/respond"))).toEqual(["/api/threads/thread/respond"]);
        }
      } finally {
        create.resolve(await json(created));
        late.resolve(await json(response));
        await settle();
        createGroupRequest = createBotRequest = patchCreatedBot = undefined;
        flushSync(() => dispatch({ type: "select", id: bot.id }));
      }
    });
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
