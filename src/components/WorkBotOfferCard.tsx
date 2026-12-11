import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useCloudGuest } from "@/lib/cloud-guest";
import { t } from "@/lib/i18n";
import { type OptionCardData } from "@/state/store";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { ASK_SECONDARY_BUTTON, askPrimary } from "./AskCard";

export function WorkBotOfferCard({ card, threadId }: { card: OptionCardData; threadId?: string }) {
  const dispatch = useStoreDispatch();
  const bots = useStoreSelector(state => state.bots);
  const guest = useCloudGuest();
  const canAnswer = useOwnerOrAdmin() !== false && !guest;
  const result = card.teamSetupRequest?.result;
  const created = result?.bots.find(bot => bot.action === "created");
  const available = created && bots.some(bot => bot.id === created.id && !bot.hidden);
  const pending = !card.answered && !card.dismissed && !card.expired && !result;
  const decide = (behavior: "allow" | "deny") => {
    if (threadId && card.requestId) dispatch({ type: "decideRequest", threadId, requestId: card.requestId, behavior, openCreatedBot: behavior === "allow" });
  };

  return <section data-work-bot-offer className="w-full max-w-[640px] rounded-2xl border border-hairline bg-card p-4">
    <p className="font-semibold text-ink">{created ? t("workBotOffer.created", { name: created.name }) : card.title}</p>
    {pending && <details className="mt-2 text-sm text-ink-secondary">
      <summary className="cursor-pointer">{t("approval.applied.details")}</summary>
      <p className="mt-2 whitespace-pre-line break-words">{card.subtitle}</p>
    </details>}
    {pending && !card.teamSetupRequest?.workBotOffer?.contextBlock && <p className="mt-2 text-sm text-ink-secondary">{t("workBotOffer.queuedNotice")}</p>}
    {pending && card.teamSetupRequest?.workBotOffer?.contextBlock && <p role="status" className="mt-2 text-sm text-ink-secondary">{t(card.teamSetupRequest.workBotOffer.contextBlock === "data" ? "server.workBot.dataUnavailable" : "server.workBot.fileUnavailable")}</p>}
    {pending && threadId && canAnswer && <div className="mt-3 flex flex-wrap gap-2">
      {!card.teamSetupRequest?.workBotOffer?.contextBlock && <button type="button" onClick={() => decide("allow")} className={askPrimary(undefined).className}>{card.options[0]}</button>}
      <button type="button" onClick={() => decide("deny")} className={card.teamSetupRequest?.workBotOffer?.contextBlock ? askPrimary(undefined).className : ASK_SECONDARY_BUTTON}>{t(card.teamSetupRequest?.workBotOffer?.contextBlock ? "workBotOffer.continueHere" : "notice.notNow")}</button>
    </div>}
    {pending && !canAnswer && <p className="mt-2 text-sm">{t("chat.cloudGuest.ownerApproves")}</p>}
    {!pending && <div role="status" className="mt-2 text-sm text-ink-secondary">
      {created ? available
        ? <button type="button" className={ASK_SECONDARY_BUTTON} onClick={() => dispatch({ type: "select", id: created.id })}>{t("canvas.openBotChat", { name: created.name })}</button>
        : null
        : card.held ?? t(card.expired ? "approval.status.expired" : "approval.status.cancelled")}
    </div>}
  </section>;
}
