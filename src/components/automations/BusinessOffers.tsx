import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { supportsReadOnlyRoutine } from "../../../shared/routines";
import { businessOffers, dismissOffer, offerOwner, pendingOffers, type BusinessOffer } from "@/lib/business-offers";
import { preloadConnectedApps } from "@/lib/connected-apps";
import { t } from "@/lib/i18n";
import type { Bot } from "@/state/store";
import { sameFields, useStoreSelector } from "@/state/store-select";
import { api } from "@/state/api";
import { readSessionState } from "@/lib/session";

export function BusinessOffers({ bot, choose, hosted = false }: { bot: Bot; hosted?: boolean; choose(offer: BusinessOffer): void }) {
  const { instances, config, routines, routinesLoadState } = useStoreSelector(state => ({
    instances: state.instances, config: state.config, routines: state.routines, routinesLoadState: state.routinesLoadState,
  }), sameFields);
  const [offers, setOffers] = useState<BusinessOffer[]>([]);
  const [error, setError] = useState(false);
  const driver = instances?.find(item => item.instanceId === bot.modelSelection?.instanceId)?.driverKind;
  const enabled = bot.composio !== false && (hosted || (
    supportsReadOnlyRoutine(driver) && !!config && !config.team && routinesLoadState === "ready"
  ));
  useEffect(() => {
    let current = true;
    setOffers([]);
    if (!enabled) return;
    const lookup: Promise<BusinessOffer[]> = hosted
      ? api("/api/connectors/reports?reportBot=" + encodeURIComponent(bot.id), { cache: "no-store" }).then(result => result.offers)
      : Promise.all([preloadConnectedApps(true, true), readSessionState(undefined, true).then(offerOwner)])
      .then(([inventory, owner]) => businessOffers(inventory, owner, bot.id, bot.connectorScopes, routines));
    void lookup.then(pendingOffers)
      .then(items => { if (current) setOffers(items); })
      .catch(() => { if (current) setOffers([]); });
    return () => { current = false; };
  }, [enabled, hosted, bot.id, bot.connectorScopes, routines]);
  if (!enabled || !offers.length) return null;
  const dismiss = async (offer: BusinessOffer) => {
    try {
      await dismissOffer(offer);
      setError(false);
      setOffers(previous => previous.filter(item => item.key !== offer.key));
    } catch { setError(true); }
  };
  return <section className="mt-3 space-y-1" aria-label={t("apps.section.suggested")}>
    <h3 className="text-[12px] font-medium text-ink-secondary">{t("apps.suggested.picked")}</h3>
    {offers.map(offer => {
      const label = t(`blueprint.${offer.template}`) + " · " + offer.source;
      return <div key={offer.key} className="flex items-center gap-1">
        <button type="button" className="min-w-0 flex-1 rounded-lg px-2 py-2 text-start text-[13px] text-ink hover:bg-raised" onClick={() => choose(offer)}>{label}</button>
        <button type="button" className="shrink-0 rounded-lg p-2 text-ink-secondary hover:bg-raised hover:text-ink"
          aria-label={t("notice.dismiss") + " · " + label} onClick={() => void dismiss(offer)}><X size={15} aria-hidden="true" /></button>
      </div>;
    })}
    {error && <p role="alert" className="text-[12px] text-warning">{t("settings.profile.saveError")}</p>}
  </section>;
}
