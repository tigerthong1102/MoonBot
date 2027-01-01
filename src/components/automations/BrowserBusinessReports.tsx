import { ActionIcon } from "@/components/ActionIcon";
import { api } from "@/state/api";
import type { Routine } from "@/lib/routines";
import { CronSchedulePreview } from "../routines/CronScheduleFields";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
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
  if (page && (!bot || (page === "files" && !bot.threadId))) return <button type="button" className="ui-button" onClick={() => open(null)} title={t("automations.newBox.back")}><ActionIcon label={t("automations.newBox.back")} name="ArrowLeft" /></button>;
  const selectPage = (next: NonNullable<typeof page>) => { if (bot) { select(bot.id); setSaved(false); open(next); } };
  if (!bot) return <p>{t("automations.newBox.noBots")}</p>;
  if (page === "files") return <Suspense fallback={<button onClick={() => open(null)} title={t("reconcile.close")}><ActionIcon label={t("reconcile.close")} name="X" /></button>}>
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
        <button type="button" className="ui-button" disabled={!bot.threadId} onClick={() => selectPage("files")}>{t("reconcile.title")}</button>
      </div>
    </>}
  </section>;
}

function PausedReports({ botId, removed }: { botId: string; removed(): void }) {
  const [reports, setReports] = useState<Routine[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void api<{ routines: Routine[] }>("/api/routines", { cache: "no-store" }).then(({ routines }) => {
      if (current) setReports(routines.filter(r => r.botId === botId && r.businessReport && r.enabled === false));
    }).catch(() => { if (current) setError(t("routines.unreadable")); });
    return () => { current = false; };
  }, [botId]);
  return <>
    {error && <p role="alert" className="text-warning">{error}</p>}
    {reports.map(report => <PausedReport key={report.id} report={report} removed={() => {
      setReports(items => items.filter(item => item.id !== report.id));
      removed();
    }} />)}
  </>;
}

const UNDO_MS = 6_000;

function deleteReport(id: string) {
  return api("/api/routines/" + encodeURIComponent(id), { method: "DELETE" });
}

function PausedReport({ report, removed }: { report: Routine; removed(): void }) {
  const [state, setState] = useState<"saved" | "undo" | "deleting" | "failed">("saved");
  const timer = useRef<number | null>(null);
  const summary = useRef<HTMLElement>(null);
  const restoring = useRef(false);
  const id = report.id;
  useEffect(() => {
    if (state === "saved" && restoring.current) {
      restoring.current = false;
      summary.current?.focus();
    }
  }, [state]);
  useEffect(() => () => {
    if (timer.current === null) return;
    window.clearTimeout(timer.current);
    timer.current = null;
    void deleteReport(id).catch(() => undefined);
  }, [id]);

  function discard() {
    if (timer.current !== null || state === "deleting") return;
    setState("undo");
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setState("deleting");
      void deleteReport(id).then(removed, () => setState("failed"));
    }, UNDO_MS);
  }
  function undo() {
    if (timer.current === null) return;
    window.clearTimeout(timer.current);
    timer.current = null;
    restoring.current = true;
    setState("saved");
  }
  const hidden = state === "undo" || state === "deleting";
  return <>
    {hidden && <div role="status" className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 break-words">{report.name} · {state === "undo" ? t("approval.status.routineDeleted") : t("task.bulk.deleting")}</span>
      {state === "undo" && <button type="button" className="ui-button" autoFocus onClick={undo} title={t("common.undo")}><ActionIcon label={t("common.undo")} name="Undo2" /></button>}
    </div>}
    {state === "failed" && <p role="alert" className="text-warning">{t("localApps.removeFailed", { name: report.name })}</p>}
    <details hidden={hidden} className="space-y-2 rounded-lg bg-raised p-3">
      <summary ref={summary} className="cursor-pointer break-words">{report.name} · {t("common.saved")}</summary>
      <p className="break-words">{report.prompt}</p>
      {report.schedule.type === "cron" && <CronSchedulePreview schedule={report.schedule} paused />}
      <button type="button" className="ui-button" onClick={discard}>{t("common.delete")}</button>
    </details>
  </>;
}
