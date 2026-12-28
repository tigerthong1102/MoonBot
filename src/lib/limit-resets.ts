// Modified for StartupBot.
// The engines' usage limits as the app shows them: "Claude: 92% used · resets 3:40 PM", the calendar's reset markers,
// and the automations due before a reset. One shared poll of /api/limit-resets feeds every place that shows them.
import { useEffect, useState } from "react";

import { AFTER_RESET_MS, NEAR_LIMIT_PERCENT, nearLimit, type EngineLimit, type EngineLimitsReport, type LimitResetSchedule, type LimitWindowName } from "../../shared/limit-reset";
import { planCoversModel } from "../../shared/plan-model";
import { intlLocale, t } from "@/lib/i18n";
import { quotaExpiry, quotaUsedText } from "@/lib/quota-display";
import { useStoreSelector } from "@/state/store-select";
import type { Routine } from "@/lib/routines";
import { unlessRefused } from "@/lib/admin-scope";
import { api, type ModelSelection } from "@/state/store";

export { AFTER_RESET_MS, nearLimit, NEAR_LIMIT_PERCENT, isLimitResetSchedule, type EngineLimit, type LimitResetSchedule } from "../../shared/limit-reset";

const POLL_MS = 60_000;
const names = new Map<string, string>();
let report: EngineLimitsReport | null = null;
let accountScope: string | undefined;
let loading: Promise<void> | null = null;
let generation = 0;
let readFailed = false;
let timer: ReturnType<typeof setInterval> | null = null;
let onVisibilityChange: (() => void) | null = null;
const listeners = new Set<(next: EngineLimitsReport) => void>();

/** "Claude", "Codex", or the engine's own name; an engine the server has not named yet reads as its id, capitalised. */
export function engineName(engine: string): string {
  return names.get(engine) ?? (engine.charAt(0).toUpperCase() + engine.slice(1));
}

/** A server that predates limit resets answers without engines: that reads as none. */
export function rememberLimits(next: Partial<EngineLimitsReport> | null | undefined): void {
  generation++;
  readFailed = false;
  report = { checkedAt: next?.checkedAt ?? 0, engines: Array.isArray(next?.engines) ? next.engines.filter(limit => limit.driver !== "claude") : [] };
  for (const limit of report.engines) names.set(limit.engine, limit.name);
  for (const listener of listeners) listener(report);
}

/** A manual refresh supersedes older reads. Background readers share the newest request. */
export function loadLimits(refresh = false): Promise<void> {
  if (loading && !refresh) return loading;
  const ticket = ++generation;
  const request = refresh
    ? () => api<EngineLimitsReport>("/api/limit-resets?refresh=1")
    : () => api<EngineLimitsReport>("/api/limit-resets", { background: true });
  const pending = unlessRefused("/api/limit-resets", request, null)
    .then(next => {
      if (ticket === generation) rememberLimits(next);
    }, (error: { status?: number } | null) => {
      if (ticket !== generation) return;
      if (error?.status === 401 || error?.status === 403) rememberLimits(null);
      else {
        // Keep the last report available to history views, but never present it as a live balance.
        readFailed = true;
        if (report) for (const listener of listeners) listener(report);
      }
    }).finally(() => {
      if (loading === pending) loading = null;
    });
  loading = pending;
  return pending;
}

/** "Try again now": the server ends the engine's limit hold, so the next turn goes to it; a refusal holds it again. */
export async function releaseLimit(engine: string): Promise<void> {
  const ticket = ++generation;
  loading = null;
  const next = await api<EngineLimitsReport>("/api/limit-resets/release", { method: "POST", body: JSON.stringify({ engine }) });
  if (ticket === generation) rememberLimits(next);
}

/** When the server last read the engines' usage; 0 before any read. */
export const limitsCheckedAt = () => report?.checkedAt ?? 0;

/** History may retain a failed poll. Current indicators require a valid reading,
 * and the sidebar waits for a fresh response on every mount. */
export function useEngineLimits(mode: "history" | "current" | "fresh" = "history"): EngineLimit[] {
  const instances = useStoreSelector(state => state.instances);
  const connected = useStoreSelector(state => state.connected);
  const scope = JSON.stringify([connected, instances?.map(({ instanceId, snapshot }) => {
    const account = snapshot?.account;
    return [instanceId, snapshot?.authenticated, snapshot?.chatgptPlan, account?.email,
      account?.organization, account?.method, account?.plan];
  })]);
  const [snapshot, setSnapshot] = useState(() => ({
    scope, reading: mode === "fresh" || (accountScope !== undefined && accountScope !== scope) ||
      (mode === "current" && readFailed) ? null : report,
  }));
  useEffect(() => {
    // Instance IDs can be reused after sign-in. Invalidate the whole report
    // because the picker also shows accounts other than the selected one.
    if (accountScope !== undefined && accountScope !== scope) {
      loading = null;
      names.clear();
      rememberLimits(null);
    }
    accountScope = scope;
    const listener = (next: EngineLimitsReport) => setSnapshot({
      scope, reading: mode !== "history" && readFailed ? null : next,
    });
    listeners.add(listener);
    if (report && mode !== "fresh") listener(report);
    void loadLimits();
    if (!timer) {
      timer = setInterval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        void loadLimits();
      }, POLL_MS);
    }
    if (!onVisibilityChange && typeof document !== "undefined") {
      onVisibilityChange = () => {
        if (document.visibilityState === "visible" && (!report || Date.now() - limitsCheckedAt() >= POLL_MS)) {
          void loadLimits();
        }
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        // A request started for a closed renderer session must not populate a reconnect.
        generation++;
        loading = null;
        accountScope = undefined;
        report = null;
        names.clear();
        if (timer) { clearInterval(timer); timer = null; }
        if (onVisibilityChange && typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibilityChange);
          onVisibilityChange = null;
        }
      }
    };
  }, [mode, scope]);
  const current = snapshot.scope === scope ? snapshot.reading : null;
  const engines = current?.engines ?? [];
  const now = Date.now();
  let deadline = Infinity;
  const visible = mode !== "current" || !current ? engines : engines.flatMap(limit => {
    const expires = quotaExpiry(limit, current.checkedAt, now);
    if (expires === null) return [];
    deadline = Math.min(deadline, expires);
    const windows = limit.windows?.filter(row => {
      const end = quotaExpiry({ ...limit, ...row, blocked: false }, current.checkedAt, now);
      if (end === null) return false;
      deadline = Math.min(deadline, end);
      return true;
    });
    return [windows ? { ...limit, windows } : limit];
  });
  const [, tick] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timeout = setTimeout(() => tick(n => n + 1), Math.max(0, deadline - Date.now()));
    return () => clearTimeout(timeout);
  }, [deadline]);
  return visible;
}

/** A clock time today, or a weekday and time further out. */
export function resetTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  return date.toLocaleString(intlLocale(), sameDay ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** "Claude: 92% used · resets 3:40 PM", or "Claude: at its limit · resets 3:40 PM"; a screen reader's copy joins with a comma. */
export function limitLine(limit: EngineLimit, now = Date.now(), separator = " · "): string {
  const engine = limit.meter ? t("limits.meterName", { engine: limit.name, meter: limit.meter }) : limit.name;
  const used = limit.held ? [engine, t("pause.badge")].join(separator)
    : limit.blocked ? t("limits.atLimit", { engine }) : t("limits.used", { engine, percent: quotaUsedText(100 - (limit.usedPercent ?? 0)) });
  return limit.resetsAt !== null && limit.resetsAt > now ? `${used}${separator}${t("limits.resets", { time: resetTime(limit.resetsAt, now) })}` : used;
}

/** An engine whose windows are its own, so its reset is the engine's; Antigravity's are Gemini's alone, shown only. */
export const timesEngineReset = (limit: EngineLimit) => !limit.meter;

export const nearLimitEngines = (engines: readonly EngineLimit[]) => engines.filter((limit) => timesEngineReset(limit) && nearLimit(limit));

export type UsageTone = "fine" | "near" | "out";

export const USAGE_BARS = 4;

/** An engine that reports usage; API keys and local models report none, and show nothing. */
export const reportsUsage = (limit: EngineLimit | undefined): limit is EngineLimit => Boolean(limit && (limit.blocked || limit.usedPercent !== null));

export function usageTone(limit: Pick<EngineLimit, "usedPercent" | "blocked">): UsageTone {
  if (limit.blocked || (limit.usedPercent ?? 0) >= 100) return "out";
  return nearLimit(limit) ? "near" : "fine";
}

/** Filled bars for the share of the deciding window left: none at the limit, one through the near-limit band, so a
 * single bar is always the warning one, and the room above that band in equal thirds: 2, 3, then 4 above 70% left. */
export function usageBars(limit: Pick<EngineLimit, "usedPercent" | "blocked">): number {
  const tone = usageTone(limit);
  if (tone !== "fine") return tone === "near" ? 1 : 0;
  const band = 100 - NEAR_LIMIT_PERCENT;
  const third = (100 - band) / 3;
  const left = 100 - (limit.usedPercent ?? 0);
  return left > band + 2 * third ? 4 : left > band + third ? 3 : 2;
}

export interface UsageRow {
  window: LimitWindowName;
  /** Percent left, 0–100. */
  left: number;
  resetsAt: number | null;
  tone: UsageTone;
}

/** One row per window the engine reported, or the deciding window alone from a server that sends no list. A blocked
 * engine's deciding window is at its limit until the engine's own reset, which a refusal can name apart from usage. */
export function usageRows(limit: EngineLimit): UsageRow[] {
  const windows = limit.windows?.length ? limit.windows : reportsUsage(limit)
    ? [{ window: limit.window ?? "other", usedPercent: limit.usedPercent ?? 100, resetsAt: limit.resetsAt }] : [];
  const deciding = windows.some((entry) => entry.window === limit.window) ? limit.window : windows[0]?.window;
  return windows.map((entry) => {
    // An account pause does not change any measured provider window.
    const refused = limit.blocked && !(limit.held && limit.windows?.length) && entry.window === deciding;
    const tone = refused ? "out" : usageTone({ usedPercent: entry.usedPercent, blocked: false });
    return { window: entry.window, left: tone === "out" ? 0 : Math.max(0, 100 - entry.usedPercent), resetsAt: refused ? limit.resetsAt : entry.resetsAt, tone };
  });
}

/** "5-hour", or "Gemini 5-hour" when the windows measure one allowance of the engine's (EngineLimit.meter). */
export function windowLabel(window: LimitWindowName, meter?: string): string {
  if (window === "monthly") return [meter, t("routines.repeat.monthly")].filter(Boolean).join(" · ");
  if (meter && window !== "other") return t(window === "5-hour" ? "limits.meterFiveHour" : "limits.meterWeekly", { meter });
  return window === "5-hour" ? t("planUsage.fiveHour") : window === "weekly" ? t("planUsage.weekly") : t("usage.title");
}

export interface ResetMarker { engine: string; name: string; at: number }

/** An account pause can end before the subscription recovers. Older hosts send just one time. */
export function automationResetAt(limit?: EngineLimit): number | null {
  if (!limit || (limit.checkedAt !== undefined && !limit.held)) return null;
  return limit.automationResetsAt === undefined ? limit.resetsAt : limit.automationResetsAt;
}

/** The calendar's markers: each engine's next known reset inside the range. */
export function resetMarkers(engines: readonly EngineLimit[], from: number, to: number, now = Date.now()): ResetMarker[] {
  return engines.flatMap((limit) => {
    const at = automationResetAt(limit);
    return timesEngineReset(limit) && at !== null && at >= Math.max(from, now) && at < to
      ? [{ engine: limit.engine, name: limit.name, at }] : [];
  });
}

type RoutineSelection = (botId: string, routine: Routine) => ModelSelection | undefined;

/** A shared run can only move through a pause common to every bot. Zen never waits for the Go meter. */
export function routineResetAt(limit: EngineLimit, routine: Routine, select: RoutineSelection): number | null {
  let reset = Infinity;
  for (const botId of new Set([routine.botId, ...(routine.botIds ?? [])])) {
    const selection = select(botId, routine);
    if (!selection?.model || selection.instanceId !== limit.engine) return null;
    const at = planCoversModel(limit.driver, selection.model) ? automationResetAt(limit) : limit.held ? limit.resetsAt : null;
    if (at === null) return null;
    reset = Math.min(reset, at);
  }
  return reset;
}

export function dueBeforeReset(routines: readonly Routine[], select: RoutineSelection, limit: EngineLimit, now = Date.now()): Routine[] {
  return routines.filter((routine) => {
    if (!routine.enabled || routine.schedule.type === "limit_reset" || routine.nextRunAt === null) return false;
    const at = routineResetAt(limit, routine, select);
    return at !== null && at > now && routine.nextRunAt < at + AFTER_RESET_MS;
  });
}

/** "When your Claude limit resets", or "Each time your Claude limit resets". */
export function limitResetWhen(schedule: Pick<LimitResetSchedule, "engine" | "repeat">): string {
  return t(schedule.repeat === "every_reset" ? "automations.when.everyLimitReset" : "automations.when.limitReset", { engine: engineName(schedule.engine) });
}
