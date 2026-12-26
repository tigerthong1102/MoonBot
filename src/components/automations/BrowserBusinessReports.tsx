import { api } from "@/state/api";
import type { Routine } from "@/lib/routines";
import { CronSchedulePreview } from "../routines/CronScheduleFields";
import { lazy, Suspense, useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import type { BusinessOffer } from "@/lib/business-offers";
import { useStoreSelector } from "@/state/store-select";
import { Select } from "../Select";
import { BusinessBlueprintForm } from "./BusinessBlueprintForm";
import { BusinessOffers } from "./BusinessOffers";

const ReconcileFiles = lazy(() => import("../../business-reconciliation/ReconcileFiles"));

export function BrowserBusinessReports() {
  const bots = useStoreSelector(s => s.bots);
  const selectedId = useStoreSelector(s => s.selectedId);
  const [id, select] = useState(selectedId);
  const [page, open] = useState<BusinessOffer | "demo" | "files" | null>(null);
  const [saved, setSaved] = useState(false);
  const [revision, update] = useState(0);
  const bot = bots.find(b => b.id === id) ?? (page ? undefined : bots[0]);
  if (!bot && page) return <button type="button" className="ui-button" onClick={() => open(null)}>{t("automations.newBox.back")}</button>;
  const selectPage = (next: NonNullable<typeof page>) => { if (bot) { select(bot.id); setSaved(false); open(next); } };
  if (!bot) return <p>{t("automations.newBox.noBots")}</p>;
  if (page === "files") return <Suspense fallback={<button onClick={() => open(null)}>{t("reconcile.close")}</button>}>
    <ReconcileFiles key={bot.id} threadId={bot.threadId} t={t} dropdown={Select} close={() => open(null)} />
  </Suspense>;
  return <section className="mb-6 min-w-0 space-y-3 text-sm">
    <h2 className="font-medium">{t("blueprint.catalog")}</h2>
    <label className="grid min-w-0 gap-1">{t("automations.newBox.bot")}
      <Select value={bot.id} disabled={!!page} onChange={e => { select(e.target.value); setSaved(false); }}>
        {bots.map(b => <option value={b.id} key={b.id}>{b.name}</option>)}
      </Select>
    </label>
    {page ? <BusinessBlueprintForm key={bot.id} bot={bot} hosted offer={page === "demo" ? undefined : page}
      onBack={() => open(null)} onClose={() => { setSaved(true); open(null); }} /> : <>
      {saved && <p role="status">{t("common.saved")} · {t("routines.cron.pausedPreview")}</p>}
      <BusinessOffers key={bot.id + ":" + revision} hosted bot={bot} choose={selectPage} />
      <PausedReports key={bot.id} botId={bot.id} removed={() => { setSaved(false); update(n => n + 1); }} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ui-button" onClick={() => selectPage("demo")}>{t("blueprint.try")}</button>
        <button type="button" className="ui-button" onClick={() => selectPage("files")}>{t("reconcile.title")}</button>
      </div>
    </>}
  </section>;
}

function PausedReports({ botId, removed }: { botId: string; removed(): void }) {
  const [reports, setReports] = useState<Routine[]>([]);
  const [confirm, ask] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void api<{ routines: Routine[] }>("/api/routines", { cache: "no-store" }).then(({ routines }) => {
      if (current) setReports(routines.filter(r => r.botId === botId && r.businessReport && r.enabled === false));
    }).catch(() => { if (current) setError(t("routines.unreadable")); });
    return () => { current = false; };
  }, [botId]);
  async function discard(id: string) {
    if (busy || confirm !== id) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/routines/" + encodeURIComponent(id), { method: "DELETE" });
      setReports(items => items.filter(r => r.id !== id));
      ask("");
      removed();
    } catch { setError(t("settings.profile.saveError")); }
    finally { setBusy(false); }
  }
  return <>
    {error && <p role="alert" className="text-warning">{error}</p>}
    {reports.map(report => <details key={report.id} className="space-y-2 rounded-lg bg-raised p-3">
      <summary className="cursor-pointer break-words">{report.name} · {t("common.saved")}</summary>
      <p className="break-words">{report.prompt}</p>
      {report.schedule.type === "cron" && <CronSchedulePreview schedule={report.schedule} paused />}
      {confirm === report.id ? <div className="flex flex-wrap gap-2">
        <button type="button" className="ui-button" disabled={busy} onClick={() => ask("")}>{t("common.cancel")}</button>
        <button type="button" className="ui-button text-danger" disabled={busy} onClick={() => void discard(report.id)}>{t("common.delete")} · {report.name}</button>
      </div> : <button type="button" className="ui-button" disabled={busy} onClick={() => ask(report.id)}>{t("common.delete")}</button>}
    </details>)}
  </>;
}
