import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api";
import type { AppState, OptionCardData } from "./store";
import { workSourceSnapshot, refreshWorkDecision, submitDecision, updateWorkDecision, workDecisionKey, type WorkDecisionUpdate } from "./work-decisions";

vi.mock("./api", () => ({ api: vi.fn(), ApiError: class extends Error {} }));
vi.mock("@/lib/i18n", () => ({ t: (key: string) => key }));

const key = workDecisionKey("origin", "request");
const action = { type: "decideRequest", behavior: "allow", threadId: "origin", requestId: "request", openCreatedBot: true } as const;
const offer = {
  requestId: "request",
  teamSetupRequest: { requestId: "request", threadId: "origin", botId: "host", workBotOffer: { sourceMessageId: "source" } },
} as OptionCardData;
function setup() {
  let state = {} as AppState;
  const dispatch = (a: WorkDecisionUpdate) => { state = updateWorkDecision(state, a); };
  const deps = { dispatch, current: () => state, prepare: vi.fn(async () => {}), openCreated: vi.fn(), showError: vi.fn() };
  const read = () => state.workDecisions?.get(key);
  const refresh = () => refreshWorkDecision("origin", "item", offer, read(), dispatch);
  return { send: () => submitDecision(action, deps), read, refresh, deps };
}

afterEach(() => { vi.resetAllMocks(); vi.useRealTimers(); });

it("releases a stuck settings flush without posting after it resumes", async () => {
  vi.useFakeTimers();
  const stalled = Promise.withResolvers<void>();
  const { deps, send, read } = setup();
  deps.prepare.mockReturnValueOnce(stalled.promise);
  const request = send();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(read()?.phase).toBe("failed");
  stalled.resolve();
  await request;
  expect(api).not.toHaveBeenCalled();
});

it("bounds a stuck handoff and only checks the original offer until its state is known", async () => {
  vi.useFakeTimers();
  const { send, read, refresh, deps } = setup();
  const stalled = Promise.withResolvers<unknown>();
  vi.mocked(api).mockReturnValueOnce(stalled.promise);
  const request = send();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(read()?.phase).toBe("uncertain");
  await request;
  expect(vi.mocked(api).mock.calls[0][1]?.signal?.aborted).toBe(true);
  await send();
  expect(api).toHaveBeenCalledTimes(1);
  vi.mocked(api).mockResolvedValueOnce({ messages: [{ id: "item", card: { ...offer, requestId: "other" } }] });
  await refresh();
  expect(api).toHaveBeenLastCalledWith("/api/threads/origin/messages?limit=1&around=item", expect.objectContaining({ method: "GET" }));
  expect(read()?.phase).toBe("uncertain");
  const result = { state: "applied", bots: [{ id: "created", action: "created", name: "Mango" }] };
  vi.mocked(api).mockResolvedValueOnce({ messages: [{ id: "item", card: { ...offer, answered: "allow",
    teamSetupRequest: { ...offer.teamSetupRequest, result } } }] })
    .mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: { state: "interrupted", requestId: "request" } }] });
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", result, error: "workBotRouting.interrupted" });
  stalled.resolve({ result, routingState: "dispatched" });
  await send();
  expect(deps.openCreated).not.toHaveBeenCalled();
  expect(vi.mocked(api).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it.each([{}, { ok: true }, null])("requires a fresh pending offer after an incomplete receipt %j", async receipt => {
  const { send, read, refresh } = setup();
  vi.mocked(api).mockResolvedValueOnce(receipt);
  await send();
  expect(read()?.phase).toBe("uncertain");
  vi.mocked(api).mockResolvedValueOnce({ messages: [{ id: "item", card: offer }] });
  await refresh();
  expect(read()).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api).mockResolvedValueOnce({ result: { state: "denied", bots: [] } });
  await send();
  expect(read()?.phase).toBe("applied");
});

it("requires a restart when the source could not be closed safely", async () => {
  const { send, read, refresh } = setup();
  const result = { state: "applied", bots: [{ id: "created", action: "created", name: "Mango" }] };
  const card = { ...offer, answered: "allow", teamSetupRequest: { ...offer.teamSetupRequest, result } };
  vi.mocked(api).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ messages: [{ id: "item", card }] })
    .mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: {
      requestId: "request", state: "dispatching", targetBotId: "created", recoveryBlocked: true,
    } }] });
  await send();
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", result, error: "server.workBot.restartToRecover" });
  expect(read()).not.toHaveProperty("verification");
  await send();
  expect(vi.mocked(api).mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "GET"]);
});

it.each(["offline", "dispatching", "wrong-target"])("checks the source again after %s without repeating the decision", async cause => {
  const { send, read, refresh } = setup();
  const result = { state: "applied", bots: [{ id: "created", action: "created", name: "Mango" }] };
  const card = { ...offer, answered: "allow", teamSetupRequest: { ...offer.teamSetupRequest, result } };
  const routed = (state: string, targetBotId = "created") => ({
    messages: [{ id: "source", workBotRouting: { requestId: "request", targetBotId, state } }],
  });
  vi.mocked(api).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ messages: [{ id: "item", card }] });
  if (cause === "offline") vi.mocked(api).mockRejectedValueOnce(new Error("offline"));
  else vi.mocked(api).mockResolvedValueOnce(cause === "dispatching" ? routed(cause) : routed("dispatched", "other"));
  await send();
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", result, verification: cause === "dispatching" ? "dispatching" : "unknown" });
  expect(read()).not.toHaveProperty("error", "workBotRouting.interrupted");
  await send();
  vi.mocked(api).mockResolvedValueOnce(routed("dispatched"));
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", result });
  expect(read()).not.toHaveProperty("verification");
  expect(read()).not.toHaveProperty("error");
  expect(vi.mocked(api).mock.calls.map(([url]) => url.split("/").pop())).toEqual([
    "respond", "messages?limit=1&around=item", "messages?limit=1&around=source", "messages?limit=1&around=source",
  ]);
});

it.each(["held_for_review", "dispatching", "dispatched", "interrupted", "wrong-target", "wrong-thread", "deleted", "newer", "cleared"])(
  "reconciles the original agent after an uncertain Continue here decision (%s)", async outcome => {
    const { deps, read } = setup();
    const source = { id: "source", text: "Keep this", workBotRouting: { requestId: "request", state: "waiting_choice", sourceBotId: "host" } };
    const bot = { id: "host", threadId: "origin", messages: [source] };
    const panel = { kind: "bot", ownerId: "host", threadId: "origin", messages: [source] };
    Object.assign(deps.current(), { bots: [bot], forkPanel: panel });
    const result = { state: "denied", bots: [] };
    const card = { ...offer, answered: "deny", teamSetupRequest: { ...offer.teamSetupRequest, result } };
    const route = { ...source.workBotRouting, targetBotId: outcome === "wrong-target" ? "other" : "host",
      targetThreadId: outcome === "wrong-thread" ? "other" : "origin",
      state: ["dispatching", "interrupted", "held_for_review"].includes(outcome) ? outcome : "dispatched" };
    vi.mocked(api).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ messages: [{ id: "item", card }] })
      .mockImplementationOnce(async () => {
        if (outcome === "deleted") Object.assign(deps.current(), { bots: [{ ...bot, messages: [] }], forkPanel: null });
        if (outcome === "cleared") Object.assign(deps.current(), { clearRevisions: { origin: 1 } });
        if (outcome === "newer") Object.assign(deps.current(), { bots: [{ ...bot, messages: [
          { ...source, workBotRouting: { ...source.workBotRouting, state: "cancelled" } },
        ] }] });
        return { messages: [{ id: "source", text: "Old", workBotRouting: route }] };
      });
    await submitDecision({ ...action, behavior: "deny", openCreatedBot: false }, deps);
    await refreshWorkDecision("origin", "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer));
    expect(vi.mocked(api).mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "GET"]);
    const local = deps.current().bots[0].messages;
    if (outcome === "deleted") return expect(local).toEqual([]);
    if (outcome === "newer") return expect(local[0].workBotRouting?.state).toBe("cancelled");
    if (outcome === "cleared") return expect(local[0]).toEqual(source);
    if (outcome.startsWith("wrong")) {
      expect(read()).toMatchObject({ verification: "unknown" });
      expect(local[0]).toEqual(source);
    } else {
      expect(local[0]).toEqual({ ...source, workBotRouting: route });
      expect(deps.current().forkPanel?.messages[0]).toEqual(local[0]);
      if (outcome === "dispatching") expect(read()).toMatchObject({ verification: "dispatching" });
      if (outcome === "interrupted") expect(read()).toMatchObject({ error: "workBotRouting.interrupted" });
    }
    expect(deps.openCreated).not.toHaveBeenCalled();
  },
);

it.each(["dispatched", "held_for_review"])("replaces Waiting for your choice with the verified %s outcome", async state => {
  const { deps, send, read } = setup();
  const row = { id: "source", text: "Live", workBotRouting: { requestId: "request", state: "waiting_choice" } };
  const origin = { id: "host", threadId: "origin", messages: [row] };
  const other = { ...origin, threadId: "other" };
  Object.assign(deps.current(), { bots: [other, origin] });
  const result = { state: "applied", bots: [{ id: "new", action: "created", name: "Jade" }] };
  const card = { ...offer, answered: "allow", teamSetupRequest: { ...offer.teamSetupRequest, result } };
  const routing = { requestId: "request", targetBotId: "new", state };
  vi.mocked(api).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ messages: [{ id: "item", card }] })
    .mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: routing }] });
  await send();
  await refreshWorkDecision("origin", "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer));
  expect(deps.current().bots[0]).toBe(other);
  expect(deps.current().bots[1].messages).toEqual([{ ...row, workBotRouting: routing }]);
  expect(read()).not.toHaveProperty("verification");
  expect(deps.openCreated).not.toHaveBeenCalled();
});

it.each(["cloud", "s1234abcd"])("refreshes %s offers without modifying an identically named local thread", async place => {
  const { deps } = setup();
  const threadId = place + ":origin";
  const remoteKey = workDecisionKey(threadId, "request");
  const row = { id: "source", workBotRouting: { requestId: "request", state: "waiting_choice" } };
  const local = { id: "host", threadId: "origin", messages: [row] };
  const remote = { id: place + ":host", threadId, messages: [row] };
  Object.assign(deps.current(), { bots: [local, remote] });
  const read = () => deps.current().workDecisions?.get(remoteKey);
  const refresh = () => refreshWorkDecision(threadId, "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer, threadId));
  const send = () => submitDecision({ ...action, threadId }, deps);
  const result = { state: "applied", bots: [{ id: "new", action: "created", name: "Jade" }] };
  const receipt = { ...offer, answered: "allow", teamSetupRequest: { ...offer.teamSetupRequest, result } };
  const routing = { requestId: "request", sourceBotId: "host", targetBotId: "new", state: "dispatched" };
  const messages = (card: object) => ({ messages: [{ id: "item", card }] });
  vi.mocked(api).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(messages({ ...offer, teamSetupRequest: { ...offer.teamSetupRequest, threadId: "s00000000:origin" } }))
    .mockResolvedValueOnce(messages(offer))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(messages(receipt))
    .mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: routing }] })
    .mockResolvedValueOnce({ result, routingState: "dispatched" });
  await send();
  await refresh();
  expect(read()?.phase).toBe("uncertain");
  await refresh();
  expect(read()).toBeUndefined();
  await send();
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", routing });
  expect(deps.current().bots[0]).toBe(local);
  expect(deps.current().bots[1].messages[0].workBotRouting).toEqual(routing);
  expect(deps.current().workDecisions?.has(key)).toBe(false);
  await submitDecision({ ...action, threadId, requestId: "second" }, deps);
  expect(deps.openCreated).toHaveBeenCalledExactlyOnceWith(place + ":new");
});

it.each([true, false])("patches only matching routes after a fork reload (model unchanged=%s)", async same => {
  const { deps, send, read } = setup();
  const previous = { requestId: "request", state: "waiting_choice", modelSelection: { instanceId: "local", model: "first" } };
  const panel = { kind: "bot", ownerId: "host", threadId: "origin", messages: [{ id: "source", workBotRouting: previous, text: "Before" }] };
  Object.assign(deps.current(), { forkPanel: panel });
  const result = { state: "denied", bots: [] };
  const card = { ...offer, answered: "deny", teamSetupRequest: { ...offer.teamSetupRequest, result } };
  const routing = { requestId: "request", targetBotId: "host", state: "dispatched" };
  vi.mocked(api).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ messages: [{ id: "item", card }] })
    .mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: routing }] });
  await send();
  const snapshot = workSourceSnapshot(deps.current(), offer);
  const reloaded = structuredClone(previous);
  if (!same) reloaded.modelSelection.model = "second";
  panel.messages = [{ id: "source", workBotRouting: reloaded, text: "Refreshed" }];
  await refreshWorkDecision("origin", "item", offer, read(), deps.dispatch, snapshot);
  expect(deps.current().forkPanel?.messages).toMatchObject([{ id: "source", text: "Refreshed", workBotRouting: same ? routing : reloaded }]);
});
