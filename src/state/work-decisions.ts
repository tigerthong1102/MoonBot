import { placeId, placeKeyOf } from "../../shared/place-ids";
import type { TeamSetupResult } from "../../shared/team-setup";
import type { Action, AppState, Message, OptionCardData } from "./store";
import { t } from "@/lib/i18n";
import { skillDecisionFields } from "@/lib/card-answer";
import { api, ApiError } from "./api";
import { sameJson } from "./same-json";

export type WorkDecision =
  | { phase: "pending" }
  | { phase: "failed"; error: string }
  | { phase: "uncertain"; error: string; checking?: boolean }
  | { phase: "applied"; receipt?: OptionCardData; routing?: Route; routingState?: "dispatched" | "held_for_review" | "interrupted" | "recoveryBlocked" | "cancelled"; checking?: boolean;
      verification?: "unknown" | "dispatching"; legacyDecline?: true; error?: string; navigationError?: string; result?: TeamSetupResult };
type AppliedDecision = Extract<WorkDecision, { phase: "applied" }>;
export type WorkDecisionUpdate = { type: "workDecision"; key: string; snapshot?: WorkSourceSnapshot; reconcile?: boolean; expected?: WorkDecision; decision?: WorkDecision };
export const workDecisionKey = (threadId: string, requestId: string) => JSON.stringify([threadId, requestId]);

export function updateWorkDecision(state: AppState, { key, decision, expected, snapshot, reconcile }: WorkDecisionUpdate): AppState {
  if (expected && state.workDecisions?.get(key) !== expected) return state;
  if (snapshot?.threadId && decision?.phase === "applied" && decision.receipt) {
    const live = workSourceSnapshot(state, decision.receipt, snapshot.threadId);
    const previous = expected?.phase === "applied" ? expected.routing : undefined;
    const prior = liveWorkOutcome(snapshot.threadId, decision.receipt, decision.result, snapshot, true, previous)?.routing ?? previous;
    const pinned = liveWorkOutcome(snapshot.threadId, decision.receipt, decision.result, live, true, prior)?.routing ?? prior;
    const checked = checkLiveRouting(snapshot.threadId, decision, live, pinned);
    if (reconcile && checked === decision && decision.routing) state = reconcileSource(state, key, snapshot, decision.receipt, decision.routing);
    decision = retainRoutingIdentity(checked, pinned);
  }
  const workDecisions = new Map(state.workDecisions);
  if (decision) workDecisions.set(key, decision);
  else workDecisions.delete(key);
  return { ...state, workDecisions };
}

const decisionTimeoutMs = 15_000;
class WorkDecisionTimeout extends Error {}

export async function boundedWorkDecision<T>(start: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new WorkDecisionTimeout(t("error.plain.timeout")));
      controller.abort();
    }, decisionTimeoutMs);
  });
  try {
    return await Promise.race([start(controller.signal), timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

type Route = Message["workBotRouting"];
type WorkSourceSnapshot = { threadId?: string; source?: Route; fork?: Route; hasUnroutedSource?: boolean; cleared?: number; deleted?: number };

export function workIdInThread(threadId: string | undefined, id: string | undefined) {
  if (!threadId || !id) return id;
  const place = placeKeyOf(threadId);
  const prefix = placeKeyOf(id);
  if (prefix && prefix !== place) return;
  return place ? placeId(id, place) : id;
}

export function workSourceSnapshot(state: AppState, offer: OptionCardData, threadId = offer.teamSetupRequest?.threadId): WorkSourceSnapshot {
  const setup = offer.teamSetupRequest;
  const id = setup?.workBotOffer?.sourceMessageId;
  const botId = workIdInThread(threadId, setup?.botId);
  if (!setup || !id || !threadId || !botId || workIdInThread(threadId, setup.threadId) !== threadId) return {};
  const bot = state.bots?.find(row => row.id === botId && row.threadId === threadId);
  const panel = state.forkPanel;
  const fork = panel?.kind === "bot" && panel.ownerId === botId && panel.threadId === threadId ? panel : undefined;
  const source = bot?.messages.find(row => row.id === id);
  const copy = fork?.messages.find(row => row.id === id);
  return {
    threadId,
    source: source?.workBotRouting,
    fork: copy?.workBotRouting,
    hasUnroutedSource: !!(source || copy) && !source?.workBotRouting && !copy?.workBotRouting,
    cleared: state.clearRevisions?.[threadId] ?? 0,
    deleted: state.botDeletionRevision?.[botId] ?? 0,
  };
}

function conflictingRoute(threadId: string | undefined, current: NonNullable<Route>, route: NonNullable<Route>) {
  if (current.targetBotId && route.targetBotId && workIdInThread(threadId, current.targetBotId) !== workIdInThread(threadId, route.targetBotId)) return true;
  if (current.targetThreadId && route.targetThreadId && workIdInThread(threadId, current.targetThreadId) !== workIdInThread(threadId, route.targetThreadId)) return true;
  if (current.ownerKey != null && route.ownerKey != null && current.ownerKey !== route.ownerKey) return true;
  return !!(current.modelSelection && route.modelSelection && !sameJson(current.modelSelection, route.modelSelection));
}

export function hasRoutingConflict(threadId: string | undefined, pinned: Route, snapshot: WorkSourceSnapshot) {
  return !!pinned && [snapshot.source, snapshot.fork].some(route =>
    route && route.requestId === pinned.requestId && conflictingRoute(threadId, pinned, route));
}

export function createdWorkThread(threadId: string, card: OptionCardData | undefined, target: string) {
  const planned = card?.teamSetupRequest?.operations?.find(operation =>
    operation.action === "create" && workIdInThread(threadId, operation.botId) === target)?.threadId;
  return planned ? workIdInThread(threadId, planned) ?? null : undefined;
}

function matchesDestination(threadId: string, route: NonNullable<Route>, card: OptionCardData | undefined,
  result: TeamSetupResult | undefined, target: string) {
  if (route.targetBotId && workIdInThread(threadId, route.targetBotId) !== target) return false;
  if (!route.targetThreadId) return true;
  const destination = workIdInThread(threadId, route.targetThreadId);
  const plannedThread = result?.state === "denied" ? threadId : createdWorkThread(threadId, card, target);
  return !!destination && (plannedThread === undefined || destination === plannedThread);
}

export function closedWithoutTarget(result?: TeamSetupResult, card?: OptionCardData) {
  if (!result) return !!(card?.dismissed || card?.expired);
  return (result.state === "cancelled" || result.state === "failed") && result.bots.length === 0;
}

function hasDestination(route: Route) {
  return route?.targetBotId != null || route?.targetThreadId != null;
}

export function acknowledgedRouting(threadId: string, botId: string, message: Message, decision?: WorkDecision) {
  const route = message.workBotRouting;
  if (!route?.requestId || (route.state !== "waiting_choice" && route.state !== "dispatching")) return;
  if (route.sourceBotId && workIdInThread(threadId, route.sourceBotId) !== botId) return;
  if (decision?.phase !== "applied" || decision.verification) return;
  const { result, routing, receipt } = decision;
  if (routing && (routing.requestId !== route.requestId || conflictingRoute(threadId, routing, route))) return;
  const setup = receipt?.teamSetupRequest;
  if (setup && (workIdInThread(threadId, setup.botId) !== botId || workIdInThread(threadId, setup.threadId) !== threadId ||
      (setup.workBotOffer?.sourceMessageId && setup.workBotOffer.sourceMessageId !== message.id))) return;
  if (closedWithoutTarget(result, receipt)) {
    if (!setup?.workBotOffer?.sourceMessageId || receipt?.requestId !== route.requestId || setup.requestId !== route.requestId ||
        hasDestination(route) || hasDestination(routing) ||
        (routing?.sourceBotId && workIdInThread(threadId, routing.sourceBotId) !== botId)) return;
    const status = routing?.recoveryBlocked ? "recoveryBlocked" : routing?.state ?? decision.routingState;
    return status === "cancelled" || status === "interrupted" || status === "recoveryBlocked" ? status : undefined;
  }
  const target = result?.state === "denied" ? botId : workIdInThread(threadId, result?.bots.find(bot => bot.action === "created")?.id);
  if (!target || !matchesDestination(threadId, route, receipt, result, target)) return;
  return routing?.recoveryBlocked ? "recoveryBlocked" as const : routing?.state ?? decision.routingState;
}

function retainRoutingIdentity(outcome: AppliedDecision, pinned?: Route): AppliedDecision {
  if (!pinned || !outcome.routing) return outcome;
  const routing = { ...outcome.routing };
  if (pinned.targetBotId) routing.targetBotId ??= pinned.targetBotId;
  if (pinned.targetThreadId) routing.targetThreadId ??= pinned.targetThreadId;
  if (pinned.ownerKey != null) routing.ownerKey ??= pinned.ownerKey;
  if (pinned.modelSelection) routing.modelSelection ??= pinned.modelSelection;
  return { ...outcome, routing };
}

function reconcileSource(state: AppState, key: string, snapshot: WorkSourceSnapshot, card: OptionCardData, route: NonNullable<Route>) {
  const setup = card.teamSetupRequest;
  const id = setup?.workBotOffer?.sourceMessageId;
  if (!setup || !id || !route.requestId || route.requestId !== card.requestId) return state;
  const { threadId } = snapshot;
  const botId = workIdInThread(threadId, setup.botId);
  if (!threadId || !botId || workIdInThread(threadId, setup.threadId) !== threadId) return state;
  if (key !== workDecisionKey(threadId, route.requestId) || (state.clearRevisions?.[threadId] ?? 0) !== snapshot.cleared ||
      (state.botDeletionRevision?.[botId] ?? 0) !== snapshot.deleted) return state;
  function patch(messages: Message[], previous: Route) {
    const source = messages.find(row => row.id === id);
    const current = source?.workBotRouting;
    if (!current || current.requestId !== route.requestId || current.recoveryBlocked ||
        (current.state !== "waiting_choice" && current.state !== "dispatching")) return messages;
    if (previous ? !sameJson(current, previous) : current.stopPending) return messages;
    if (!previous && current.state === "dispatching" && (!current.targetBotId || !route.targetBotId)) return messages;
    if (current.sourceBotId && workIdInThread(threadId, current.sourceBotId) !== botId) return messages;
    if (conflictingRoute(threadId, current, route) ||
        (closedWithoutTarget(setup?.result, card) && hasDestination(current))) return messages;
    return messages.map(row => row === source ? { ...row, workBotRouting: { ...current, ...route } } : row);
  }
  const bot = state.bots?.find(row => row.id === botId && row.threadId === threadId);
  if (bot) {
    const messages = patch(bot.messages, snapshot.source);
    if (messages !== bot.messages) state = { ...state, bots: state.bots.map(row => row === bot ? { ...bot, messages } : row) };
  }
  const panel = state.forkPanel;
  if (panel?.kind === "bot" && panel.ownerId === botId && panel.threadId === threadId) {
    const messages = patch(panel.messages, snapshot.fork);
    if (messages !== panel.messages) state = { ...state, forkPanel: { ...panel, messages } };
  }
  return state;
}

function validResult(result?: TeamSetupResult): result is TeamSetupResult {
  return !!result && ["applied", "denied", "cancelled", "failed"].includes(result.state) && Array.isArray(result.bots);
}

async function readMessage(threadId: string, id: string) {
  const path = `/api/threads/${encodeURIComponent(threadId)}/messages?limit=1&around=${encodeURIComponent(id)}`;
  const page = await boundedWorkDecision(signal => api<{ messages: Message[] }>(path, { method: "GET", cache: "no-store", signal }));
  return page.messages.find(item => item.id === id);
}

async function verifyRouting(threadId: string, source: string, card: OptionCardData): Promise<AppliedDecision> {
  const message = await readMessage(threadId, source).catch(() => undefined);
  const result = card.teamSetupRequest?.result;
  if (message && !message.workBotRouting && result?.state === "denied") {
    return { phase: "applied", receipt: card, result, legacyDecline: true };
  }
  return routingOutcome(threadId, card, message?.workBotRouting);
}

function routingOutcome(threadId: string, card: OptionCardData, routing: Route, result = card.teamSetupRequest?.result): AppliedDecision {
  const applied = { phase: "applied", receipt: card, result } as const;
  const original = result?.state === "denied";
  const owner = workIdInThread(threadId, card.teamSetupRequest?.botId);
  const target = original ? owner : workIdInThread(threadId, result?.bots.find(bot => bot.action === "created")?.id);
  const routedTo = workIdInThread(threadId, routing?.targetBotId);
  if (routing && card.requestId && routing.requestId === card.requestId && owner &&
      (!routing.sourceBotId || workIdInThread(threadId, routing.sourceBotId) === owner)) {
    const verified = { ...applied, routing };
    if (closedWithoutTarget(result, card) && !hasDestination(routing) &&
        (routing.state === "cancelled" || routing.state === "interrupted")) return verified;
    if (!target || !matchesDestination(threadId, routing, card, result, target)) return { ...applied, verification: "unknown" };
    if (routing.recoveryBlocked) return { ...verified, error: t("server.workBot.restartToRecover") };
    if (routing.state === "interrupted") return { ...verified, error: t("workBotRouting.interrupted") };
    if (routing.state === "cancelled") return { ...verified, error: t("workBotRouting.cancelled") };
    if (routedTo === target) {
      if (routing.state === "dispatched" || routing.state === "held_for_review") return verified;
      if (routing.state === "dispatching") return { ...verified, verification: "dispatching" };
    }
  }
  return { ...applied, verification: "unknown" };
}

export function liveWorkOutcome(threadId: string | undefined, card: OptionCardData, result: TeamSetupResult | undefined,
  snapshot: WorkSourceSnapshot, includeDispatching = false, pinned?: Route) {
  const setup = card.teamSetupRequest;
  if (!threadId || !setup?.workBotOffer?.sourceMessageId || workIdInThread(threadId, setup.threadId) !== threadId ||
      setup.requestId !== card.requestId ||
      (result?.state !== "applied" && result?.state !== "denied" && !closedWithoutTarget(result, card))) return;
  let dispatching: AppliedDecision | undefined;
  for (const route of [snapshot.source, snapshot.fork]) {
    if (!route || (pinned && conflictingRoute(threadId, pinned, route))) continue;
    const outcome = routingOutcome(threadId, card, route, result);
    if (!outcome.verification) return retainRoutingIdentity(outcome, pinned);
    if (includeDispatching && outcome.verification === "dispatching") dispatching ??= retainRoutingIdentity(outcome, pinned);
  }
  return dispatching;
}

function checkLiveRouting(threadId: string, verified: AppliedDecision, snapshot?: WorkSourceSnapshot, pinned?: Route) {
  if (!verified.receipt || (!snapshot?.source && !snapshot?.fork)) return verified;
  const live = liveWorkOutcome(threadId, verified.receipt, verified.result, snapshot, true, pinned);
  if (live?.routing && (!verified.routing || conflictingRoute(threadId, live.routing, verified.routing) ||
      (!live.verification && verified.verification))) return live;
  if (verified.legacyDecline) return routingOutcome(threadId, verified.receipt, undefined);
  return verified;
}

export async function refreshWorkDecision(threadId: string, messageId: string, offer: OptionCardData,
  current: WorkDecision | undefined, dispatch: (update: WorkDecisionUpdate) => void, snapshot?: WorkSourceSnapshot) {
  const setup = offer.teamSetupRequest;
  if (current?.phase !== "uncertain" && !(current?.phase === "applied" && current.verification)) return;
  const owner = workIdInThread(threadId, setup?.botId);
  if (current.checking || !setup?.workBotOffer || !offer.requestId || !owner ||
      workIdInThread(threadId, setup.threadId) !== threadId) return;
  const key = workDecisionKey(threadId, offer.requestId);
  const checking: WorkDecision = { ...current, checking: true };
  dispatch({ type: "workDecision", key, expected: current, decision: checking });
  let decision: WorkDecision | undefined = current;
  let reconcile = false;
  try {
    const card = current.phase === "uncertain" ? (await readMessage(threadId, messageId))?.card
      : current.receipt ?? (current.result && { ...offer, teamSetupRequest: { ...setup, result: current.result } });
    const request = card?.teamSetupRequest;
    const source = setup.workBotOffer.sourceMessageId;
    if (!card || card.requestId !== offer.requestId || !request?.workBotOffer ||
        request.requestId !== offer.requestId || workIdInThread(threadId, request.threadId) !== threadId ||
        workIdInThread(threadId, request.botId) !== owner || request.workBotOffer.sourceMessageId !== source) return;
    if (request.result && !validResult(request.result)) return;
    if (source && (validResult(request.result) || closedWithoutTarget(request.result, card))) {
      const fetched = await verifyRouting(threadId, source, card);
      const previous = current.phase === "applied" ? current.routing : undefined;
      const pinned = liveWorkOutcome(threadId, card, request.result, snapshot ?? {}, true, previous)?.routing ?? previous;
      const verified = checkLiveRouting(threadId, fetched, snapshot, pinned);
      if (current.phase === "applied" && current.verification === "dispatching" &&
          (!verified.routing || (pinned && conflictingRoute(threadId, pinned, verified.routing)))) {
        decision = { ...current, receipt: card };
        return;
      }
      decision = retainRoutingIdentity(verified, pinned);
      reconcile = verified === fetched;
    } else if (request.result || card.answered || card.dismissed || card.expired) {
      decision = { phase: "applied", receipt: card, result: request.result };
    } else if (!card.held && request.workBotOffer.contextBlock === setup.workBotOffer.contextBlock) {
      decision = undefined;
    }
  } catch {
    if (current.phase === "uncertain") decision = { phase: "uncertain", error: t("error.plain.connection") };
  } finally {
    dispatch({ type: "workDecision", key, expected: checking, decision, snapshot, reconcile });
  }
}

function confirmedHandoff(state: AppState, threadId: string, requestId: string, offer: OptionCardData, before: WorkSourceSnapshot) {
  const plan = offer.teamSetupRequest;
  const owner = workIdInThread(threadId, plan?.botId);
  const sourceId = plan?.workBotOffer?.sourceMessageId;
  if (!owner || !sourceId || plan?.requestId !== requestId || offer.requestId !== requestId ||
      state.activeView !== "chat" || state.selectedId !== owner || before.threadId !== threadId) return;
  const source = state.bots.find(bot => bot.id === owner && bot.threadId === threadId && !bot.hidden);
  const card = source?.messages.find(row => row.card?.requestId === requestId)?.card;
  const setup = card?.teamSetupRequest;
  if (!card || setup?.workBotOffer?.sourceMessageId !== sourceId || workIdInThread(threadId, setup.botId) !== owner ||
      !validResult(setup.result) || setup.result.state !== "applied") return;
  const current = workSourceSnapshot(state, card, threadId);
  if (current.cleared !== before.cleared || current.deleted !== before.deleted || !current.source ||
      hasRoutingConflict(threadId, current.source, before) || hasRoutingConflict(threadId, current.source, current)) return;
  const outcome = routingOutcome(threadId, card, current.source);
  const route = outcome.routing;
  if (setup.requestId !== requestId || outcome.error || !route || (route.state !== "dispatched" && route.state !== "held_for_review")) return;
  const id = workIdInThread(threadId, route.targetBotId);
  const target = id && createdWorkThread(threadId, offer, id);
  if (!id || !target || workIdInThread(threadId, route.targetThreadId) !== target || createdWorkThread(threadId, card, id) !== target) return;
  return { id, outcome };
}

export async function submitDecision(action: Extract<Action, { type: "decideRequest" }>, deps: {
  current(): AppState;
  dispatch(update: WorkDecisionUpdate): void;
  prepare(): Promise<void>;
  openCreated(id: string, targetThreadId?: string): Promise<void>;
  showError(error: unknown): void;
}) {
  const { threadId, requestId, openCreatedBot } = action;
  const key = openCreatedBot === undefined ? null : workDecisionKey(threadId, requestId);
  const pending: WorkDecision = { phase: "pending" };
  if (key) {
    const existing = deps.current().workDecisions?.get(key);
    if (existing && existing.phase !== "failed") return;
    deps.dispatch({ type: "workDecision", key, decision: pending });
  }
  const offer = openCreatedBot && action.behavior === "allow" ? action.workOffer : undefined;
  const before = offer && workSourceSnapshot(deps.current(), offer, threadId);
  let sent = false;
  let applied = false, result: TeamSetupResult | undefined;
  let decision: WorkDecision | undefined;
  const openCreated = async (id: string) => {
    try {
      const target = createdWorkThread(threadId, action.workOffer, id);
      if (target === null) throw new Error(t("serverError.owner.unavailable"));
      if (target) await deps.openCreated(id, target);
      else await deps.openCreated(id);
    } catch (error) {
      const navigationError = error instanceof Error ? error.message : String(error);
      decision = decision?.phase === "applied" ? { ...decision, navigationError } : { phase: "applied", result, navigationError };
      action.onError?.(navigationError);
    }
  };
  const recoverHandoff = async (timedOut = false) => {
    if (!key || !offer || !before) return false;
    const owner = workIdInThread(threadId, offer.teamSetupRequest?.botId);
    const deadline = Date.now() + decisionTimeoutMs;
    do {
      const state = deps.current();
      if (state.workDecisions?.get(key) !== pending) return false;
      const handoff = confirmedHandoff(state, threadId, requestId, offer, before);
      if (handoff) {
        decision = handoff.outcome;
        await openCreated(handoff.id);
        return true;
      }
      if (!timedOut || before.source?.requestId !== requestId || before.source.state !== "waiting_choice" ||
          !owner || state.activeView !== "chat" || state.selectedId !== owner) return false;
      const live = workSourceSnapshot(state, offer, threadId);
      const route = live.source;
      if (live.cleared !== before.cleared || live.deleted !== before.deleted || route?.requestId !== requestId ||
          route.recoveryBlocked || (route.sourceBotId && workIdInThread(threadId, route.sourceBotId) !== owner) ||
          !["waiting_choice", "dispatching", "dispatched", "held_for_review"].includes(route.state) ||
          hasRoutingConflict(threadId, route, before) || hasRoutingConflict(threadId, route, live)) return false;
      await new Promise(resolve => setTimeout(resolve, 250));
    } while (Date.now() <= deadline);
    return false;
  };
  const report = (error: unknown, expired = false) => {
    const text = error instanceof Error ? error.message : String(error);
    if (key && applied) decision = { ...(decision?.phase === "applied" && decision), phase: "applied", result, error: text };
    else if (key) decision = { phase: "failed", error: text };
    else if (!expired) deps.showError(error);
    action.onError?.(text);
  };
  try {
    if (key) await boundedWorkDecision(() => deps.prepare());
    else await deps.prepare();
    const respond = (signal?: AbortSignal) => api(`/api/threads/${threadId}/respond`, {
      method: "POST", signal,
      body: JSON.stringify({
        requestId, behavior: action.behavior, message: action.message,
        reviewedSha256: action.reviewedSha256, ...skillDecisionFields(action),
        always: action.always, rememberCommand: action.rememberCommand,
      }),
    });
    if (key && deps.current().workDecisions?.get(key) !== pending) return;
    sent = true;
    const response = key ? await boundedWorkDecision(respond) : await respond();
    if (response?.outcome === "unavailable") return report(t("approval.status.expired"), true);
    if (key && !validResult(response?.result) && !response?.settlementPending && response?.routingState !== "interrupted") {
      if (response && Object.keys(response).length === 0 && await recoverHandoff()) return;
      decision = { phase: "uncertain", error: t("cloudWork.notSent") };
      return;
    }
    applied = true;
    if (key && Array.isArray(response?.result?.bots)) {
      result = response.result;
      decision = { phase: "applied", result };
      const routingState = response.routingState;
      const routed = result?.state === "applied" || result?.state === "denied";
      const closed = closedWithoutTarget(result) && (routingState === "cancelled" || routingState === "interrupted");
      const card = action.workOffer;
      const setup = card?.teamSetupRequest;
      if ((routed || closed) && card?.requestId === requestId && setup?.requestId === requestId && setup.workBotOffer?.sourceMessageId &&
          workIdInThread(threadId, setup.threadId) === threadId && workIdInThread(threadId, setup.botId)) {
        decision.receipt = { ...card, teamSetupRequest: { ...setup, result } };
      }
      if (routed || (closed && decision.receipt)) {
        if (routingState === "dispatching") decision.verification = "dispatching";
        if (routingState === "interrupted") decision.routingState = response.settlementPending ? "recoveryBlocked" : "interrupted";
        if (routingState === "dispatched" || routingState === "held_for_review" || routingState === "cancelled") decision.routingState = routingState;
      }
    }
    if (response?.settlementPending && typeof response.message === "string") {
      if (key) report(new Error(response.message));
      else deps.showError(new Error(response.message));
    }
    if (key && !response?.settlementPending && response?.routingState === "interrupted") {
      report(new Error(t("workBotRouting.interrupted")));
    }
    if (openCreatedBot && action.behavior === "allow" && response?.result?.state === "applied"
      && (response.routingState === "dispatched" || response.routingState === "held_for_review")) {
      const created = response.result.bots?.find((bot: { id?: unknown; action?: unknown }) => bot.action === "created" && typeof bot.id === "string");
      const createdId = workIdInThread(threadId, created?.id);
      if (createdId) await openCreated(createdId);
    }
  } catch (error) {
    const refused = error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408;
    if (key && sent && !applied && !refused) {
      if (!await recoverHandoff(error instanceof WorkDecisionTimeout)) {
        decision = { phase: "uncertain", error: t("cloudWork.notSent") };
        action.onError?.(decision.error);
      }
    } else report(error);
  } finally {
    if (key) deps.dispatch({ type: "workDecision", key, expected: pending, decision });
  }
}
