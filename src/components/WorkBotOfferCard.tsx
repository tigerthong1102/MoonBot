// Modified for StartupBot.
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { liveWorkOutcome, refreshWorkDecision, workDecisionKey, workIdInThread, workSourceSnapshot } from "@/state/work-decisions";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useCloudGuest } from "@/lib/cloud-guest";
import { plainErrorLine } from "@/lib/plain-error";
import { t } from "@/lib/i18n";
import { type OptionCardData } from "@/state/store";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { ASK_SECONDARY_BUTTON, askPrimary } from "./AskCard";

export function WorkBotOfferCard({ card: live, threadId, messageId }: { card: OptionCardData; threadId?: string; messageId?: string }) {
  const dispatch = useStoreDispatch();
  const bots = useStoreSelector(state => state.bots);
  const guest = useCloudGuest();
  const canAnswer = useOwnerOrAdmin() !== false && !guest;
  const key = threadId && live.requestId ? workDecisionKey(threadId, live.requestId) : null;
  const decision = useStoreSelector(state => key ? state.workDecisions?.get(key) : undefined);
  const confirmed = !!(live.answered || live.dismissed || live.expired || live.teamSetupRequest?.result);
  const card = !confirmed && decision?.phase === "applied" && decision.receipt ? decision.receipt : live;
  const result = card.teamSetupRequest?.result ?? (!confirmed && decision?.phase === "applied" ? decision.result : undefined);
  const created = result?.bots.find(bot => bot.action === "created");
  const createdId = workIdInThread(threadId, created?.id);
  const available = createdId && bots.some(bot => bot.id === createdId && !bot.hidden);
  const continuedHere = result?.state === "denied" && !!card.teamSetupRequest?.workBotOffer?.sourceMessageId;
  const unresolved = decision?.phase === "applied" && decision.verification
    ? decision
    : decision?.phase === "uncertain" && (!confirmed || continuedHere || (result?.state === "applied" && live.teamSetupRequest?.workBotOffer?.sourceMessageId))
      ? decision : undefined;
  const source = useStoreSelector(state => unresolved || continuedHere || decision?.phase === "applied" ? workSourceSnapshot(state, live, threadId) : {}, sameFields);
  const outcome = liveWorkOutcome(threadId, card, result, source);
  const recovery = outcome ? undefined : unresolved;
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
  const continued = continuedHere && !recovery && !appliedError && (outcome?.routing ?? (decision?.phase === "applied" ? decision.routing : undefined))?.state === "dispatched";
  const keepReceipt = decision?.phase === "applied" && !!decision.routing && !outcome;
  useEffect(() => {
    if (!key || decision?.phase === "pending" || appliedError || recovery || keepReceipt) return;
    if (continuedHere && !outcome && canAnswer && messageId && card.teamSetupRequest && result) {
      const receipt = { ...card, teamSetupRequest: { ...card.teamSetupRequest, result } };
      dispatch({ type: "workDecision", key, expected: decision, decision: { phase: "applied", result, receipt, verification: "unknown" } });
    } else if (confirmed && decision) {
      dispatch({ type: "workDecision", key, expected: decision });
    }
  }, [confirmed, decision, dispatch, key, appliedError, recovery, keepReceipt, continuedHere, outcome, canAnswer, messageId, card, result]);
  const pending = !confirmed && !result && card === live;
  const uncertain = decision?.phase === "uncertain";
  const busy = decision?.phase === "pending";
  const error = pending && (uncertain || decision?.phase === "failed") ? decision.error : appliedError;
  const decide = (behavior: "allow" | "deny") => {
    if (!threadId || !card.requestId || !pending || busy || uncertain || decision?.phase === "applied") return;
    dispatch({ type: "decideRequest", threadId, requestId: card.requestId, behavior, openCreatedBot: behavior === "allow" });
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
    {threadId && messageId && canAnswer && recovery && (
      <div className="mt-3 flex flex-wrap items-center gap-2" aria-busy={!!recovery.checking}>
        {recovery.phase === "applied" && <span role="status" className="text-sm text-ink-secondary">
          {t(recovery.verification === "dispatching" ? "workBotRouting.dispatching" : "vm.main.statusUnavailable")}
        </span>}
        <button type="button" className={ASK_SECONDARY_BUTTON} aria-disabled={!!recovery.checking}
          ref={recoveryButton}
          onClick={() => void refreshWorkDecision(threadId, messageId, live, recovery, dispatch, source)}>
          {t("activity.refresh")}
        </button>
      </div>
    )}
    {pending && threadId && canAnswer && !uncertain && decision?.phase !== "applied" && <div aria-busy={busy} className="mt-3 flex flex-wrap gap-2">
      {!card.teamSetupRequest?.workBotOffer?.contextBlock && <button type="button" disabled={busy} onClick={() => decide("allow")} className={askPrimary(undefined).className}>{card.options[0]}</button>}
      <button type="button" disabled={busy} onClick={() => decide("deny")} className={card.teamSetupRequest?.workBotOffer?.contextBlock ? askPrimary(undefined).className : ASK_SECONDARY_BUTTON}>{t(card.teamSetupRequest?.workBotOffer?.contextBlock ? "workBotOffer.continueHere" : "notice.notNow")}</button>
    </div>}
    {pending && !canAnswer && <p className="mt-2 text-sm">{t("chat.cloudGuest.ownerApproves")}</p>}
    {!pending && !continuedHere && <div role="status" className="mt-2 text-sm text-ink-secondary">
      {created ? available
        ? <button type="button" className={ASK_SECONDARY_BUTTON} onClick={() => dispatch({ type: "select", id: createdId })}>{t("canvas.openBotChat", { name: created.name })}</button>
        : null
        : card.held ?? result?.error ?? t(card.expired ? "approval.status.expired" : "approval.status.cancelled")}
    </div>}
  </section>;
}
