import { ActionIcon } from "@/components/ActionIcon";
import "./business-report.css";
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { supportsReadOnlyRoutine } from "../../../shared/routines";
import { buildBusinessRoutine, businessDemo, businessTemplates, reportPeriod, templateSources, type BlueprintFields, type BusinessTemplate } from "@/lib/business-automations";
import { businessOffers, dismissOffer, offerOwner, type BusinessOffer } from "@/lib/business-offers";
import { preloadConnectedApps } from "@/lib/connected-apps";
import { readSessionState } from "@/lib/session";
import { CronSchedulePreview } from "../routines/CronScheduleFields";
import { activeLocale, subscribeLocale, t } from "@/lib/i18n";
import { ApiError } from "@/state/api";
import { api, type Bot } from "@/state/store";
import { useStoreDispatch, useStoreSelector, sameFields } from "@/state/store-select";
import { Select } from "../Select";
import { ResultsDestination, resultsOfPlace, RoutineAudience } from "../routines/ResultsDestination";

export function BusinessBlueprintForm({ bot, offer, onBack, onClose, hosted = false }: { hosted?: boolean; bot: Bot; offer?: BusinessOffer; onBack(): void; onClose(): void }) {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(({ config, instances, bots, selectedId, activeView }) => ({ config, instances, bots, selectedId, activeView }), sameFields);
  const [fields, setFields] = useState<BlueprintFields>({ template: offer?.template ?? "receivables", source: offer?.source ?? "Gmail", days: 7, recurrence: "weekdays",
    time: "08:00", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
  const [destination, setDestination] = useState<string | null | undefined>(() => resultsOfPlace(state, bot.id) ?? null);
  const recipient = useRef(destination);
  const [showDemo, setShowDemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const driver = state.instances.find(instance => instance.instanceId === bot.modelSelection.instanceId)?.driverKind;
  const supported = (hosted ? !!offer : supportsReadOnlyRoutine(driver)) &&
    (!offer || (bot.composio !== false && (hosted || !state.config?.team)));
  const locale = useSyncExternalStore(subscribeLocale, activeLocale, activeLocale);
  const preview = useMemo(() => {
    try { return buildBusinessRoutine(fields, bot.id, destination); } catch { return null; }
  }, [fields, bot.id, destination, locale]);
  const pending = useRef(0);
  useLayoutEffect(() => () => { pending.current++; }, [bot.id, bot.connectorScopes, state.config?.team, supported, offer?.key, destination, fields, locale]);
  const setRecipient = (next: typeof destination) => {
    if (submitting.current || destination === next) return;
    pending.current++;
    recipient.current = next;
    setDestination(next);
  };
  const change = (patch: Partial<BlueprintFields>) => {
    if (submitting.current) return;
    pending.current++;
    setFields(previous => ({ ...previous, ...patch }));
    setError("");
    setShowDemo(false);
  };
  const selectTemplate = (template: BusinessTemplate) => change({ template, source: templateSources[template][0] });
  async function save() {
    if (submitting.current || recipient.current !== destination || !supported || !preview) return;
    const attempt = ++pending.current;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const input = preview;
      if (offer && !hosted) {
        const [inventory, owner] = await Promise.all([preloadConnectedApps(true, true, true), readSessionState(undefined, true).then(offerOwner)]);
        const live = await businessOffers(inventory, owner, bot.id, bot.connectorScopes, []);
        if (attempt !== pending.current || state.config?.team || !live.some(item => item.key === offer.key)) throw new Error(t("blueprint.invalid"));
      }
      const body = offer ? {
        ...input, fromBusinessOffer: true, businessOfferKey: offer.key,
        businessReport: { template: offer.template, days: fields.days },
      } : input;
      const response = await api(hosted ? "/api/connectors/reports" : "/api/routines", { method: "POST", body: JSON.stringify(body) });
      if (offer && !hosted) void dismissOffer(offer).catch(() => {});
      if (!hosted) dispatch({ type: "routinePatched", routine: response.routine });
      if (attempt === pending.current) onClose();
    } catch (failure) {
      if (failure instanceof ApiError && failure.body?.code === "business_offer_exists") setError(t("common.saved") + " · " + preview?.name);
      else if (failure instanceof ApiError && failure.body?.code === "business_offer_invalid") setError(t("blueprint.invalid"));
      else setError(failure instanceof Error ? failure.message : String(failure));
    }
    finally { submitting.current = false; setBusy(false); }
  }
  const inputClass = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-ink";
  return <form className="business-report-form mt-4 space-y-4 text-[13px] text-ink-secondary" onSubmit={event => { event.preventDefault(); void save(); }}>
    <fieldset className="grid gap-3 sm:grid-cols-2" disabled={busy}>
      <label className="grid min-w-0 gap-1">{t("blueprint.report")}
        <Select disabled={!!offer} value={fields.template} onChange={e => selectTemplate(e.target.value as BusinessTemplate)}>
          {businessTemplates.map(template => <option key={template} value={template}>{t(`blueprint.${template}`)}</option>)}
        </Select>
      </label>
      <label className="grid min-w-0 gap-1">{t("blueprint.source")}
        <Select disabled={!!offer} value={fields.source} onChange={e => change({ source: e.target.value as BlueprintFields["source"] })}>
          {templateSources[fields.template].map(source => <option key={source}>{source}</option>)}
        </Select>
      </label>
      <label className="grid min-w-0 gap-1">{t("blueprint.window")}
        <Select value={fields.days} onChange={e => change({ days: Number(e.target.value) as BlueprintFields["days"] })}>
          {([1, 7, 30] as const).map(days => <option key={days} value={days}>{reportPeriod("blueprint.days", days)}</option>)}
        </Select>
      </label>
      <label className="grid min-w-0 gap-1">{t("blueprint.repeat")}
        <Select value={fields.recurrence} onChange={e => change({ recurrence: e.target.value as BlueprintFields["recurrence"] })}>
          <option value="everyday">{t("routines.repeat.daily")}</option><option value="weekdays">{t("routines.repeat.weekdays")}</option>
          <option value="weekends">{t("widget.days.weekends")}</option>
        </Select>
      </label>
      <label className="grid min-w-0 gap-1">{t("blueprint.time")}<input type="time" required className={inputClass} value={fields.time} onChange={e => change({ time: e.target.value })} /></label>
      <label className="grid min-w-0 gap-1">{t("routines.cron.timeZone")}<input required className={inputClass} value={fields.timeZone} onChange={e => change({ timeZone: e.target.value })} /></label>
    </fieldset>
    {!preview && <p role="alert" className="text-warning">{t("blueprint.invalid")}</p>}
    {preview?.schedule.type === "cron" && <CronSchedulePreview schedule={preview.schedule} paused />}
    <fieldset className="min-w-0" disabled={busy}>
      <ResultsDestination bot={bot} value={destination} onChange={setRecipient} team={Boolean(state.config?.team)} disabled={busy} />
    </fieldset>
    <RoutineAudience team={state.config?.team} bot={bot} value={destination} />
    <button type="button" onClick={() => setShowDemo(true)} className="ui-button">{t("blueprint.try")}</button>
    {showDemo && <section aria-live="polite" className="rounded-lg bg-raised p-3"><h3 className="font-medium text-ink">{t("blueprint.demo")}</h3>
      <p className="my-2 break-words">{preview?.prompt ?? t("blueprint.invalid")}</p>
      <ul>{businessDemo(fields).map(row => <li key={row}>{row}</li>)}</ul></section>}
    {!hosted && !supported && <p role="note">{offer ? t("blueprint.invalid") : t("blueprint.engine")}</p>}
    {error && <p role="alert" className="text-warning">{error}</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" disabled={busy} className="ui-button" onClick={onBack} title={t("automations.newBox.back")}><ActionIcon label={t("automations.newBox.back")} name="ArrowLeft" /></button>
      <span role="status" aria-live="polite" aria-atomic="true" className="ms-auto text-[13px] text-ink-secondary">{busy ? t("common.saving") : ""}</span>
      {(!hosted || offer) && <button type="submit" disabled={busy || !supported || !preview} className="ui-button ui-button-pill ui-button-primary">{t("blueprint.install")}</button>}
    </div>
  </form>;
}
