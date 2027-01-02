import { afterEach, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import type { AppState, Message, OptionCardData } from "./store";
import { acknowledgedRouting, liveWorkOutcome, workSourceSnapshot, refreshWorkDecision, submitDecision, updateWorkDecision, workDecisionKey, type WorkDecisionUpdate } from "./work-decisions";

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

it.each(["dispatched", "held_for_review"])("keeps the %s response when the loaded source has no routing yet", async routingState => {
  const { deps, read, refresh } = setup();
  const result = { state: "denied", bots: [] };
  Object.assign(deps.current(), { bots: [{ id: "host", threadId: "origin", messages: [{ id: "source" }] }] });
  vi.mocked(api).mockResolvedValueOnce({ ok: true, result, routingState });
  await submitDecision({ ...action, behavior: "deny", openCreatedBot: false }, deps);
  expect(read()).toEqual({ phase: "applied", result, routingState });
  await refresh();
  expect(api).toHaveBeenCalledTimes(1);
  expect(deps.openCreated).not.toHaveBeenCalled();
});

it("keeps dispatch success separate from a failed navigation", async () => {
  const { send, deps, read } = setup();
  const result = { state: "applied", bots: [{ id: "new", action: "created", name: "Jade" }] };
  vi.mocked(api).mockResolvedValueOnce({ ok: true, result, routingState: "dispatched" });
  deps.openCreated.mockRejectedValueOnce(new Error("Destination offline"));
  await send();
  expect(read()).toMatchObject({ phase: "applied", result, routingState: "dispatched", navigationError: "Destination offline" });
});

it.each(["source", "fork", "late", "operation"])("checks the destination thread on the first refresh against the %s", async evidence => {
  const { send, deps, read } = setup();
  const result = { state: "applied", bots: [{ id: "new", action: "created", name: "Jade" }] };
  const card = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest!, operations: evidence === "operation"
    ? [{ action: "create" as const, botId: "new", threadId: "target", fields: {} }] : [] } };
  const routing = { requestId: "request", state: "dispatching", targetBotId: "new", targetThreadId: "target" };
  const row = { id: "source", workBotRouting: routing };
  const owner = { id: "host", threadId: "origin", messages: [row] };
  if (evidence === "source") Object.assign(deps.current(), { bots: [owner] });
  if (evidence === "fork") Object.assign(deps.current(), { forkPanel: { kind: "bot", ownerId: "host", threadId: "origin", messages: [row] } });
  const page = (targetThreadId: string) => ({ messages: [{ id: "source", workBotRouting: { ...routing, state: "dispatched", targetThreadId } }] });
  vi.mocked(api).mockResolvedValueOnce({ ok: true, result, routingState: "dispatching" })
    .mockImplementationOnce(async () => {
      if (evidence === "late") Object.assign(deps.current(), { bots: [owner] });
      return page("other");
    }).mockResolvedValueOnce(page("target"));
  const refresh = () => refreshWorkDecision("origin", "item", card, read(), deps.dispatch, workSourceSnapshot(deps.current(), card));
  await send();
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", result, verification: "dispatching" });
  expect(read()).not.toHaveProperty("routing.targetThreadId", "other");
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", routing: { ...routing, state: "dispatched" } });
  expect(read()).not.toHaveProperty("verification");
});

it.each(["waiting_choice", "dispatching", "late"])("rejects an unrouted legacy read when the live offer is %s", async progress => {
  const { deps, read } = setup();
  const result = { state: "denied", bots: [] };
  const receipt = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest, result } };
  const route = { requestId: "request", state: progress === "late" ? "dispatching" : progress, targetBotId: "host", targetThreadId: "origin" };
  const owner = { id: "host", threadId: "origin", messages: [{ id: "source", workBotRouting: route }] };
  if (progress !== "late") Object.assign(deps.current(), { bots: [owner] });
  vi.mocked(api).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ messages: [{ id: "item", card: receipt }] })
    .mockImplementationOnce(async () => {
      if (progress === "late") Object.assign(deps.current(), { bots: [owner] });
      return { messages: [{ id: "source" }] };
    }).mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: { ...route, state: "dispatched" } }] });
  const refresh = () => refreshWorkDecision("origin", "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer));
  await submitDecision({ ...action, behavior: "deny", openCreatedBot: false }, deps);
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", receipt, verification: progress === "waiting_choice" ? "unknown" : "dispatching" });
  expect(read()).not.toHaveProperty("legacyDecline");
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", routing: { ...route, state: "dispatched" } });
  expect(read()).not.toHaveProperty("verification");
});

it("optionally returns matching live dispatch progress after checking both surfaces for terminal evidence", () => {
  const result = { state: "denied" as const, bots: [], newTeams: [] };
  const source = { requestId: "request", state: "dispatching" as const, targetBotId: "host", targetThreadId: "origin" };
  expect(liveWorkOutcome("origin", offer, result, { source })).toBeUndefined();
  expect(liveWorkOutcome("origin", offer, result, { source }, true)).toMatchObject({ verification: "dispatching", routing: source });
  expect(liveWorkOutcome("origin", offer, result, { source: { ...source, targetThreadId: "other" } }, true)).toBeUndefined();
  const fork = { ...source, state: "dispatched" as const };
  expect(liveWorkOutcome("origin", offer, result, { source, fork }, true)).toMatchObject({ routing: fork });
});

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

it.each(["allow", "deny"] as const)("keeps a dispatching %s response verifiable before the source page loads", async behavior => {
  const { deps, read, refresh } = setup();
  const create = behavior === "allow";
  const result = create ? { state: "applied", bots: [{ id: "created", action: "created", name: "Jade" }] } : { state: "denied", bots: [] };
  const routing = { requestId: "request", state: "dispatched", targetBotId: create ? "created" : "host" };
  const send = () => submitDecision({ ...action, behavior, openCreatedBot: create }, deps);
  vi.mocked(api).mockResolvedValueOnce({ ok: true, result, routingState: "dispatching" })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: routing }] });
  await send();
  expect(read()).toMatchObject({ phase: "applied", result, verification: "dispatching" });
  await send();
  await refresh();
  const receipt = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest, result } };
  expect(read()).toMatchObject({ phase: "applied", receipt, result, verification: "dispatching" });
  await refresh();
  expect(read()).toEqual({ phase: "applied", receipt, result, routing });
  expect(vi.mocked(api).mock.calls.map(([url]) => url.split("/").pop())).toEqual([
    "respond", "messages?limit=1&around=source", "messages?limit=1&around=source",
  ]);
  expect(deps.openCreated).not.toHaveBeenCalled();
});

it.each(["offline", "unrouted", "waiting_choice", "wrong-request", "wrong-source", "wrong-target", "wrong-thread"])(
  "keeps Continue here dispatching when a stale source is loaded and refresh returns %s", async cause => {
    const { deps, read } = setup();
    const result = { state: "denied", bots: [] };
    const old = { id: "source" };
    const routing = { state: "dispatched", requestId: "request", sourceBotId: "host", targetBotId: "host", targetThreadId: "origin" };
    const incoming = { ...routing };
    if (cause === "waiting_choice") incoming.state = "waiting_choice";
    if (cause === "wrong-request") incoming.requestId = "other";
    if (cause === "wrong-source") incoming.sourceBotId = "other";
    if (cause === "wrong-target") incoming.targetBotId = "other";
    if (cause === "wrong-thread") incoming.targetThreadId = "other";
    Object.assign(deps.current(), { bots: [{ id: "host", threadId: "origin", messages: [old] }] });
    const refresh = () => refreshWorkDecision("origin", "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer));
    vi.mocked(api).mockResolvedValueOnce({ ok: true, result, routingState: "dispatching" });
    if (cause === "offline") vi.mocked(api).mockRejectedValueOnce(new Error("offline"));
    else vi.mocked(api).mockResolvedValueOnce({ messages: [cause === "unrouted" ? old : { ...old, workBotRouting: incoming }] });
    vi.mocked(api).mockResolvedValueOnce({ messages: [{ ...old, workBotRouting: routing }] });
    await submitDecision({ ...action, behavior: "deny", openCreatedBot: false }, deps);
    await refresh();
    expect(read()).toMatchObject({ phase: "applied", verification: "dispatching", result });
    expect(read()).not.toHaveProperty("legacyDecline");
    expect(read()).not.toHaveProperty("routing");
    await refresh();
    expect(read()).toMatchObject({ phase: "applied", routing, result });
    expect(read()).not.toHaveProperty("verification");
    expect(vi.mocked(api).mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "GET"]);
  },
);

it("keeps a verified dispatch destination through a failed read and a mismatched destination thread", async () => {
  const { deps, send, read, refresh } = setup();
  const result = { state: "applied", bots: [{ id: "created", action: "created", name: "Jade" }] };
  const receipt = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest, result } };
  const routing = { requestId: "request", state: "dispatching", targetBotId: "created", targetThreadId: "target" };
  const page = (route: typeof routing) => ({ messages: [{ id: "source", workBotRouting: route }] });
  vi.mocked(api).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ messages: [{ id: "item", card: receipt }] })
    .mockResolvedValueOnce(page(routing))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(page({ ...routing, state: "dispatched", targetThreadId: "other" }))
    .mockResolvedValueOnce(page({ ...routing, state: "dispatched" }));
  await send();
  await refresh();
  const row = { id: "source", workBotRouting: { requestId: "request", state: "waiting_choice" } };
  Object.assign(deps.current(), { bots: [{ id: "host", threadId: "origin", messages: [row] }] });
  for (let attempt = 0; attempt < 2; attempt++) {
    await refreshWorkDecision("origin", "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer));
    expect(read()).toEqual({ phase: "applied", verification: "dispatching", result, receipt, routing });
    expect(deps.current().bots[0].messages[0]).toBe(row);
  }
  await refresh();
  expect(read()).toMatchObject({ phase: "applied", routing: { ...routing, state: "dispatched" } });
  expect(read()).not.toHaveProperty("verification");
});

it.each(["thread", "owner", "model"])("keeps verified dispatch identity when a late source and a later read change the %s", async field => {
  const { deps, send, read } = setup();
  const result = { state: "applied" as const, bots: [{ id: "created", action: "created" as const, name: "Jade" }], newTeams: [] };
  const route = { requestId: "request", targetBotId: "created", targetThreadId: "first", ownerKey: "owner",
    modelSelection: { instanceId: "local", model: "initial" }, state: "dispatching" as const };
  const other = { ...route, state: "dispatched" as const };
  if (field === "thread") other.targetThreadId = "second";
  if (field === "owner") other.ownerKey = "someone-else";
  if (field === "model") other.modelSelection = { ...route.modelSelection, model: "different" };
  const settled = { ...route, state: "dispatched" as const };
  const page = (workBotRouting: object) => ({ messages: [{ id: "source", workBotRouting }] });
  const refresh = () => refreshWorkDecision("origin", "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer));
  vi.mocked(api).mockResolvedValueOnce({ result, routingState: "dispatching" })
    .mockResolvedValueOnce(page(route))
    .mockImplementationOnce(async () => {
      Object.assign(deps.current(), { forkPanel: { kind: "bot", ownerId: "host", threadId: "origin", ...page(other) } });
      return page(route);
    })
    .mockResolvedValueOnce(page(other))
    .mockResolvedValueOnce(page(settled));
  await send();
  for (let attempt = 0; attempt < 3; attempt++) {
    await refresh();
    expect(read()).toMatchObject({ verification: "dispatching", routing: route });
  }
  await refresh();
  expect(read()).toMatchObject({ routing: settled });
  expect(read()).not.toHaveProperty("verification");
  expect(deps.current().forkPanel?.messages[0].workBotRouting).toEqual(other);
  expect(liveWorkOutcome("origin", offer, result, { source: other }, true, settled)).toBeUndefined();
  expect(liveWorkOutcome("origin", offer, result, { source: other, fork: settled }, true, route)).toMatchObject({ routing: settled });
  const partial = { state: "dispatching" as const, requestId: "request", targetBotId: "created" };
  expect(liveWorkOutcome("origin", offer, result, { source: partial }, true, route)).toMatchObject({ routing: route });
});

it.each(["applied", "denied", "blocked"])("retains the %s receipt when POST reports an interruption before the source updates", async mode => {
  const { deps, read } = setup();
  const denied = mode === "denied";
  const result = { state: denied ? "denied" : "applied", bots: denied ? [] : [{ action: "created", id: "new", name: "Mango" }], newTeams: [] };
  vi.mocked(api).mockResolvedValueOnce({ result, routingState: "interrupted",
    ...(mode === "blocked" ? { settlementPending: true, message: "Restart to recover" } : {}) });
  await submitDecision({ ...action, workOffer: offer, behavior: denied ? "deny" : "allow", openCreatedBot: !denied }, deps);
  expect(read()).toMatchObject({ phase: "applied", result, receipt: { requestId: "request" },
    error: mode === "blocked" ? "Restart to recover" : "workBotRouting.interrupted" });
  const status = (id: string) => acknowledgedRouting("origin", "host", { id,
    workBotRouting: { requestId: "request", sourceBotId: "host", state: "waiting_choice" } } as Message, read());
  expect(status("source")).toBe(mode === "blocked" ? "recoveryBlocked" : "interrupted");
  expect(status("another")).toBeUndefined();
  expect(deps.openCreated).not.toHaveBeenCalled();
});

it.each([
  ["cancelled", "cancelled", ""],
  ["cancelled", "interrupted", "cloud:"],
  ["failed", "interrupted", "s0123abcd:"],
  ["failed", "recoveryBlocked", ""],
] as const)("settles the exact source of a %s setup with no destination (%s, %j)", async (state, status, prefix) => {
  const { deps } = setup();
  const threadId = prefix + "origin", botId = prefix + "host";
  const result = { state, bots: [], newTeams: [] };
  vi.mocked(api).mockResolvedValueOnce({ result, routingState: status === "recoveryBlocked" ? "interrupted" : status,
    ...(status === "recoveryBlocked" ? { settlementPending: true, message: "Restart to recover" } : {}) });
  await submitDecision({ ...action, threadId, workOffer: offer }, deps);
  const decision = deps.current().workDecisions?.get(workDecisionKey(threadId, "request"));
  const source = { id: "source", workBotRouting: { requestId: "request", sourceBotId: "host", state: "waiting_choice" } } as Message;
  const ack = (routing: Partial<NonNullable<Message["workBotRouting"]>>) =>
    acknowledgedRouting(threadId, botId, { ...source, workBotRouting: { ...source.workBotRouting!, ...routing } }, decision);
  expect(ack({})).toBe(status);
  expect(ack({ state: "dispatching" })).toBe(status);
  expect(ack({ requestId: "another" })).toBeUndefined();
  expect(ack({ sourceBotId: "other" })).toBeUndefined();
  expect(ack({ targetBotId: "other" })).toBeUndefined();
  expect(ack({ targetThreadId: "other" })).toBeUndefined();
  expect(acknowledgedRouting(threadId, botId, { ...source, id: "another" }, decision)).toBeUndefined();
  expect(acknowledgedRouting(threadId, prefix + "other", source, decision)).toBeUndefined();
  expect(acknowledgedRouting(prefix + "other", botId, source, decision)).toBeUndefined();
  expect(deps.openCreated).not.toHaveBeenCalled();
});

it.each([
  ["cancelled", "cancelled", ""], ["failed", "interrupted", "cloud:"], ["cancelled", "interrupted", "s0123abcd:"],
] as const)("checks the exact source after a lost %s POST before retiring Stop (%s, %j)", async (state, status, prefix) => {
  const { deps } = setup();
  const threadId = prefix + "origin", botId = prefix + "host";
  const result = { state, bots: [], newTeams: [] };
  const card = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest, result } };
  const source = { id: "source", workBotRouting: { requestId: "request", sourceBotId: "host", state: "waiting_choice" } } as Message;
  Object.assign(deps.current(), { bots: [{ id: botId, threadId, messages: [source] }] });
  const read = () => deps.current().workDecisions?.get(workDecisionKey(threadId, "request"));
  vi.mocked(api).mockRejectedValueOnce(new Error("lost response"))
    .mockResolvedValueOnce({ messages: [{ id: "item", card }] })
    .mockResolvedValueOnce({ messages: [{ ...source, workBotRouting: { ...source.workBotRouting, state: status } }] });
  await submitDecision({ ...action, threadId, workOffer: offer }, deps);
  expect(read()?.phase).toBe("uncertain");
  await refreshWorkDecision(threadId, "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer, threadId));
  expect(acknowledgedRouting(threadId, botId, source, read())).toBe(status);
  expect(acknowledgedRouting(threadId, botId, { ...source, id: "other" }, read())).toBeUndefined();
  expect(api).toHaveBeenLastCalledWith(`/api/threads/${encodeURIComponent(threadId)}/messages?limit=1&around=source`, expect.objectContaining({ method: "GET" }));
  expect(deps.openCreated).not.toHaveBeenCalled();
});

it.each(["offline", "row", "request", "bot", "target", "thread", "pending", "dispatched"])(
  "allows another source check after a lost failed POST and %s response", async cause => {
    const { deps, read, refresh } = setup();
    const result = { state: "failed", bots: [], newTeams: [] };
    const card = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest, result } };
    const source = { id: "source", workBotRouting: { requestId: "request", sourceBotId: "host", state: "waiting_choice" } } as Message;
    const route = { ...source.workBotRouting, state: "interrupted" };
    const other = { ...route, ...(cause === "request" && { requestId: "other" }), ...(cause === "bot" && { sourceBotId: "other" }),
      ...(cause === "target" && { targetBotId: "other" }), ...(cause === "thread" && { targetThreadId: "other" }),
      ...(cause === "pending" && { state: "waiting_choice" }), ...(cause === "dispatched" && { state: "dispatched" }) };
    vi.mocked(api).mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce({ messages: [{ id: "item", card }] });
    if (cause === "offline") vi.mocked(api).mockRejectedValueOnce(new Error("offline"));
    else vi.mocked(api).mockResolvedValueOnce({ messages: [{ id: cause === "row" ? "other" : "source", workBotRouting: other }] });
    await submitDecision({ ...action, workOffer: offer }, deps);
    await refresh();
    expect(acknowledgedRouting("origin", "host", source, read())).toBeUndefined();
    vi.mocked(api).mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: route }] });
    await refresh();
    expect(acknowledgedRouting("origin", "host", source, read())).toBe("interrupted");
    expect(vi.mocked(api).mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "GET", "GET"]);
    expect(deps.openCreated).not.toHaveBeenCalled();
  });

it.each(["no offer", "request", "setup request", "source", "bot", "thread", "another place", "success", "created"])(
  "leaves the source untouched for a mismatched cancelled receipt (%s)", async field => {
    const { deps, read } = setup();
    const setupRequest = { ...offer.teamSetupRequest! };
    const card = { ...offer, teamSetupRequest: setupRequest };
    if (field === "request") card.requestId = "other";
    if (field === "setup request") setupRequest.requestId = "other";
    if (field === "source") setupRequest.workBotOffer = undefined;
    if (field === "bot") setupRequest.botId = "other";
    if (field === "thread") setupRequest.threadId = "other";
    if (field === "another place") setupRequest.botId = "cloud:host";
    const result = { state: "cancelled", bots: field === "created" ? [{ id: "new", action: "created" }] : [], newTeams: [] };
    vi.mocked(api).mockResolvedValueOnce({ result, routingState: field === "success" ? "dispatched" : "cancelled" });
    await submitDecision({ ...action, workOffer: field === "no offer" ? undefined : card }, deps);
    const source = { id: "source", workBotRouting: { requestId: "request", state: "waiting_choice" } } as Message;
    expect(acknowledgedRouting("origin", "host", source, read())).toBeUndefined();
    expect(deps.openCreated).not.toHaveBeenCalled();
  });

it.each(["", "cloud:", "s0123abcd:"])("acknowledges only the creation thread in a %s direct submission", async prefix => {
  const { deps } = setup();
  const threadId = prefix + "origin";
  const workOffer = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest!, operations: [
    { action: "create" as const, botId: "new", threadId: "planned", fields: {} },
  ] } };
  const result = { state: "applied", bots: [{ action: "created", id: "new", name: "Mango" }], newTeams: [] };
  vi.mocked(api).mockResolvedValueOnce({ result, routingState: "dispatched" });
  await submitDecision({ ...action, threadId, workOffer }, deps);
  expect(deps.openCreated).toHaveBeenCalledExactlyOnceWith(prefix + "new", prefix + "planned");
  expect(JSON.parse(vi.mocked(api).mock.calls[0][1]!.body as string)).not.toHaveProperty("workOffer");
  const decision = deps.current().workDecisions?.get(workDecisionKey(threadId, "request"));
  const status = (targetThreadId: string) => acknowledgedRouting(threadId, prefix + "host", {
    id: "source", workBotRouting: { requestId: "request", targetBotId: "new", targetThreadId, state: "dispatching" },
  } as Message, decision);
  expect(status("other")).toBeUndefined();
  expect(status(prefix + "planned")).toBe("dispatched");
});

it.each([["owner", "before"], ["", "before"], ["owner", "during"], ["", "during"], ["owner", "failed"], ["", "failed-partial"]])(
  "pins the loaded route and owner %j for a %s read", async (ownerKey, timing) => {
  const { deps, send, read, refresh } = setup();
  const result = { state: "applied", bots: [{ id: "created", action: "created", name: "Jade" }] };
  const progress = { requestId: "request", targetBotId: "created", state: "dispatching" };
  const route = { ...progress, targetThreadId: "first", ownerKey, modelSelection: { instanceId: "local", model: "initial" } };
  const page = (workBotRouting: object) => ({ messages: [{ id: "source", workBotRouting }] });
  const loadSource = () => Object.assign(deps.current(), { bots: [{ id: "host", threadId: "origin", ...page(route) }] });
  vi.mocked(api).mockResolvedValueOnce({ result, routingState: "dispatching" })
    .mockImplementationOnce(async () => {
      if (timing !== "before") loadSource();
      if (timing.startsWith("failed")) throw new Error("offline");
      return page(progress);
    })
    .mockResolvedValueOnce(page({ ...route, ownerKey: "other", state: "dispatched" }))
    .mockResolvedValueOnce(page({ ...route, modelSelection: { instanceId: "local", model: "other" }, state: "dispatched" }));
  await send();
  if (timing === "before") loadSource();
  if (timing === "failed-partial") Object.assign(deps.current(), { bots: [{ id: "host", threadId: "origin", ...page(progress) }] });
  await refreshWorkDecision("origin", "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer));
  expect(read()).toMatchObject({ verification: "dispatching", routing: route });
  Object.assign(deps.current(), { bots: [] });
  await refresh();
  expect(read()).toMatchObject({ verification: "dispatching", routing: route });
  await refresh();
  expect(read()).toMatchObject({ verification: "dispatching", routing: route });
});

it("retains a verified destination when a subsequent progress frame omits routing details", async () => {
  const { send, read, refresh } = setup();
  const result = { state: "applied", bots: [{ id: "created", action: "created", name: "Jade" }] };
  const progress = { requestId: "request", targetBotId: "created", state: "dispatching" };
  const routing = { ...progress, targetThreadId: "first", ownerKey: "owner", modelSelection: { instanceId: "local", model: "initial" } };
  vi.mocked(api).mockResolvedValueOnce({ result, routingState: "dispatching" })
    .mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: routing }] })
    .mockResolvedValueOnce({ messages: [{ id: "source", workBotRouting: progress }] });
  await send();
  await refresh();
  await refresh();
  expect(read()).toMatchObject({ verification: "dispatching", routing });
});

it.each(["waiting_choice", "dispatching", "cancelled", "other-request", "other-owner", "other-target", "other-thread", "new-model", "blocked", "stopping", "cleared", "deleted"])(
  "reconciles a source page loaded during verification only for the same unfinished handoff (%s)", async scenario => {
    const { deps, read, send } = setup();
    const result = { state: "applied", bots: [{ id: "new", action: "created", name: "Jade" }] };
    const card = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest, result } };
    const modelSelection = { instanceId: "local", model: "first" };
    const initial = { requestId: "request", state: "waiting_choice", sourceBotId: "host", modelSelection };
    const routing = { ...initial, state: "dispatched", targetBotId: "new", targetThreadId: "target" };
    const current = { ...initial };
    if (["dispatching", "other-target", "other-thread"].includes(scenario)) {
      Object.assign(current, { ...routing, state: "dispatching", targetBotId: scenario === "other-target" ? "other" : "new",
        targetThreadId: scenario === "other-thread" ? "other" : "target" });
    }
    if (scenario === "cancelled") current.state = "cancelled";
    if (scenario === "other-request") current.requestId = "newer";
    if (scenario === "other-owner") current.sourceBotId = "other";
    if (scenario === "new-model") current.modelSelection = { ...modelSelection, model: "second" };
    if (scenario === "blocked") Object.assign(current, { recoveryBlocked: true });
    if (scenario === "stopping") Object.assign(current, { stopPending: { sendId: "next" } });
    const row = { id: "source", text: "Fresh", workBotRouting: current };
    const owner = { id: "host", threadId: "origin", messages: [row] };
    const panel = { kind: "bot", ownerId: "host", threadId: "origin", messages: [row] };
    vi.mocked(api).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ messages: [{ id: "item", card }] })
      .mockImplementationOnce(async () => {
        Object.assign(deps.current(), { bots: [owner], forkPanel: panel });
        if (scenario === "cleared") Object.assign(deps.current(), { clearRevisions: { origin: 1 } });
        if (scenario === "deleted") Object.assign(deps.current(), { botDeletionRevision: { host: 1 } });
        return { messages: [{ id: "source", text: "Old", workBotRouting: routing }] };
      });
    await send();
    await refreshWorkDecision("origin", "item", offer, read(), deps.dispatch, workSourceSnapshot(deps.current(), offer));
    const expected = scenario === "waiting_choice" || scenario === "dispatching" ? { ...row, workBotRouting: routing } : row;
    expect(deps.current().bots[0].messages).toEqual([expected]);
    expect(deps.current().forkPanel?.messages).toEqual([expected]);
    if (scenario === "other-thread") {
      expect(read()).toMatchObject({ phase: "applied", routing: current, result, verification: "dispatching" });
    } else {
      expect(read()).toMatchObject({ phase: "applied", routing, result });
    }
  },
);

it("distinguishes a loaded legacy source from missing, unrelated and routed rows", () => {
  const { deps } = setup();
  const snapshot = () => workSourceSnapshot(deps.current(), offer);
  const unrouted = { id: "source", text: "Legacy" };
  const panel = { kind: "bot", ownerId: "host", threadId: "other", messages: [unrouted] };
  Object.assign(deps.current(), { forkPanel: panel });
  expect(snapshot().hasUnroutedSource).toBeFalsy();
  panel.threadId = "origin";
  expect(snapshot().hasUnroutedSource).toBe(true);
  const source = { ...unrouted, workBotRouting: { requestId: "request", state: "dispatching" } };
  Object.assign(deps.current(), { bots: [{ id: "host", threadId: "origin", messages: [source] }] });
  expect(snapshot().hasUnroutedSource).toBeFalsy();
});

it("settles a legacy decline only after reading its exact unrouted source", async () => {
  const { deps, read, refresh } = setup();
  const result = { state: "denied", bots: [] };
  const receipt = { ...offer, answered: "deny", teamSetupRequest: { ...offer.teamSetupRequest, result } };
  vi.mocked(api).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ messages: [{ id: "item", card: receipt }] })
    .mockResolvedValueOnce({ messages: [{ id: "other" }] })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ messages: [{ id: "source", text: "Legacy" }] });
  await submitDecision({ ...action, behavior: "deny", openCreatedBot: false }, deps);
  for (let attempt = 0; attempt < 2; attempt++) {
    await refresh();
    expect(read()).toMatchObject({ phase: "applied", receipt, verification: "unknown" });
    expect(read()).not.toHaveProperty("legacyDecline");
  }
  await refresh();
  expect(read()).toEqual({ phase: "applied", receipt, result, legacyDecline: true });
  await refresh();
  expect(vi.mocked(api).mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "GET", "GET", "GET"]);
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

it.each(["dispatched", "held_for_review", "dispatching", "different-target", "different-request", "cleared", "removed", "left", "no-receipt", "empty-body", "rejected", "refused"])(
  "uses only a matching completed live handoff after a delayed decision (%s)", async condition => {
    vi.useFakeTimers();
    const { deps, read } = setup();
    const planned = { action: "create", botId: "created", threadId: "target" };
    const original = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest, operations: [planned] } } as OptionCardData;
    const result = { state: "applied", bots: [{ id: "created", action: "created", name: "Jade" }] };
    const receipt = { ...original, teamSetupRequest: { ...original.teamSetupRequest, result } };
    const routing = {
      requestId: condition === "different-request" ? "earlier" : "request",
      sourceBotId: "host", targetBotId: "created", targetThreadId: condition === "different-target" ? "other" : "target",
      state: condition === "held_for_review" || condition === "dispatching" ? condition : "dispatched",
    };
    const owner = { id: "host", threadId: "origin", messages: [{ id: "source" }, { id: "item", card: original }] };
    Object.assign(deps.current(), { selectedId: "host", activeView: "chat", bots: [owner] });
    const submitted = { ...action, workOffer: original };
    vi.mocked(api).mockImplementationOnce(async () => {
      Object.assign(owner, { messages: [{ id: "source", workBotRouting: routing }, { id: "item", card: receipt }] });
      if (condition === "cleared") Object.assign(deps.current(), { clearRevisions: { origin: 1 } });
      if (condition === "removed") Object.assign(deps.current(), { botDeletionRevision: { host: 1 } });
      if (condition === "left") Object.assign(deps.current(), { selectedId: "another" });
      if (condition === "no-receipt") Object.assign(owner, { messages: [{ id: "source", workBotRouting: routing }] });
      if (condition === "empty-body") return {};
      if (condition === "rejected") return { outcome: "rejected" };
      if (condition === "refused") throw Object.assign(new ApiError("refused", 409), { status: 409 });
      return new Promise<never>(() => {});
    });
    const first = submitDecision(submitted, deps);
    await submitDecision(submitted, deps);
    await vi.advanceTimersByTimeAsync(15_001);
    await first;
    expect(api).toHaveBeenCalledTimes(1);
    if (condition === "dispatched" || condition === "held_for_review" || condition === "empty-body") {
      expect(deps.openCreated).toHaveBeenCalledExactlyOnceWith("created", "target");
      expect(read()).toMatchObject({ phase: "applied", result, routing });
    } else {
      expect(deps.openCreated).not.toHaveBeenCalled();
      expect(read()?.phase).toBe(condition === "refused" ? "failed" : "uncertain");
    }
  },
);

it.each(["dispatched", "held_for_review", "receipt-last", "left", "cleared", "removed", "replaced", "other-target", "other-thread", "expired"])(
  "observes a live handoff settling after the approval POST times out (%s)", async condition => {
    vi.useFakeTimers();
    const { deps, read } = setup();
    const workOffer = { ...offer, teamSetupRequest: { ...offer.teamSetupRequest!, operations: [
      { action: "create" as const, botId: "created", threadId: "target", fields: {} },
    ] } };
    const result = { state: "applied", bots: [{ id: "created", action: "created", name: "Tin tức AI" }] };
    const receipt = { ...workOffer, teamSetupRequest: { ...workOffer.teamSetupRequest, result } };
    const source = { requestId: "request", sourceBotId: "host", state: "waiting_choice" };
    const route = { ...source, targetBotId: "created", targetThreadId: "target" };
    const owner = { id: "host", threadId: "origin", messages: [{ id: "source", workBotRouting: source }, { id: "item", card: workOffer }] };
    Object.assign(deps.current(), { activeView: "chat", selectedId: "host", bots: [owner] });
    vi.mocked(api).mockReturnValueOnce(new Promise<never>(() => {}));
    const submitted = { ...action, workOffer };
    const first = submitDecision(submitted, deps);
    await submitDecision(submitted, deps);
    await vi.advanceTimersByTimeAsync(10_000);
    const status = condition === "receipt-last" ? "dispatched" : "dispatching";
    Object.assign(owner, { messages: [{ id: "source", workBotRouting: { ...route, state: status } },
      { id: "item", card: condition === "receipt-last" ? workOffer : receipt }] });
    await vi.advanceTimersByTimeAsync(5_001);
    expect(vi.mocked(api).mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(deps.openCreated).not.toHaveBeenCalled();
    if (condition === "left") Object.assign(deps.current(), { selectedId: "other-group" });
    if (condition === "cleared") Object.assign(deps.current(), { clearRevisions: { origin: 1 } });
    if (condition === "removed") Object.assign(deps.current(), { botDeletionRevision: { host: 1 } });
    if (condition === "replaced") deps.dispatch({ type: "workDecision", key, decision: { phase: "pending" } });
    await vi.advanceTimersByTimeAsync(condition === "expired" ? 16_000 : 6_000);
    const completed = { ...route, state: condition === "held_for_review" ? condition : "dispatched" };
    if (condition === "other-target") completed.targetBotId = "other";
    if (condition === "other-thread") completed.targetThreadId = "other-thread";
    Object.assign(owner, { messages: [{ id: "source", workBotRouting: completed }, { id: "item", card: receipt }] });
    await vi.advanceTimersByTimeAsync(16_000);
    await first;
    expect(api).toHaveBeenCalledTimes(1);
    if (["dispatched", "held_for_review", "receipt-last"].includes(condition)) {
      expect(deps.openCreated).toHaveBeenCalledExactlyOnceWith("created", "target");
      expect(read()).toMatchObject({ phase: "applied", result, routing: completed });
    } else {
      expect(deps.openCreated).not.toHaveBeenCalled();
      expect(read()?.phase).toBe(condition === "replaced" ? "pending" : "uncertain");
    }
  },
);
