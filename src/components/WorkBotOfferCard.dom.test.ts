// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import type { Message, OptionCardData } from "@/state/store";
import { WorkBotOfferCard } from "./WorkBotOfferCard";
import { WorkBotRoutingStatus } from "./WorkBotRoutingStatus";
import { setLocale, t } from "@/lib/i18n";

const dispatched = vi.hoisted(() => vi.fn());
const access = vi.hoisted(() => ({ ownerOrAdmin: true as boolean | null, guest: false }));
const workDecisions = vi.hoisted(() => new Map<string, { phase: string; error?: string; navigationError?: string; result?: object; receipt?: object; routing?: object; routingState?: string; verification?: string; checking?: boolean; legacyDecline?: true }>());
const panel = vi.hoisted(() => ({ forkPanel: undefined as object | undefined }));
const bots = vi.hoisted(() => [] as { id: string; hidden?: boolean; threadId?: string; switchingTo?: string; messages?: object[]; tasks?: { threadId: string }[] }[]);
beforeEach(() => { panel.forkPanel = undefined; access.ownerOrAdmin = true; access.guest = false; bots.length = 0; dispatched.mockClear(); workDecisions.clear(); });
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { bots, workDecisions, ...panel }, dispatch: dispatched }) }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => access.ownerOrAdmin }));
vi.mock("@/lib/cloud-guest", () => ({ useCloudGuest: () => access.guest }));

it("shows a clear keyboard-operable continue-here choice when files cannot be transferred", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("vi");
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const card = { title: "Tạo bot?", options: ["Tạo bot và giao việc", "Cancel"], requestId: "request", teamSetupRequest: { workBotOffer: { icon: "box", topic: "Việc thử", contextBlock: "files" } } } as OptionCardData;
  try {
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "thread" })));
    expect(container.textContent).toContain("Chưa thể chuyển an toàn tệp");
    expect(container.textContent).not.toContain("Tạo bot và giao việc");
    const button = [...container.querySelectorAll("button")].find(element => element.textContent === "Tiếp tục tại đây")!;
    button.focus();
    expect(document.activeElement).toBe(button);
    await act(async () => button.click());
    expect(dispatched).toHaveBeenCalledExactlyOnceWith({ type: "decideRequest", threadId: "thread", requestId: "request", behavior: "deny", openCreatedBot: false });
  } finally { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
});

it("keeps a failed handoff on its own card, excludes concurrent choices and allows a retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const card = { title: "New agent", options: ["Create", "Cancel"], requestId: "first" } as OptionCardData;
  const render = (threadId: string, answered?: string) => act(async () =>
    root.render(createElement(WorkBotOfferCard, { card: { ...card, answered }, threadId, key: threadId })));
  const key = JSON.stringify(["alpha", "first"]);
  try {
    workDecisions.set(key, { phase: "pending" });
    await render("alpha");
    const [create, decline] = Array.from(container.querySelectorAll("button"));
    expect(create.disabled && decline.disabled).toBe(true);
    await render("beta");
    setLocale("vi");
    for (const [error, message] of [["Failed to fetch", "Không thể kết nối"], ["503 Service Unavailable", "Dịch vụ hiện đang bận"]]) {
      workDecisions.set(key, { phase: "failed", error });
      await render("alpha");
      expect(container.querySelector("[role=alert]")?.textContent).toContain(message);
      expect(container.textContent).not.toContain(error);
    }
    workDecisions.set(key, { phase: "uncertain", error: "Check this handoff" });
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Check this handoff");
    expect(Array.from(container.querySelectorAll("button")).map(button => button.textContent)).toEqual(["Làm mới"]);
    workDecisions.set(key, { phase: "failed", error: "Transfer failed" });
    await render("beta");
    expect(container.querySelector("[role=alert]")).toBeNull();
    await render("alpha");
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Transfer failed");
    await act(async () => container.querySelector("button")!.click());
    expect(dispatched).toHaveBeenCalledExactlyOnceWith({ type: "decideRequest", threadId: "alpha", requestId: "first", behavior: "allow", openCreatedBot: true });
    await render("alpha", "approved");
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(dispatched).toHaveBeenLastCalledWith({ type: "workDecision", key, expected: workDecisions.get(key) });
    workDecisions.set(key, { phase: "applied", result: { state: "applied", bots: [{ action: "created", name: "Mango" }] } });
    await render("alpha");
    expect(container.textContent).toContain("Mango");
    expect(container.querySelector("button")).toBeNull();
    workDecisions.set(key, { phase: "applied", error: "Still processing" });
    await render("alpha", "approved");
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Still processing");
    expect(container.querySelector("button")).toBeNull();
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it.each(["cloud", "s01efab23"])("opens a recovered %s agent from its card only on explicit selection", async place => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  const container = document.createElement("div");
  const root = createRoot(container);
  const threadId = `${place}:alpha`;
  const card: OptionCardData = { title: "Create", subtitle: "Details", options: ["Create", "Cancel"], requestId: "first" };
  card.teamSetupRequest = {
    version: 1, requestId: "first", botId: "host", threadId: "alpha", reason: "Work", createdAt: 1,
    requesterRevision: "r1", operations: [{ action: "create", botId: "new", threadId: "plan", fields: {} }], newTeams: [],
  };
  const render = async (id: string, verification?: string) => {
    const result = { state: "applied", bots: [{ id, action: "created", name: "Mango" }], newTeams: [] };
    workDecisions.set(JSON.stringify([threadId, "first"]), { phase: "applied", result, verification });
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId, messageId: "item" })));
    return container.querySelector('[role="status"] button');
  };
  try {
    for (const owner of [null, false]) {
      access.ownerOrAdmin = owner;
      expect(await render("new")).toBeNull();
    }
    access.ownerOrAdmin = true;
    access.guest = true;
    expect(await render("new")).toBeNull();
    access.guest = false;
    expect(await render("sffffffff:new")).toBeNull();
    expect(await render(`${place}:sffffffff:new`)).toBeNull();
    expect(await render("new", "unknown")).toBeNull();
    bots.push({ id: `${place}:new`, hidden: true });
    expect(await render("new")).toBeNull();
    bots.length = 0;
    for (const id of ["new", `${place}:new`]) {
      const button = await render(id) as HTMLButtonElement;
      expect(button?.textContent).toContain("Mango");
      expect(dispatched).not.toHaveBeenCalled();
      await act(async () => { button.click(); button.click(); });
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(dispatched).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        type: "openCreatedWorkBot", threadId, id: `${place}:new`, targetThreadId: `${place}:plan`, onSettled: expect.any(Function),
      }));
      await act(async () => dispatched.mock.calls[0]![0].onSettled(false, "overtaken"));
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(button.getAttribute("aria-busy")).toBe("false");
      expect(button.getAttribute("aria-disabled")).toBe("false");
      dispatched.mockClear();
      await act(async () => button.click());
      await act(async () => dispatched.mock.calls[0]![0].onSettled(false));
      expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/unavailable/i);
      expect(button.getAttribute("aria-disabled")).toBe("false");
      await act(async () => button.click());
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(dispatched).toHaveBeenCalledTimes(2);
      const retry = dispatched.mock.calls[1]![0];
      expect(retry.type).toBe("openCreatedWorkBot");
      access.guest = true;
      expect(await render(id)).toBeNull();
      expect(retry.signal.aborted).toBe(true);
      access.guest = false;
      dispatched.mockClear();
    }
    const id = `${place}:new`;
    bots.push({ id, threadId: `${place}:other` });
    expect(await render(id)).toBeNull();
    bots[0].tasks = [{ threadId: `${place}:plan` }];
    const planned = await render(id) as HTMLButtonElement;
    await act(async () => planned.click());
    expect(dispatched).toHaveBeenCalledExactlyOnceWith({ type: "switchTask", botId: id, threadId: `${place}:plan` });
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it.each(["", "cloud:", "s01efab23:"])("supersedes a pending switch away from the approved conversation (prefix %j)", async prefix => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const id = prefix + "new", planned = prefix + "a", other = prefix + "b";
  const card: OptionCardData = {
    title: "Create", subtitle: "Details", options: [], requestId: "first",
    teamSetupRequest: {
      version: 1, requestId: "first", botId: "host", threadId: "origin", reason: "Work", createdAt: 1,
      requesterRevision: "r1", operations: [{ action: "create", botId: "new", threadId: "a", fields: {} }], newTeams: [],
      result: { state: "applied", bots: [{ action: "created", id: "new", name: "Mango" }], newTeams: [] },
    },
  };
  const open = async () => {
    dispatched.mockClear();
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: prefix + "origin" })));
    await act(async () => container.querySelector("button")!.click());
  };
  try {
    bots.push({ id, threadId: planned, switchingTo: other });
    await open();
    expect(dispatched).toHaveBeenCalledExactlyOnceWith({ type: "switchTask", botId: id, threadId: planned });
    bots[0].tasks = [{ threadId: planned }, { threadId: other }];
    await open();
    expect(dispatched).toHaveBeenCalledExactlyOnceWith({ type: "switchTask", botId: id, threadId: planned });
    bots[0].switchingTo = planned;
    await open();
    expect(dispatched).toHaveBeenCalledExactlyOnceWith({ type: "select", id });
    delete bots[0].switchingTo;
    await open();
    expect(dispatched).toHaveBeenCalledExactlyOnceWith({ type: "select", id });
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it("removes a stale navigation warning when the created bot arrives and preserves settlement warnings", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const result = { state: "applied", bots: [{ id: "new", action: "created", name: "Mango" }] };
  const card = { answered: "approved", requestId: "first", teamSetupRequest: { result } } as OptionCardData;
  const render = () => act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha" })));
  const key = JSON.stringify(["alpha", "first"]);
  try {
    workDecisions.set(key, { phase: "applied", result, navigationError: "Unavailable" });
    bots.push({ id: "other" }, { id: "new", hidden: true });
    await render();
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Unavailable");
    expect(dispatched).not.toHaveBeenCalled();
    bots[1].hidden = false;
    await render();
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(dispatched).toHaveBeenCalledWith({ type: "workDecision", key, expected: workDecisions.get(key) });
    await act(async () => container.querySelector("button")!.click());
    expect(dispatched).toHaveBeenLastCalledWith({ type: "select", id: "new" });
    workDecisions.set(key, { phase: "applied", result, error: "Still processing" });
    await render();
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Still processing");
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it.each(["pending", "applied", "moved"])("preserves keyboard position when checking a handoff (%s)", async mode => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("vi");
  const container = document.body.appendChild(document.createElement("div"));
  const outside = document.body.appendChild(document.createElement("button"));
  const root = createRoot(container);
  const key = JSON.stringify(["alpha", "first"]);
  const card = { title: "New agent", options: ["Create", "Cancel"], requestId: "first" } as OptionCardData;
  const render = () => act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
  try {
    workDecisions.set(key, { phase: "uncertain", error: "Check" });
    await render();
    const refresh = container.querySelector("button")!;
    refresh.focus();
    if (mode === "moved") outside.focus();
    if (mode === "applied") {
      const result = { state: "applied", bots: [{ id: "created", action: "created", name: "Mango" }] };
      bots.push({ id: "created" });
      workDecisions.set(key, { phase: "applied", result, verification: "unknown" });
      await render();
      expect(container.querySelectorAll("button")).toHaveLength(2);
      expect(document.activeElement).toBe(refresh);
      workDecisions.set(key, { phase: "applied", result });
    } else workDecisions.delete(key);
    await render();
    expect(document.activeElement).toBe(mode === "moved" ? outside : container.querySelector("button"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    outside.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps a confirmed Continue here offer recoverable without showing Cancelled", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const key = JSON.stringify(["alpha", "first"]);
  const card: OptionCardData = {
    answered: "deny", title: "Work", subtitle: "Details", options: ["Create", "Cancel"], requestId: "first",
    teamSetupRequest: {
      version: 1, requestId: "first", botId: "host", threadId: "alpha", reason: "Work", createdAt: 1,
      requesterRevision: "r1", operations: [], newTeams: [],
      workBotOffer: { icon: "box", topic: "Work", sourceMessageId: "source" },
      result: { state: "denied", bots: [], newTeams: [] },
    },
  };
  try {
    const renderDecline = async () => {
      await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
      expect(container.textContent).toMatch(/cancelled/i);
      expect(container.textContent).not.toMatch(/Refresh|Continue here/);
      expect(dispatched).not.toHaveBeenCalled();
    };
    bots.push({ id: "host", threadId: "alpha", messages: [{ id: "source" }] });
    await renderDecline();
    for (const routingState of ["dispatched", "held_for_review"]) {
      workDecisions.set(key, { phase: "applied", result: card.teamSetupRequest!.result, routingState });
      await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
      expect(container.querySelector('[role="status"]')?.textContent).toContain(routingState === "dispatched" ? "Continue here" : "waiting for review");
      expect(container.textContent).not.toMatch(/cancelled|refresh/i);
      expect(dispatched).not.toHaveBeenCalled();
    }
    workDecisions.set(key, { phase: "applied", receipt: card, verification: "dispatching" });
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
    expect(container.textContent).toContain("Refresh");
    expect(container.textContent).not.toMatch(/cancelled/i);
    expect(dispatched).not.toHaveBeenCalled();
    bots.length = 0;
    workDecisions.set(key, { phase: "applied", receipt: card, legacyDecline: true });
    await renderDecline();
    const routing = { requestId: "first", state: "dispatching", sourceBotId: "host", targetBotId: "host", targetThreadId: "alpha" };
    bots.push({ id: "host", threadId: "alpha", messages: [{ id: "source", workBotRouting: routing }] });
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
    expect(dispatched).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: "workDecision", key, expected: workDecisions.get(key),
      decision: expect.objectContaining({ verification: "dispatching", routing }),
    }));
    workDecisions.set(key, dispatched.mock.calls[0]![0].decision);
    dispatched.mockClear();
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
    expect(container.textContent).toContain("Sending the work");
    expect(container.querySelector("button")?.textContent).toBe("Refresh");
    expect(container.textContent).not.toMatch(/cancelled/i);
    bots.length = 0;
    workDecisions.set(key, { phase: "uncertain", error: "Offline" });
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
    expect(container.textContent).toContain("Refresh");
    expect(container.textContent).not.toMatch(/cancelled/i);
    expect(dispatched).not.toHaveBeenCalled();
    workDecisions.set(key, { phase: "applied", receipt: card, routing: { requestId: "first", targetBotId: "host", state: "dispatched" } });
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
    expect(container.querySelector("[role=status]")?.textContent).toContain("Continue here");
    expect(dispatched).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it.each([true, false])("recovers a paginated Continue here source after a successful response (reopened=%s)", async reopened => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  const container = document.createElement("div");
  const root = createRoot(container);
  const key = JSON.stringify(["alpha", "first"]);
  const result = { state: "denied" as const, bots: [], newTeams: [] };
  const card: OptionCardData = {
    title: "Create Mango?", subtitle: "Details", options: ["Create", "Cancel"], requestId: "first",
    teamSetupRequest: {
      version: 1, requestId: "first", botId: "host", threadId: "alpha", reason: "Work", createdAt: 1,
      requesterRevision: "r1", operations: [], newTeams: [],
      workBotOffer: { icon: "box", topic: "Work", sourceMessageId: "source" },
      ...(reopened && { result }),
    },
  };
  if (!reopened) workDecisions.set(key, { phase: "applied", result });
  const render = () => act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
  try {
    await render();
    expect(dispatched).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: "workDecision", key, expected: workDecisions.get(key),
      decision: expect.objectContaining({ phase: "applied", verification: "unknown", result,
        receipt: expect.objectContaining({ teamSetupRequest: expect.objectContaining({ result }) }) }),
    }));
    workDecisions.set(key, dispatched.mock.calls[0]![0].decision);
    await render();
    expect(container.querySelector("button")?.textContent).toBe("Refresh");
    expect(dispatched).toHaveBeenCalledTimes(1);
    bots.push({ id: "host", threadId: "alpha", messages: [{ id: "source", workBotRouting: {
      requestId: "first", targetBotId: "host", state: "dispatched",
    } }] });
    await render();
    expect(container.textContent).toContain("Continue here");
    expect(container.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(["denied", "applied"])("honors the POST receipt before a live %s routing patch", async state => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  const rootElement = document.createElement("div");
  const root = createRoot(rootElement);
  const continued = state === "denied";
  const key = JSON.stringify(["alpha", "first"]);
  const result = { state: continued ? "denied" as const : "applied" as const, bots: continued ? [] :
    [{ action: "created" as const, id: "new", name: "Mango" }], newTeams: [] };
  const card: OptionCardData = {
    requestId: "first", title: "Offer", subtitle: "Details", options: ["Create", "Cancel"],
    teamSetupRequest: {
      version: 1, requestId: "first", botId: "host", threadId: "alpha", reason: "Work", createdAt: 1,
      requesterRevision: "r1", operations: [], newTeams: [], result,
      workBotOffer: { icon: "box", topic: "Work", sourceMessageId: "source" },
    },
  };
  const source = (requestId: string) => ({ id: "source", role: "user", kind: "text", text: "Request",
    workBotRouting: { requestId, sourceBotId: "host", state: "waiting_choice" } }) as Message;
  const renderSource = async (threadId: string, requestId: string, targetThreadId?: string) => {
    const message = source(requestId);
    if (targetThreadId) message.workBotRouting!.targetThreadId = targetThreadId;
    await act(async () => root.render(createElement(WorkBotRoutingStatus, {
      message, botId: "host", threadId, dispatch: dispatched,
    })));
  };
  try {
    workDecisions.set(key, { phase: "applied", result, routingState: continued ? "dispatched" : "held_for_review" });
    bots.push({ id: "host", threadId: "alpha", messages: [source("first")] });
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
    expect(rootElement.textContent).toMatch(continued ? /Continue here/ : /waiting for review/i);
    expect(dispatched).not.toHaveBeenCalled();
    await renderSource("alpha", "first");
    expect(rootElement.querySelector("button")).toBeNull();
    await renderSource("alpha", "first", "cloud:other");
    expect(rootElement.querySelector("button")).not.toBeNull();
    await renderSource("beta", "first");
    expect(rootElement.querySelector("button")).not.toBeNull();
    await renderSource("alpha", "second");
    expect(rootElement.querySelector("button")).not.toBeNull();
    workDecisions.set(key, { phase: "applied", result, receipt: card, routing: {
      requestId: "first", sourceBotId: "host", state: continued ? "dispatched" : "held_for_review",
      targetBotId: continued ? "host" : "new", targetThreadId: continued ? "alpha" : "other",
    } });
    await renderSource("alpha", "first");
    expect(rootElement.querySelector("button")).toBeNull();
    expect(rootElement.textContent).toBe(continued ? "" : t("workBotRouting.held_for_review"));
    await renderSource("alpha", "first", "another");
    expect(rootElement.querySelector("button")).not.toBeNull();
    for (const terminal of ["cancelled", "interrupted", "recoveryBlocked"] as const) {
      workDecisions.set(key, { phase: "applied", result, receipt: card, routing: {
        requestId: "first", sourceBotId: "host", targetBotId: continued ? "host" : "new",
        state: terminal === "recoveryBlocked" ? "dispatching" : terminal, recoveryBlocked: terminal === "recoveryBlocked",
      } });
      await renderSource("alpha", "first");
      expect(rootElement.textContent).toBe(t(terminal === "recoveryBlocked" ? "server.workBot.restartToRecover" : `workBotRouting.${terminal}`));
      expect(rootElement.querySelector("button")).toBeNull();
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ["main", "waiting_choice", true], ["fork", "dispatching", true],
  ["main", "dispatching", false], ["fork", "waiting_choice", false],
] as const)("keeps Stop off the stale %s %s copy during a later turn (POST=%s)", async (side, progress, posted) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  const container = document.createElement("div"), root = createRoot(container);
  const key = JSON.stringify(["alpha", "first"]);
  const result = { state: "applied" as const, bots: [{ action: "created" as const, id: "new", name: "Mango" }], newTeams: [] };
  const card: OptionCardData = {
    title: "Create", subtitle: "Details", options: [], requestId: "first", answered: "allow",
    teamSetupRequest: {
      version: 1, requestId: "first", botId: "host", threadId: "alpha", reason: "Work", createdAt: 1,
      requesterRevision: "r1", operations: [{ action: "create", botId: "new", threadId: "plan", fields: {} }], newTeams: [], result,
      workBotOffer: { icon: "box", topic: "Work", sourceMessageId: "source" },
    },
  };
  const source = { requestId: "first", sourceBotId: "host", ownerKey: "owner" };
  const target = { targetBotId: "new", targetThreadId: "plan" };
  const message = (route: object) => ({ id: "source", role: "user", kind: "text", text: "Request",
    workBotRouting: { ...source, ...route } }) as Message;
  const stale = message({ state: progress, ...(progress === "dispatching" && target) });
  const done = message({ state: "dispatched", ...target });
  const show = (row: Message, peer?: Message) => {
    const main = side === "main" ? row : peer, fork = side === "fork" ? row : peer;
    bots[0] = { id: "host", threadId: "alpha", messages: main ? [main] : [] };
    panel.forkPanel = fork ? { kind: "bot", ownerId: "host", threadId: "alpha", messages: [fork] } : undefined;
    return act(async () => root.render(createElement("div", null,
      createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" }),
      createElement(WorkBotRoutingStatus, { message: row, botId: "host", threadId: "alpha", dispatch: dispatched }))));
  };
  dispatched.mockImplementation(action => {
    if (action.type !== "workDecision" || action.expected !== workDecisions.get(action.key)) return;
    if (action.decision) workDecisions.set(action.key, action.decision);
    else workDecisions.delete(action.key);
  });
  try {
    if (posted) workDecisions.set(key, { phase: "applied", receipt: card, result, routingState: "dispatched" });
    await show(stale, done);
    await show(stale, done);
    expect(container.textContent).not.toContain(t("chat.stop"));
    await show(stale);
    expect(container.textContent).not.toContain(t("chat.stop"));
    for (const other of [{ requestId: "second" }, { sourceBotId: "other" }, { targetBotId: "other" },
      { targetThreadId: "other" }, { ownerKey: "other" }]) {
      await show(stale, done);
      expect(workDecisions.get(key)?.routing).toEqual(done.workBotRouting);
      await show(message({ state: progress, ...other }), done);
      expect(container.textContent).toContain(t("chat.stop"));
    }
    await show(stale, done);
    await show({ ...stale, id: "unrelated" }, done);
    expect(container.textContent).toContain(t("chat.stop"));
    await show(stale, done);
    await show(done, done);
    expect(workDecisions.has(key)).toBe(false);
    expect(dispatched).not.toHaveBeenCalledWith(expect.objectContaining({ type: "interrupt" }));
  } finally {
    dispatched.mockReset();
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ["main", "cancelled"], ["fork", "cancelled"], ["main", "interrupted"], ["fork", "interrupted"],
] as const)("settles the stale %s copy after a remote %s choice with no destination or local POST", async (side, status) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  const container = document.createElement("div"), root = createRoot(container);
  const card: OptionCardData = {
    title: "Create", subtitle: "Details", options: [], requestId: "first",
    ...(status === "cancelled" ? { dismissed: true } : { expired: true, held: "Setup failed" }),
    teamSetupRequest: {
      version: 1, requestId: "first", botId: "host", threadId: "alpha", reason: "Work", createdAt: 1,
      requesterRevision: "r1", operations: [{ action: "create", botId: "new", threadId: "plan", fields: {} }], newTeams: [],
      workBotOffer: { icon: "box", topic: "Work", sourceMessageId: "source" },
      ...(status === "interrupted" && { result: { state: "failed" as const, bots: [], newTeams: [], error: "Setup failed" } }),
    },
  };
  const message = (state: "waiting_choice" | typeof status, ownerKey = "owner") => ({
    id: "source", role: "user", kind: "text", text: "Request",
    workBotRouting: { requestId: "first", sourceBotId: "host", ownerKey, state },
  }) as Message;
  const done = message(status);
  const show = async (row: Message, peer?: Message) => {
    const main = side === "main" ? row : peer, fork = side === "fork" ? row : peer;
    bots[0] = { id: "host", threadId: "alpha", messages: main ? [main] : [] };
    panel.forkPanel = fork ? { kind: "bot", ownerId: "host", threadId: "alpha", messages: [fork] } : undefined;
    const render = () => act(async () => root.render(createElement("div", null,
      createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" }),
      createElement("div", { id: "routing" }, createElement(WorkBotRoutingStatus, {
        message: row, botId: "host", threadId: "alpha", dispatch: dispatched,
      })))));
    await render();
    await render();
    return container.querySelector("#routing")!.textContent;
  };
  dispatched.mockImplementation(action => {
    if (action.type !== "workDecision" || action.expected !== workDecisions.get(action.key)) return;
    if (action.decision) workDecisions.set(action.key, action.decision);
    else workDecisions.delete(action.key);
  });
  try {
    const stale = message("waiting_choice"), other = message("waiting_choice", "other");
    expect(await show(other, done)).toContain(t("chat.stop"));
    expect(await show(stale, done)).toBe(t(`workBotRouting.${status}`));
    expect(await show(stale)).toBe(t(`workBotRouting.${status}`));
    expect(await show(other, done)).toContain(t("chat.stop"));
    expect(dispatched).not.toHaveBeenCalledWith(expect.objectContaining({ type: "decideRequest" }));
    expect(dispatched).not.toHaveBeenCalledWith(expect.objectContaining({ type: "interrupt" }));
  } finally {
    dispatched.mockReset();
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(["denied", "applied"])("settles %s from the correct live source before or after a delayed refresh", async state => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  const container = document.createElement("div");
  const root = createRoot(container);
  const key = JSON.stringify(["alpha", "first"]);
  const original = state === "denied";
  const setup: NonNullable<OptionCardData["teamSetupRequest"]> = {
    version: 1, requestId: "first", botId: "host", threadId: "alpha", reason: "Work", createdAt: 1,
    requesterRevision: "r1", operations: [], newTeams: [],
    workBotOffer: { icon: "box", topic: "Work", sourceMessageId: "source" },
  };
  const card: OptionCardData = { title: "Create Mango?", subtitle: "Details", options: ["Create", "Cancel"], requestId: "first", teamSetupRequest: setup };
  const result = { state, bots: original ? [] : [{ action: "created", id: "new", name: "Mango" }], newTeams: [] };
  const receipt = { ...card, teamSetupRequest: { ...setup, result } };
  const route = {
    requestId: "first", sourceBotId: "host", targetBotId: original ? "host" : "new",
    state: original ? "dispatched" : "held_for_review", targetThreadId: original ? "alpha" : "other",
  };
  const render = async (values: object, checking = false) => {
    workDecisions.set(key, { phase: "applied", verification: "dispatching", checking, receipt, result });
    bots[0] = { id: "host", threadId: "alpha", messages: [{ id: "source", workBotRouting: { ...route, ...values } }] };
    await act(async () => root.render(createElement(WorkBotOfferCard, { card, threadId: "alpha", messageId: "item" })));
  };
  try {
    for (const wrong of [{ targetBotId: "else" }, { requestId: "another" }, { sourceBotId: "other" }, { state: "dispatching" }]) {
      await render(wrong);
      expect(container.textContent).toContain("Refresh");
    }
    for (const checking of [true, false]) {
      await render({}, checking);
      expect(container.textContent).not.toMatch(/Refresh|Sending the work|Create Mango\?/);
      expect(container.textContent).toContain(original ? "Continue here" : "Created");
    }
    await render({ state: "interrupted" });
    expect(container.querySelector("[role=alert]")?.textContent).toMatch(/interrupted/);
    expect(dispatched).not.toHaveBeenCalled();
    const copy = { id: "source", workBotRouting: { ...route, ownerKey: "" } };
    panel.forkPanel = { kind: "bot", ownerId: "host", threadId: "alpha", messages: [copy] };
    bots[0] = { id: "host", threadId: "alpha", messages: [{ id: "source", workBotRouting: { ...route, state: "cancelled", ownerKey: "other" } }] };
    workDecisions.set(key, { phase: "applied", receipt, result, routing: { ...copy.workBotRouting, state: "dispatching" }, verification: "dispatching" });
    await act(async () => root.render(createElement(WorkBotOfferCard, { card: receipt as OptionCardData, threadId: "alpha", messageId: "item" })));
    expect(container.textContent).toMatch(original ? /Continue here/ : /waiting for review/i);
    expect(dispatched).not.toHaveBeenCalled();
    panel.forkPanel = undefined;
    workDecisions.clear();
    bots[0] = { id: "host", threadId: "alpha", messages: [{ id: "source", workBotRouting: route }] };
    await act(async () => root.render(createElement(WorkBotOfferCard, { card: receipt as OptionCardData, threadId: "alpha", messageId: "item" })));
    expect(container.textContent).toMatch(original ? /Continue here/ : /waiting for review/i);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
