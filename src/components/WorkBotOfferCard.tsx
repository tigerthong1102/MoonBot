// Modified for StartupBot.
import { ActionIcon } from "@/components/ActionIcon";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { acknowledgedRouting, closedWithoutTarget, createdWorkThread, hasRoutingConflict, liveWorkOutcome, refreshWorkDecision, workDecisionKey, workIdInThread, workSourceSnapshot } from "@/state/work-decisions";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useCloudGuest } from "@/lib/cloud-guest";
import { isRecoveredPlaceBot } from "@/state/open-created-work-bot";
import { plainErrorLine } from "@/lib/plain-error";
import { t } from "@/lib/i18n";
import { type OptionCardData } from "@/state/store";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { ASK_SECONDARY_BUTTON, askPrimary } from "./AskCard";

function OpenRecoveredBot({ id, threadId, targetThreadId, name }: { id: string; threadId: string; targetThreadId?: string; name: string }) {
  const dispatch = useStoreDispatch();
  const pending = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"opening" | "failed">();
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const open = () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus("opening");
    dispatch({ type: "openCreatedWorkBot", id, threadId, targetThreadId, signal: controller.signal, onSettled: (opened, reason) => {
      if (controller.signal.aborted) return;
      pending.current = null;
      setStatus(opened || reason === "overtaken" ? undefined : "failed");
    } });
  };
  return <>
    {status === "failed" && <p role="alert" className="mb-2 break-words text-ink">{t("serverError.owner.unavailable")}</p>}
    <button type="button" className={ASK_SECONDARY_BUTTON} aria-disabled={status === "opening"} aria-busy={status === "opening"} onClick={open}>
      {t("canvas.openBotChat", { name })}
    </button>
  </>;
}

export function WorkBotOfferCard({ card: live, threadId, messageId }: { card: OptionCardData; threadId?: string; messageId?: string }) {
  const dispatch = useStoreDispatch();
  const bots = useStoreSelector(state => state.bots);
  const guest = useCloudGuest();
  const ownerOrAdmin = useOwnerOrAdmin();
  const canAnswer = ownerOrAdmin === true && !guest;
  const key = threadId && live.requestId ? workDecisionKey(threadId, live.requestId) : null;
  const decision = useStoreSelector(state => key ? state.workDecisions?.get(key) : undefined);
  const confirmed = !!(live.answered || live.dismissed || live.expired || live.teamSetupRequest?.result);
  const card = !confirmed && decision?.phase === "applied" && decision.receipt ? decision.receipt : live;
  const result = card.teamSetupRequest?.result ?? (!confirmed && decision?.phase === "applied" ? decision.result : undefined);
  const created = result?.bots.find(bot => bot.action === "created");
  const createdId = workIdInThread(threadId, created?.id);
  const destination = createdId ? bots.find(bot => bot.id === createdId) : undefined;
  const planned = threadId && createdId ? createdWorkThread(threadId, card, createdId) : undefined;
  const switchingAway = destination?.switchingTo && destination.switchingTo !== planned;
  const available = destination && !destination.hidden && planned !== null &&
    (!planned || destination.threadId === planned || destination.tasks?.some(task => task.threadId === planned));
  const possibleContinuation = result?.state === "denied" && !!card.teamSetupRequest?.workBotOffer?.sourceMessageId;
  const closed = closedWithoutTarget(result, card) && !!card.teamSetupRequest?.workBotOffer?.sourceMessageId;
  const source = useStoreSelector<ReturnType<typeof workSourceSnapshot>>(state =>
    possibleContinuation || createdId || closed || decision?.phase === "applied" || decision?.phase === "uncertain"
      ? workSourceSnapshot(state, card, threadId) : {}, sameFields);
  const applied = decision?.phase === "applied" ? decision : undefined;
  const legacyDecline = possibleContinuation && !source.source && !source.fork && !applied?.routing && !applied?.routingState &&
    (applied?.legacyDecline || (source.hasUnroutedSource && applied?.verification !== "dispatching"));
  const continuedHere = possibleContinuation && !legacyDecline;
  const unresolved = decision?.phase === "applied" && decision.verification
    ? decision
    : decision?.phase === "uncertain" && (!confirmed || closed || continuedHere || (result?.state === "applied" && live.teamSetupRequest?.workBotOffer?.sourceMessageId))
      ? decision : undefined;
  const liveRoute = liveWorkOutcome(threadId, card, result, source, true, applied?.routing);
  const outcome = liveRoute?.verification ? undefined : liveRoute;
  const pendingCopy = useStoreSelector(state => {
    if (!threadId || !outcome?.routing || !source.source || !source.fork) return false;
    const owner = workIdInThread(threadId, card.teamSetupRequest?.botId);
    const sourceId = card.teamSetupRequest?.workBotOffer?.sourceMessageId;
    if (!owner || !sourceId) return false;
    const rows = source.source.state === "waiting_choice" || source.source.state === "dispatching"
      ? state.bots.find(bot => bot.id === owner && bot.threadId === threadId)?.messages
      : state.forkPanel?.messages;
    const message = rows?.find(row => row.id === sourceId);
    return !!message && !!acknowledgedRouting(threadId, owner, message, outcome);
  });
  const recovery = outcome || legacyDecline ? undefined : unresolved;
  const remote = createdId && planned !== null && threadId && canAnswer && !destination && !recovery && result?.state === "applied" &&
    isRecoveredPlaceBot(threadId, createdId);
  const section = useRef<HTMLElement>(null);
  const focused = useRef<string | null>(null);
  const recoveryButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => { focused.current = document.activeElement === button ? key : null; };
  }, [key]);
  useLayoutEffect(() => {
    if (recovery || !focused.current) return;
    if (focused.current === key && document.activeElement === document.body) {
      const controls = section.current;
      (controls?.querySelector<HTMLElement>("button:not(:disabled)") ?? controls)?.focus({ preventScroll: true });
    }
    focused.current = null;
  }, [key, recovery]);
  const appliedError = outcome?.error ?? (decision?.phase === "applied"
    ? (outcome && decision.routing ? undefined : decision.error) ?? (available ? undefined : decision.navigationError)
    : undefined);
  const routingState = outcome?.routing?.state ?? applied?.routing?.state ?? applied?.routingState;
  const continued = continuedHere && !recovery && !appliedError && routingState === "dispatched";
  const keepReceipt = !!(applied?.routing || applied?.routingState || (legacyDecline && applied?.legacyDecline)) &&
    (!outcome || hasRoutingConflict(threadId, applied?.routing, source));
  useLayoutEffect(() => {
    if (!key || !pendingCopy || !outcome || decision?.phase === "pending" || (applied?.routing && !applied.verification)) return;
    dispatch({ type: "workDecision", key, expected: decision, decision: { ...outcome, navigationError: applied?.navigationError } });
  }, [key, pendingCopy, outcome, decision, applied, dispatch]);
  useEffect(() => {
    if (!key || decision?.phase === "pending" || appliedError || recovery || keepReceipt || pendingCopy) return;
    if (continuedHere && !outcome && canAnswer && messageId && card.teamSetupRequest && result) {
      const receipt = { ...card, teamSetupRequest: { ...card.teamSetupRequest, result } };
      dispatch({ type: "workDecision", key, expected: decision,
        decision: { phase: "applied", result, receipt, verification: liveRoute?.verification ?? "unknown", routing: liveRoute?.routing } });
    } else if (confirmed && decision) {
      dispatch({ type: "workDecision", key, expected: decision });
    }
  }, [confirmed, decision, dispatch, key, appliedError, recovery, keepReceipt, pendingCopy, continuedHere, outcome, liveRoute, canAnswer, messageId, card, result]);
  const pending = !confirmed && !result && card === live;
  const uncertain = decision?.phase === "uncertain";
  const busy = decision?.phase === "pending";
  const error = pending && (uncertain || decision?.phase === "failed") ? decision.error : appliedError;
  const decide = (behavior: "allow" | "deny") => {
    if (!threadId || !card.requestId || !pending || busy || uncertain || decision?.phase === "applied") return;
    dispatch({ type: "decideRequest", threadId, requestId: card.requestId, behavior, openCreatedBot: behavior === "allow",
      ...(card.teamSetupRequest?.workBotOffer?.sourceMessageId ? { workOffer: card } : {}) });
  };

  return <section ref={section} tabIndex={-1} data-work-bot-offer className="w-full max-w-[640px] rounded-2xl border border-hairline bg-card p-4">
    {continued ? <p role="status" className="font-semibold text-ink"><span aria-hidden="true">✓ </span>{t("workBotOffer.continueHere")}</p>
      : <p className="font-semibold text-ink">{created ? t("workBotOffer.created", { name: created.name }) : card.title}</p>}
    {pending && <details className="mt-2 text-sm text-ink-secondary">
      <summary className="cursor-pointer">{t("approval.applied.details")}</summary>
      <p className="mt-2 whitespace-pre-line break-words">{card.subtitle}</p>
    </details>}
    {pending && !card.teamSetupRequest?.workBotOffer?.contextBlock && <p className="mt-2 text-sm text-ink-secondary">{t("workBotOffer.queuedNotice")}</p>}
    {pending && card.teamSetupRequest?.workBotOffer?.contextBlock && <p role="status" className="mt-2 text-sm text-ink-secondary">{t(card.teamSetupRequest.workBotOffer.contextBlock === "data" ? "server.workBot.dataUnavailable" : "server.workBot.fileUnavailable")}</p>}
    {error && <p role="alert" className="mt-2 break-words text-sm text-ink">{plainErrorLine(error) ?? error}</p>}
    {(continuedHere || created) && !recovery && !outcome?.error && routingState === "held_for_review" && <p role="status" className="mt-2 text-sm text-ink-secondary">{t("workBotRouting.heldCopy")}</p>}
    {threadId && messageId && canAnswer && recovery && (
      <div className="mt-3 flex flex-wrap items-center gap-2" aria-busy={!!recovery.checking}>
        {recovery.phase === "applied" && <span role="status" className="text-sm text-ink-secondary">
          {t(recovery.verification === "dispatching" ? "workBotRouting.dispatching" : "vm.main.statusUnavailable")}
        </span>}
        <button type="button" className={ASK_SECONDARY_BUTTON} aria-disabled={!!recovery.checking}
          ref={recoveryButton}
          onClick={() => void refreshWorkDecision(threadId, messageId, live, recovery, dispatch, source)} title={t("activity.refresh")}><ActionIcon label={t("activity.refresh")} name="RefreshCw" /></button>
      </div>
    )}
    {pending && threadId && canAnswer && !uncertain && decision?.phase !== "applied" && <div aria-busy={busy} className="mt-3 flex flex-wrap gap-2">
      {!card.teamSetupRequest?.workBotOffer?.contextBlock && <button type="button" disabled={busy} onClick={() => decide("allow")} className={askPrimary(undefined).className}>{card.options[0]}</button>}
      <button type="button" disabled={busy} onClick={() => decide("deny")} className={card.teamSetupRequest?.workBotOffer?.contextBlock ? askPrimary(undefined).className : ASK_SECONDARY_BUTTON}>{t(card.teamSetupRequest?.workBotOffer?.contextBlock ? "workBotOffer.continueHere" : "notice.notNow")}</button>
    </div>}
    {pending && (guest || ownerOrAdmin === false) && <p className="mt-2 text-sm">{t("chat.cloudGuest.ownerApproves")}</p>}
    {!pending && !continuedHere && <div role="status" className="mt-2 text-sm text-ink-secondary">
      {created ? createdId && available
        ? <button type="button" className={ASK_SECONDARY_BUTTON} onClick={() => dispatch(planned && (destination.threadId !== planned || switchingAway)
          ? { type: "switchTask", botId: createdId, threadId: planned }
          : { type: "select", id: createdId })}>{t("canvas.openBotChat", { name: created.name })}</button>
        : remote && threadId && createdId && planned !== null
        ? <OpenRecoveredBot key={JSON.stringify([key, createdId, planned])} threadId={threadId} targetThreadId={planned} id={createdId} name={created.name} />
        : null
        : card.held ?? result?.error ?? t(card.expired ? "approval.status.expired" : "approval.status.cancelled")}
    </div>}
  </section>;
}
