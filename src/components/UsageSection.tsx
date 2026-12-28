// Modified for StartupBot.
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Segmented, SettingsEmptyRow, SettingsGroup, SettingsLook, SettingsRows, SIMPLE_CARD } from "./SettingsPrimitives";
import { ArrowLeft, ChevronRight, Download, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { activeLocale, documentLanguage, t } from "@/lib/i18n";
import { listenLiveFrames } from "@/lib/live-events";
import { modelColor, modelFamily } from "@/lib/model-color";
import { formatTokens, hasFiniteCost, headlineTokens } from "@/lib/usage";
import { currentBotName, fetchTraces, formatCost, formatDuration, localPeriodRange, runTitle, USAGE_PERIODS, usageExportHref, usageRangeQuery, type UsagePeriod } from "@/lib/usage-trace";
import { api } from "@/state/store";
import { sameFields, useStoreSelector } from "@/state/store-select";
import type { LocaleKey } from "@/locales";
import type { TraceList, TraceRootSummary } from "../../shared/usage-trace";
import { BotAvatar } from "./Avatar";
import { WorkspaceLimits } from "./DesktopTokens";
import { PlanUsage } from "./PlanUsage";
import { Select } from "./Select";
import { UsageBudgetCards, type BudgetState } from "./UsageBudget";
import { BotUsageDetails } from "./BotUsageDetails";
import { UsageCapsCard, type UsageCapView } from "./UsageCaps";
import { TraceView } from "./usage/TraceView";
import { LiveBadge, modelName } from "./usage/TraceWaterfall";
import { UsageInsightsPanel, type InsightMetric } from "./usage/UsageInsights";

export type UsageGroupBy = "bot" | "model" | "user" | "day" | "engine" | "routine" | "department";
const OTHER_GROUPINGS: readonly UsageGroupBy[] = ["model", "user", "department", "day", "engine", "routine"];

export interface UsageGroup {
  key: string;
  label: string;
  turns: number;
  unmeasuredTurns?: number;
  hasPartialTokens?: boolean;
  input: number;
  output: number;
  cachedInput: number;
  costUsd: number | null;
  /** The additive tokens the bar shows, summed row by row on the server. */
  barTokens?: number;
  /** The group broken down by the requested split, largest first. */
  segments?: UsageGroup[];
}

interface UsageSummary {
  groupBy: UsageGroupBy;
  groups: UsageGroup[];
  total?: { turns: number; unpriced: number; unmeasuredTurns?: number };
  budget?: BudgetState | null;
  caps?: UsageCapView | null;
  /** Dollars booked on engines signed in with a subscription: an estimate nobody is billed. */
  notBilled?: { usd: number; turns: number };
}

export function CostCaveats({ summary }: { summary: Pick<UsageSummary, "total" | "notBilled"> | null }) {
  const plan = summary?.notBilled?.usd ?? 0;
  const unpriced = summary?.total?.unpriced ?? 0;
  if (!(plan > 0) && !unpriced) return null;
  return (
    <div data-testid="usage-caveats" className="flex flex-col gap-0.5 px-1 text-[12px] leading-5 text-ink-secondary">
      {plan > 0 && <p>{t("usage.page.notBilled", { cost: formatCost(plan) })}</p>}
      {unpriced > 0 && <p>{t("usage.page.unpriced", { count: String(unpriced) })}</p>}
    </div>
  );
}

const GROUP_LABEL_KEYS: Record<UsageGroupBy, LocaleKey> = {
  bot: "usage.history.byBot",
  model: "usage.history.byModel",
  user: "usage.history.byUser",
  day: "usage.history.byDay",
  engine: "usage.history.byEngine",
  routine: "usage.history.byRoutine",
  department: "usage.history.byDepartment",
};

const PERIOD_LABEL_KEYS: Record<UsagePeriod, LocaleKey> = {
  today: "usage.page.today",
  week: "usage.page.week",
  month: "usage.history.thisMonth",
  lastMonth: "usage.history.lastMonth",
  days30: "usage.history.last30Days",
  days90: "usage.history.last90Days",
};

const LIVE_REFRESH_MS = 2_000;

export function usageGroupLabel(groupBy: UsageGroupBy, group: Pick<UsageGroup, "key" | "label">): string {
  if (group.key === "routine:private") return t("usage.history.privateRoutine");
  if (group.key === "bot:private") return t("usage.history.privateBot");
  if (groupBy === "routine") return group.key === "manual" ? t("usage.history.notRoutine") : group.label;
  if (groupBy === "department") return group.label || t("usage.history.noDepartment");
  if (groupBy !== "user") return group.label;
  if (group.key === "owner") return t("usage.history.owner");
  if (group.key === "bot") return t("usage.history.botToBot");
  if (group.key.startsWith("routine:")) return t("usage.history.routine", { name: group.label.replace(/^Routine: /, "") });
  return group.label;
}

/** The tokens a bar shows: the server's additive sum when present, or the older aggregate. */
function barTokens(group: UsageGroup): number {
  return group.barTokens ?? headlineTokens(group);
}

/** Loads the usage summary for a range and grouping, optionally split by model, and refreshes with `version`. */
function useUsageGroups(
  range: { from: string; to: string },
  groupBy: UsageGroupBy,
  version: number,
  splitBy?: "model",
  background = false,
) {
  const [report, setReport] = useState<{ query: string; version: number; summary: UsageSummary | null; caps?: UsageCapView | null }>();
  const query = `/api/usage?${usageRangeQuery(range)}&groupBy=${groupBy}${splitBy ? `&splitBy=${splitBy}` : ""}`;
  useEffect(() => {
    let current = true;
    void api(query, { background })
      .then((summary: UsageSummary) => { if (current) setReport({ query, version, summary, caps: summary.caps }); })
      .catch((error) => {
        if (!current) return;
        // Keep the editor mounted through a transient failure, never through a loss of access.
        const transient = !error?.status || error.status >= 500 || error.status === 408 || error.status === 429;
        setReport((previous) => ({ query, version, summary: null, caps: transient ? previous?.caps : undefined }));
      });
    return () => { current = false; };
  }, [query, version, background]);
  return {
    current: report?.query === query ? report.summary : null,
    failed: report?.query === query && report.version === version && report.summary === null,
    hideCaps: report?.summary === null,
    caps: report?.caps,
    budget: report?.summary?.budget ?? null,
  };
}

/** One bar: a group's models stacked in their own colours, or a single solid bar when it has no split. */
function Bar({ group, width, color }: { group: UsageGroup; width: number; color?: string }) {
  const instances = useStoreSelector((s) => s.instances);
  const segments = group.segments ?? [];
  const stack = segments.reduce((sum, piece) => sum + barTokens(piece), 0);
  if (segments.length && stack > 0) {
    return (
      <span className="flex h-full" style={{ width: `${width}%` }}>
        {segments.map((piece) => {
          const tokens = barTokens(piece);
          const share = Math.round((tokens / stack) * 100);
          return (
            <span
              key={piece.key}
              className="h-full"
              data-model-color={modelColor(piece.key)}
              style={{ width: `${(tokens / stack) * 100}%`, backgroundColor: modelColor(piece.key) }}
              title={`${modelName(piece.label, instances)} · ${formatTokens(tokens)} · ${share}%`}
            />
          );
        })}
      </span>
    );
  }
  return <span data-model-color={color} className={cn("block h-full rounded-full", !color && "bg-accent/70")} style={{ width: `${width}%`, backgroundColor: color }} />;
}

/** The six largest groups as proportional bars, with a model colour dot when the grouping is by model. */
export function GroupBars({ groupBy, groups }: { groupBy: UsageGroupBy; groups: readonly UsageGroup[] }) {
  const { bots, instances } = useStoreSelector((s) => ({ bots: s.bots, instances: s.instances }), sameFields);
  const settings = useContext(SettingsLook);
  const top = [...groups].sort((a, b) => barTokens(b) - barTokens(a)).slice(0, 6);
  const max = Math.max(...top.map(barTokens), 0);
  if (!top.length || max <= 0) return <p className="text-[13px] text-ink-secondary">{t("usage.page.whereEmpty")}</p>;
  return (
    <ul className="flex flex-col gap-2.5">
      {top.map((group) => {
        const bot = groupBy === "bot" && group.key !== "bot:private" ? bots.find((item) => !item.hidden && `bot:${item.id}` === group.key) : undefined;
        const name = bot ? currentBotName(bots, bot.id, group.label) : groupBy === "model" ? modelName(group.label, instances) : usageGroupLabel(groupBy, group);
        const family = !settings && groupBy === "model" ? modelFamily(group.key) : undefined;
        const color = family ? modelColor(group.key) : undefined;
        return (
          <li key={group.key} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-[13px]" title={t("usage.page.turns", { count: String(group.turns) })}>
            <span className="flex min-w-0 items-center gap-2 text-ink">
              {bot && <BotAvatar bot={bot} state="idle" size={18} animated={false} />}
              {family && <span aria-hidden="true" title={family.label} data-model-color={color} className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />}
              <span title={name} className={bot && name !== bot.name ? "min-w-0 [overflow-wrap:anywhere]" : "truncate"}>{name}</span>
            </span>
            <span className={cn("h-2 overflow-hidden rounded-full", settings ? "bg-ink/[0.08]" : "bg-raised")}>
              {settings
                ? <span className="block h-full rounded-full bg-ink" style={{ width: `${Math.max(2, (barTokens(group) / max) * 100)}%` }} />
                : <Bar group={group} width={Math.max(2, (barTokens(group) / max) * 100)} color={color} />}
            </span>
            <span className="min-w-[4.5rem] text-right tabular-nums text-ink-secondary">
              {formatTokens(barTokens(group))}
              {hasFiniteCost(group.costUsd) && group.costUsd > 0 && ` · ${formatCost(group.costUsd)}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The colours a stacked bar is made of, so its slices read without hovering. */
function ModelLegend({ groups }: { groups: readonly UsageGroup[] }) {
  const instances = useStoreSelector((s) => s.instances);
  const totals = new Map<string, { label: string; tokens: number }>();
  for (const group of groups) {
    for (const piece of group.segments ?? []) {
      const seen = totals.get(piece.key);
      totals.set(piece.key, { label: piece.label, tokens: (seen?.tokens ?? 0) + headlineTokens(piece) });
    }
  }
  const items = [...totals.entries()].sort((a, b) => b[1].tokens - a[1].tokens);
  if (items.length < 2) return null;
  return (
    <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1">
      {items.map(([key, item]) => (
        <li key={key} className="flex min-w-0 items-center gap-1.5 text-[11px] text-ink-secondary">
          <span aria-hidden="true" data-model-color={modelColor(key)} className="size-2 shrink-0 rounded-full" style={{ backgroundColor: modelColor(key) }} />
          <span className="max-w-[9rem] truncate">{modelName(item.label, instances)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The "Where it went" panel: bots on one side, the chosen grouping on the other, both split by model. */
function WhereItWent({ range, version, byBot, background }: { background: boolean; range: { from: string; to: string }; version: number; byBot: UsageSummary | null }) {
  const [other, setOther] = useState<UsageGroupBy>("model");
  const settings = useContext(SettingsLook);
  const byOther = useUsageGroups(range, other, version, other === "model" ? undefined : "model", background).current;
  if (settings) return null;
  return (
    <section className="rounded-2xl border border-hairline/50 bg-card p-5" aria-label={t("usage.page.where")}>
      <h3 className="text-[15px] font-medium text-ink">{t("usage.page.where")}</h3>
      <div className="mt-4 grid gap-6 md:grid-cols-2">
        <div>
          <div className="mb-3 text-[11px] font-medium uppercase tracking-[0.08em] text-ink-secondary">{t(GROUP_LABEL_KEYS.bot)}</div>
          {byBot ? (
            <>
              <GroupBars groupBy="bot" groups={byBot.groups} />
              <ModelLegend groups={byBot.groups} />
            </>
          ) : <Loader2 size={14} className="animate-spin text-ink-secondary" />}
        </div>
        <div>
          <div role="tablist" aria-label={t("usage.history.groupBy")} className="-mt-1 mb-2 flex flex-wrap gap-1">
            {OTHER_GROUPINGS.map((option) => (
              <button
                key={option}
                type="button"
                role="tab"
                aria-selected={other === option}
                onClick={() => setOther(option)}
                className={cn("rounded-md px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.06em]",
                  other === option ? "bg-accent/12 text-accent" : "text-ink-secondary hover:bg-raised/60 hover:text-ink")}
              >{t(GROUP_LABEL_KEYS[option])}</button>
            ))}
          </div>
          {byOther?.groupBy === other ? <GroupBars groupBy={other} groups={byOther.groups} /> : <Loader2 size={14} className="animate-spin text-ink-secondary" />}
        </div>
      </div>
    </section>
  );
}

function startedLabel(at: number): string {
  return new Date(at).toLocaleString(documentLanguage(activeLocale()), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function RunRow({ root, onOpen }: { root: TraceRootSummary; onOpen: () => void }) {
  const bots = useStoreSelector((s) => s.bots);
  const title = runTitle(root, bots);
  const names = root.bots.map((entry) => currentBotName(bots, entry.id, entry.name)).join(", ");
  return (
    <li>
      <button type="button" onClick={onOpen} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-raised/50" data-testid="usage-run">
        <span className="flex w-[38px] shrink-0 -space-x-1.5 sm:w-[74px]">
          {root.bots.slice(0, 4).map((entry, index) => {
            const bot = bots.find((item) => item.id === entry.id);
            return bot
              ? <span key={entry.id} className={cn("rounded-full ring-2 ring-card", index > 1 && "hidden sm:block")}><BotAvatar bot={bot} state="idle" size={22} animated={false} /></span>
              : <span key={entry.id} className={cn("flex size-[22px] items-center justify-center rounded-full bg-raised text-[10px] font-semibold text-ink-secondary ring-2 ring-card", index > 1 && "hidden sm:flex")}>{entry.name.slice(0, 1).toUpperCase()}</span>;
          })}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[14px] text-ink">{title}</span>
          <span className="block truncate text-[12px] text-ink-tertiary">{startedLabel(root.startedAt)} · {names}</span>
        </span>
        <span className="flex items-center gap-3 text-[13px] tabular-nums text-ink-secondary">
          {root.running && <LiveBadge />}
          {root.errors > 0 && <span className="rounded-md bg-danger/12 px-1.5 py-0.5 text-[12px] font-medium text-danger">{t("trace.groupErrors", { count: String(root.errors) })}</span>}
          {root.timed ? <span className="hidden min-w-[3.5rem] text-right sm:inline">{formatDuration(root.durationMs)}</span>
            : <span className="hidden rounded bg-raised px-1.5 text-[11px] sm:inline">{t("trace.notTimed")}</span>}
          <span className="min-w-[3.5rem] text-right text-ink">{formatCost(root.costUsd)}</span>
          <ChevronRight size={14} className="text-ink-tertiary" />
        </span>
      </button>
    </li>
  );
}

/** The Usage page: the period's analytics, every run as a trace, and the limits that apply. */
export function UsageSection() {
  const settings = useContext(SettingsLook);
  const [period, setPeriod] = useState<UsagePeriod>("days30");
  const [metric, setMetric] = useState<InsightMetric>("cost");
  const localDay = new Date().toDateString();
  const range = useMemo(() => localPeriodRange(period), [period, localDay]);
  const [list, setList] = useState<TraceList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [{ version, background }, setRead] = useState({ version: 0, background: false });
  const { current: summary, caps, budget, failed, hideCaps } = useUsageGroups(range, "bot", version, "model", background);
  const retry = () => setRead(previous => ({ version: previous.version + 1, background: false }));
  // History follows the local calendar. Caps reset on the workspace clock (UTC).
  const reset = Math.min(...(caps?.caps ?? []).map(cap => cap.resetsAt).filter(at => at > Date.now()));
  useEffect(() => {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
    const nextUtcDay = (+now - +now % 86_400_000) + 86_400_000;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      if (localDay !== new Date().toDateString()) { setList(null); setError(null); }
      setRead(previous => ({ version: previous.version + 1, background: true }));
    };
    const timer = setTimeout(refresh, Math.max(0, Math.min(reset, midnight, nextUtcDay) - Date.now()));
    document.addEventListener("visibilitychange", refresh);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [localDay, reset, version]);
  const workspaceLimits = <WorkspaceLimits view={summary?.caps} />;
  const capEditor = (
    <div hidden={hideCaps} className={hideCaps ? "hidden" : "contents"}>
      <UsageCapsCard view={caps && { ...caps, caps: caps.caps.filter(cap => cap.resetsAt > Date.now()) }} onSaved={retry} />
    </div>
  );
  const details = failed ? (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      <span>{t("usage.title")} · {t("limits.unavailable")}</span>
      <button type="button" className="ui-button ui-button-sm" onClick={retry}>{t("common.tryAgain")}</button>
    </div>
  ) : summary?.groupBy === "bot" && summary.total?.unmeasuredTurns != null
    ? <BotUsageDetails key={period} groups={summary.groups} /> : null;
  const [open, setOpen] = useState<{ id: string; at: number } | null>(null);
  const openTrace = (root: TraceRootSummary) => setOpen({ id: root.id, at: root.bookedAt ?? root.startedAt });
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const traceRequest = useRef(0);
  const [traceBusy, setTraceBusy] = useState(false);

  const loadRuns = useCallback((previous?: TraceList) => {
    const ticket = ++traceRequest.current;
    setTraceBusy(true);
    setError(null);
    void fetchTraces(range, previous?.next ?? 0, !previous && background).then(page => {
      if (ticket !== traceRequest.current) return;
      setList(previous ? { ...page, roots: [...previous.roots, ...page.roots] } : page);
    }).catch(cause => {
      if (ticket !== traceRequest.current) return;
      const denied = cause?.status === 401 || cause?.status === 403;
      if (denied || !previous) setList(null);
      if (denied) setOpen(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (ticket === traceRequest.current) setTraceBusy(false); });
  }, [range, background]);
  useEffect(() => {
    loadRuns();
    return () => { traceRequest.current++; };
  }, [loadRuns, version]);

  useEffect(() => listenLiveFrames({
    onFrame: (frame) => {
      if (frame.kind !== "runtime" || pending.current) return;
      const type = (frame.event as { type?: string } | undefined)?.type;
      if (type !== "turn.started" && type !== "turn.completed") return;
      pending.current = setTimeout(() => { pending.current = null; setRead(previous => ({ version: previous.version + 1, background: true })); }, LIVE_REFRESH_MS);
    },
    onMissedFrames: () => setRead(previous => ({ version: previous.version + 1, background: true })),
  }), []);
  useEffect(() => () => { if (pending.current) clearTimeout(pending.current); }, []);

  const more = () => {
    if (list?.next && !traceBusy) loadRuns(list);
  };
  const traceError = error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
    {error}
    {!list && <button type="button" className="ui-button ui-button-sm" onClick={retry}>{t("common.tryAgain")}</button>}
  </div>;
  const untimed = list?.roots.some((root) => !root.timed);
  const choosePeriod = (next: UsagePeriod) => {
    if (period !== next) { setList(null); setError(null); retry(); }
    setPeriod(next);
    setOpen(null);
  };
  const controls = (
    <div className="flex flex-wrap items-center gap-2" data-testid="usage-controls">
      <Select size={settings ? undefined : "sm"} value={period} onChange={(event) => choosePeriod(event.target.value as UsagePeriod)} aria-label={t("usage.history.period")}>
        {USAGE_PERIODS.map((option) => <option key={option} value={option}>{t(PERIOD_LABEL_KEYS[option])}</option>)}
      </Select>
      <Segmented<InsightMetric> value={metric} onChange={setMetric} label={t("insights.measure")}
        options={[{ value: "cost", label: t("insights.spend") }, { value: "tokens", label: t("insights.tokens") }]} />
    </div>
  );
  const insights = <UsageInsightsPanel background={background} range={range} version={version} metric={metric} groupLabel={usageGroupLabel}
    card={settings ? SIMPLE_CARD : "rounded-2xl border border-hairline/50 bg-card"} />;

  if (settings) {
    return (
      <div className="flex flex-col gap-6" data-testid="usage-page">
        {open ? (
          <TraceView id={open.id} at={open.at} actions={(
            <button type="button" onClick={() => setOpen(null)} className="settings-quiet flex shrink-0 cursor-pointer items-center gap-1">
              <ArrowLeft size={13} />{t("trace.back")}
            </button>
          )} />
        ) : <>
          {workspaceLimits}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {controls}
            <a href={usageExportHref(range)} download className="ui-button ui-button-md rounded-full">{t("usage.history.export")}</a>
          </div>
          {traceError}
          {insights}
          <CostCaveats summary={summary} />
          {details}
          <SettingsGroup label={t("usage.page.runs")} block="runs" footnote={untimed ? t("usage.page.untimedNote") : undefined}>
            <SettingsRows>
              {list && !list.roots.length && <SettingsEmptyRow>{t("usage.page.runsEmpty")}</SettingsEmptyRow>}
              {list?.roots.length ? <ul className="flex flex-col p-1">{list.roots.map((root) => <RunRow key={root.id} root={root} onOpen={() => openTrace(root)} />)}</ul> : null}
              {list?.next !== undefined && <div className="px-4 py-2"><button type="button" disabled={traceBusy} onClick={more} className="settings-quiet cursor-pointer">{t("usage.page.more")}</button></div>}
            </SettingsRows>
          </SettingsGroup>
        </>}
        <PlanUsage />
        {capEditor}
        <UsageBudgetCards budget={budget} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="usage-page">
      {!open && workspaceLimits}
      <p className="text-[13px] leading-relaxed text-ink-secondary">{t("usage.page.subtitle")}</p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {controls}
        <a href={usageExportHref(range)} download className="flex items-center gap-1.5 rounded-lg border border-hairline/40 px-2.5 py-1 text-[12px] text-ink-secondary hover:bg-raised/50 hover:text-ink">
          <Download size={13} />{t("usage.history.export")}
        </a>
      </div>
      {traceError}
      {open ? (
        <TraceView id={open.id} at={open.at} actions={(
          <button type="button" onClick={() => setOpen(null)} className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[13px] text-ink-secondary hover:bg-raised hover:text-ink">
            <ArrowLeft size={13} />{t("trace.back")}
          </button>
        )} />
      ) : (
        <>
          {insights}
          <CostCaveats summary={summary} />
          <WhereItWent background={background} range={range} version={version} byBot={summary} />
          {details}
          <section className="rounded-2xl border border-hairline/50 bg-card p-2" aria-label={t("usage.page.runs")}>
            <div className="px-3 pb-1 pt-3">
              <h3 className="text-[15px] font-medium text-ink">{t("usage.page.runs")}</h3>
              <p className="mt-0.5 text-[13px] text-ink-secondary">{t("usage.page.runsHint")}</p>
            </div>
            {list && !list.roots.length && <p className="px-3 py-3 text-[13px] text-ink-secondary">{t("usage.page.runsEmpty")}</p>}
            <ul className="mt-1 flex flex-col">
              {list?.roots.map((root) => <RunRow key={root.id} root={root} onOpen={() => openTrace(root)} />)}
            </ul>
            {list?.next !== undefined && (
              <button type="button" disabled={traceBusy} onClick={more} className="m-2 rounded-lg px-3 py-1.5 text-[13px] text-accent hover:bg-raised/50">{t("usage.page.more")}</button>
            )}
            {untimed && <p className="px-3 pb-3 pt-1 text-[12px] text-ink-tertiary">{t("usage.page.untimedNote")}</p>}
          </section>
        </>
      )}
      <PlanUsage />
      {capEditor}
      <UsageBudgetCards budget={budget} />
    </div>
  );
}
