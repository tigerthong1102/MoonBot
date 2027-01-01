// Modified for StartupBot.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api } from "@/state/store";
import { formatResetDistance } from "@/lib/reset-distance";
import { quotaText, quotaUsedText } from "@/lib/quota-display";
import { nextPlanTickDelay } from "@/lib/plan-reset-duration";
import { intlLocale, t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { CHATGPT_PLAN_NAME } from "@/lib/engine-name";
import { Card, SIMPLE_CARD, SettingsEmptyRow, SettingsGroup, SettingsLook, SettingsRows } from "./SettingsPrimitives";
import { UsageSummaryCard } from "./CloudUsageMeter";
import { formatPlanSpend, type PlanSpend } from "@/lib/plan-spend";

interface PlanWindow {
  available: boolean;
  remainingPercent: number | null;
  usedPercent: number | null;
  resetsAt: string | null;
}

interface PlanExtra {
  label: string;
  remainingPercent: number;
  usedPercent: number;
  resetsAt: string | null;
  spend?: PlanSpend;
}

interface PlanModelUsage {
  name: string;
  windows: PlanExtra[];
}

interface PlanProvider {
  id: string;
  name: string;
  driver: string;
  plan: string | null;
  ok: boolean;
  error: string | null;
  fiveHour: PlanWindow;
  weekly: PlanWindow;
  extra: PlanExtra[];
  models?: PlanModelUsage[];
}

interface PlanUsageReport {
  computerName?: string | null;
  fetchedAt: string;
  providers: PlanProvider[];
}

function resetDeadlines(report: PlanUsageReport): number[] {
  const times = new Set<number>();
  for (const provider of report.providers) {
    if (!provider.ok) continue;
    const stamps = [
      provider.fiveHour.available ? provider.fiveHour.resetsAt : null,
      provider.weekly.available ? provider.weekly.resetsAt : null,
      ...provider.extra.map((extra) => extra.resetsAt),
      ...(provider.models ?? []).flatMap((model) => model.windows.map((entry) => entry.resetsAt)),
    ];
    for (const resetsAt of stamps) {
      if (!resetsAt) continue;
      const at = Date.parse(resetsAt);
      if (Number.isFinite(at)) times.add(at);
    }
  }
  return [...times];
}

function usageTone(used: number): string {
  if (used >= 90) return "bg-danger";
  if (used >= 70) return "bg-warning";
  return "bg-success";
}

function windowLabel(label: string): string {
  if (label === "5-hour") return t("planUsage.fiveHour");
  if (label === "Weekly") return t("planUsage.weekly");
  if (label === "Monthly") return t("routines.repeat.monthly");
  if (label === "Monthly spend") return t("planUsage.monthlySpend");
  return label;
}

function providerLabel(provider: Pick<PlanProvider, "name">): string {
  const normalized = provider.name.trim().toLowerCase();
  if (normalized === "chatgpt plan") return CHATGPT_PLAN_NAME;
  if (normalized === "claude (api key)") return t("planUsage.provider.claudeApiKey");
  return provider.name;
}

function providerError(provider: Pick<PlanProvider, "error">): string | null {
  const message = provider.error?.trim();
  if (!message) return null;
  const signIn = /^Sign in again in (.+)$/i.exec(message);
  return signIn ? t("planUsage.signInAgain", { provider: providerLabel({ name: signIn[1]! }) }) : message;
}

function currentWindow(window: Pick<PlanWindow, "resetsAt">, now: number): boolean {
  return window.resetsAt === null || Date.parse(window.resetsAt) > now;
}

function WindowRow({
  label,
  window,
  now,
  usedHeadline = false,
  detail,
}: {
  label: string;
  window: PlanWindow;
  now: number;
  usedHeadline?: boolean;
  detail?: string;
}) {
  const current = currentWindow(window, now);
  const when = window.available && current ? formatResetDistance(window.resetsAt, now) : null;
  const used = Math.min(100, Math.max(0, window.usedPercent ?? 0));
  const usedLabel = quotaUsedText(100 - used);
  const headline = usedHeadline
    ? window.usedPercent == null ? null : t("planUsage.used", { used: usedLabel })
    : window.remainingPercent == null ? null : t("planUsage.left", { remaining: quotaText(window.remainingPercent) });
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
      <div className="text-[12px] text-ink-secondary">{label}</div>
      {window.available && current && headline ? (
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2 text-[13px] text-ink">
            <span className="tabular-nums">{headline}</span>
            {detail && <span data-plan-spend className="text-[12px] tabular-nums text-ink-secondary">{detail}</span>}
            {when && <span className="text-[12px] text-ink-secondary">{t("planUsage.resetsIn", { when })}</span>}
          </div>
          <div
            className="mt-1 h-1.5 overflow-hidden rounded-full bg-inset"
            role="meter"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={used < 1 || used > 99 ? used : 100 - Math.round(100 - used)}
            aria-valuetext={headline}
          >
            <div className={cn("h-full rounded-full", usageTone(used))} style={{ width: `${used}%` }} />
          </div>
        </div>
      ) : (
        <div className="text-[12px] text-ink-secondary">{t(window.available && !current ? "limits.unavailable" : "planUsage.notReported")}</div>
      )}
    </div>
  );
}

function usePlanUsage() {
  const [report, setReport] = useState<PlanUsageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const refreshedDeadlines = useRef(new Set<number>());

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    setError("");
    try {
      const data = await api<PlanUsageReport>(refresh ? "/api/plan-usage?refresh=1" : "/api/plan-usage");
      setReport(data);
      setNow(Date.now());
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t("planUsage.fetchError"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    if (!report) return;
    const deadlines = resetDeadlines(report);
    if (!deadlines.length) return;
    let timer: number | undefined;
    const tick = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      const current = Date.now();
      setNow(current);
      const delay = nextPlanTickDelay(current, deadlines);
      if (delay !== null) timer = window.setTimeout(tick, delay);
      if (loading) return;
      const due = deadlines.filter(at => at <= current && !refreshedDeadlines.current.has(at));
      if (!due.length) return;
      for (const deadline of due) refreshedDeadlines.current.add(deadline);
      void load(true);
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [report, loading, load]);

  return { report, loading, error, now, load };
}

/** The budget of a plan with no weekly window, to stand in for the weekly figure. */
export function monthlySpend(report: Pick<PlanUsageReport, "providers"> | null, now = Date.now()): { provider: PlanProvider; budget: PlanExtra } | null {
  for (const provider of report?.providers ?? []) {
    const budget = provider.ok && !provider.weekly.available
      ? provider.extra.find((extra) => extra.label === "Monthly spend" && currentWindow(extra, now)) : undefined;
    if (budget) return { provider, budget };
  }
  return null;
}

export function busiestWeekly(report: Pick<PlanUsageReport, "providers"> | null, now = Date.now()): { provider: PlanProvider; used: number } | null {
  let busiest: { provider: PlanProvider; used: number } | null = null;
  for (const provider of report?.providers ?? []) {
    const used = provider.ok && provider.weekly.available && currentWindow(provider.weekly, now) ? provider.weekly.usedPercent : null;
    if (used !== null && (!busiest || used > busiest.used)) busiest = { provider, used };
  }
  return busiest;
}

export function PlanUsageSummary() {
  const { report, now } = usePlanUsage();
  if (!report) return null;
  const busiest = busiestWeekly(report, now);
  const spending = busiest ? null : monthlySpend(report, now);
  if (spending) {
    const name = providerLabel(spending.provider);
    const used = Math.round(Math.min(100, Math.max(0, spending.budget.usedPercent)));
    return <UsageSummaryCard kind="plan" title={t("settings.simple.billing.monthlySpend", { provider: name })} percent={used} label={`${name}: ${t("planUsage.used", { used })}`}
      note={spending.budget.spend ? formatPlanSpend(spending.budget.spend) : null} />;
  }
  if (!busiest) {
    return <section data-usage-summary="own-ai" className={cn(SIMPLE_CARD, "px-4 py-3.5 text-[14px] leading-5 text-ink-secondary")}>{t("settings.simple.billing.ownAi")}</section>;
  }
  const percent = Math.round(Math.min(100, Math.max(0, busiest.used)));
  const when = formatResetDistance(busiest.provider.weekly.resetsAt, now);
  const name = providerLabel(busiest.provider);
  return (
    <UsageSummaryCard kind="plan" title={t("settings.simple.billing.weekly", { provider: name })} percent={percent} label={`${name}: ${t("planUsage.used", { used: percent })}`}
      note={when ? t("planUsage.resetsIn", { when }) : null} />
  );
}

export function PlanUsage() {
  const { report, loading, error, now, load } = usePlanUsage();
  const settings = useContext(SettingsLook);

  // Settings: an empty state is one quiet row, and Refresh is the section's action.
  if (settings && (!report || report.providers.length === 0)) {
    return (
      <SettingsGroup label={t("settings.spending.aiLimits")} block="plan-usage"
        actions={<button type="button" onClick={() => void load(true)} disabled={loading} className="settings-quiet flex cursor-pointer items-center gap-1.5" title={t("planUsage.refresh")} data-compact-action="">{loading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}<span className="sr-only">{t("planUsage.refresh")}</span></button>}
        footnote={error ? <span role="alert" className="text-danger">{error}</span> : undefined}>
        <SettingsRows><SettingsEmptyRow>{loading && !report ? t("planUsage.loading") : t("planUsage.emptyShort")}</SettingsEmptyRow></SettingsRows>
      </SettingsGroup>
    );
  }

  return (
    <Card title={t("planUsage.title")} subtitle={t("planUsage.subtitle")}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="text-[12px] text-ink-secondary">
          {report?.computerName ?? t("rail.thisComputer")}
          {report?.fetchedAt && Number.isFinite(Date.parse(report.fetchedAt)) && <> · <time dateTime={report.fetchedAt}>{new Date(report.fetchedAt).toLocaleString(intlLocale())}</time></>}
        </span>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading}
          aria-label={t("planUsage.refresh")}
          title={t("planUsage.refresh")}
          className="rounded-md p-2 text-ink-secondary hover:bg-control hover:text-ink disabled:opacity-50"
        >
          {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
        </button>
      </div>
      {loading && !report && <p role="status" className="text-[13px] text-ink-secondary">{t("planUsage.loading")}</p>}
      {error && <p role="alert" className="mb-3 text-[13px] text-danger">{error}</p>}
      {report && report.providers.length === 0 && (
        <p className="text-[13px] text-ink-secondary">{t("planUsage.noAccounts")}</p>
      )}
      {report && report.providers.length > 0 && (
        <div className="flex flex-col gap-4">
          {report.providers.map((provider) => (
            <div key={provider.id} className="border-t border-hairline/30 pt-3 first:border-t-0 first:pt-0">
              <div className="mb-2 flex min-w-0 items-baseline gap-2">
                <span className="truncate text-[14px] font-medium text-ink">{providerLabel(provider)}</span>
                {report.providers.some(other => other.id !== provider.id && other.name === provider.name) && <code className="text-[12px] text-ink-secondary">{provider.id}</code>}
                {provider.plan && <span className="truncate text-[12px] text-ink-secondary">{provider.plan}</span>}
              </div>
              {provider.ok ? (
                <div className="flex flex-col gap-2">
                  <WindowRow label={t("planUsage.fiveHour")} window={provider.fiveHour} now={now} />
                  <WindowRow label={t("planUsage.weekly")} window={provider.weekly} now={now} />
                  {provider.extra.map((extra, index) => (
                    <WindowRow
                      key={`${extra.label}-${index}`}
                      label={windowLabel(extra.label)}
                      now={now}
                      usedHeadline={Boolean(extra.spend)}
                      detail={extra.spend ? formatPlanSpend(extra.spend) : undefined}
                      window={{
                        available: true,
                        remainingPercent: extra.remainingPercent,
                        usedPercent: extra.usedPercent,
                        resetsAt: extra.resetsAt,
                      }}
                    />
                  ))}
                  {(provider.models ?? []).length > 0 && (
                    <div className="mt-1 flex flex-col gap-2">
                      <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-ink-secondary">{t("planUsage.byModel")}</div>
                      {(provider.models ?? []).map((model) => (
                        <div key={model.name} className="flex flex-col gap-1">
                          <div className="truncate text-[13px] font-medium text-ink">{model.name}</div>
                          {model.windows.map((entry, index) => (
                            <WindowRow
                              key={`${model.name}-${entry.label}-${index}`}
                              label={windowLabel(entry.label)}
                              now={now}
                              usedHeadline
                              window={{
                                available: true,
                                remainingPercent: entry.remainingPercent,
                                usedPercent: entry.usedPercent,
                                resetsAt: entry.resetsAt,
                              }}
                            />
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[13px] text-danger">{providerError(provider)}</p>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
