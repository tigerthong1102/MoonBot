// When each engine's usage limit resets, from its plan usage and from the refusals its turns meet, so a limit-reset
// automation knows when to run, the app can warn before a limit is reached, and every new turn of every bot goes
// straight to another AI while one is held. The holds are saved: a restart or a sleep the Cloud was stopped for keeps them.
import { readFileSync } from "node:fs";
import type { SavedContinuation } from "./routine-schedules.ts";

import { NEAR_LIMIT_PERCENT, type EngineLimit, type EngineLimitsReport, type LimitWindowName, type ResetWindowDeadline } from "../shared/limit-reset.ts";
import { writeFileAtomic } from "./atomic.ts";
import { LIMIT_IDLE_POLL_MS, LIMIT_POLL_MS, limitReadDue } from "./limit-poll.ts";
import { codexHasCreditRoom } from "./codex-credits.ts";
import { claudeHasExtraUsageRoom, loadPlanUsage, type PlanAccount, type PlanProviderRow, type PlanUsageReport, type PlanWindow } from "./plan-usage.ts";
import type { RuntimeEvent } from "../shared/runtime-events.ts";
import { planCoversModel } from "../shared/plan-model.ts";

export { LIMIT_POLL_MS };
/** A refusal's reset is kept a little past its time, so a run due right then still finds it. */
const REFUSAL_GRACE_MS = 10 * 60_000;
const SOON_AFTER_REFUSAL_MS = 5_000;

type Driver = EngineLimit["driver"];

/** The drivers whose plan usage gives a limit to show. */
const REPORTED_DRIVERS: ReadonlySet<string> = new Set(["claude", "codex", "opencode"]);

function windowLine(name: LimitWindowName, window: PlanWindow): { window: LimitWindowName; used: number; resetsAt: number | null } | null {
  if (!window.available || window.usedPercent === null) return null;
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
  return { window: name, used: window.usedPercent, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null };
}

/** An engine's limit from its plan-usage row. The windows at their limit decide, and all must reset, so the latest of
 * their resets counts; with none at the limit, the fullest window counts. Null when the row has no usage. */
export function engineLimitFromUsage(row: PlanProviderRow): EngineLimit | null {
  if (!row.ok || !REPORTED_DRIVERS.has(row.driver)) return null;
  const month = row.driver === "opencode" ? row.extra.find((line) => line.label === "Monthly") : undefined;
  const windows = [
    windowLine("5-hour", row.fiveHour),
    windowLine("weekly", row.weekly),
    month ? windowLine("monthly", { ...month, available: true }) : null,
  ].filter((line) => line !== null);
  const base = { engine: row.id, name: row.name, driver: row.driver as Driver,
    windows: windows.map(({ window, used, resetsAt }) => ({ window, usedPercent: used, resetsAt })) };
  if (!windows.length) return { ...base, window: null, usedPercent: null, resetsAt: null, blocked: false };
  const full = windows.filter((line) => line.used >= 100);
  if (full.length) {
    const latest = full.reduce((left, right) => (right.resetsAt ?? 0) > (left.resetsAt ?? 0) ? right : left);
    // A full window is the meter only: the engine's own refusal still holds it.
    return { ...base, window: latest.window, usedPercent: 100, resetsAt: full.some((line) => line.resetsAt === null) ? null : latest.resetsAt, blocked: !claudeHasExtraUsageRoom(row) && !codexHasCreditRoom(row) };
  }
  const fullest = [...windows].sort((left, right) => right.used - left.used || (left.resetsAt ?? Infinity) - (right.resetsAt ?? Infinity))[0]!;
  return { ...base, window: fullest.window, usedPercent: fullest.used, resetsAt: fullest.resetsAt, blocked: false };
}

// Only an observed recovery or a usable replacement time supersedes a saved window.
// A full window with a missing, malformed or already elapsed reset is not a recovery.
function continuationHolds(previous: SavedContinuation | undefined, usage: EngineLimit | undefined, now: number) {
  const holds = new Map<LimitWindowName, number | null>();
  for (const { window, resetsAt } of previous?.windows ?? []) {
    if (resetsAt === null || resetsAt > now) holds.set(window, resetsAt);
  }
  // A one-off Continue may have no scheduled time during an unnamed account pause.
  // Elapsed windows still belong to the interrupted cycle, even after a restart.
  let recovered = !!previous?.windows?.length && !holds.size && (previous.at === null || previous.at > now);
  for (const { window, usedPercent, resetsAt } of usage?.driver === "opencode" ? usage.windows ?? [] : []) {
    if (usedPercent < 100) {
      if (holds.delete(window)) recovered = true;
    } else if (resetsAt !== null && resetsAt > now) holds.set(window, resetsAt);
    else if (resetsAt === null && !holds.has(window)) holds.set(window, null);
  }
  const windows = Array.from(holds, ([window, resetsAt]) => ({ window, resetsAt })).sort((a, b) => a.window.localeCompare(b.window));
  return { windows, recovered: recovered && !windows.length && !usage?.blocked };
}

// A missing reset makes the final recovery time unknown. Other full windows
// still prevent work through their own deadlines.
function knownMeterHold(usage: EngineLimit | undefined): number {
  if (!usage?.blocked) return 0;
  return usage.resetsAt ?? usage.windows?.reduce((until, line) =>
    line.usedPercent >= 100 ? Math.max(until, line.resetsAt ?? 0) : until, 0) ?? 0;
}

/** How far apart a refusal's reset and its window's own reset can be: a refusal names its minute, usage the second. */
const SAME_RESET_MS = 5 * 60_000;

/** A refusal's hold that fresh usage shows is over: no window at its limit and none resetting at the hold's time, so the
 * window that refused is gone (a plan upgrade, a reset moved early or done outside the app). Every new turn goes to another
 * AI while the engine is held, so no turn could end the hold. Claude too: if it still refuses on a limit these windows do
 * not show, that refusal holds it again. A guessed hold (no reset named) has no time to compare and runs out in an hour. */
function holdGone(limit: EngineLimit, held: number | undefined, guessed: boolean): boolean {
  if (held === undefined || guessed || limit.blocked || limit.usedPercent === null || limit.usedPercent >= 100) return false;
  return (limit.windows ?? []).every((line) => line.resetsAt !== null && Math.abs(line.resetsAt - held) > SAME_RESET_MS);
}

const PRODUCT_NAMES: Record<string, string> = { claudeAgent: "Claude", codex: "Codex", grokBuild: "Grok Build", opencodeGo: "OpenCode", antigravityAgent: "Antigravity" };

/** "Claude", "Codex", or the name the person gave that engine. */
export function engineLabel(engine: string, instance?: { displayName?: string; driverKind: string }): string {
  return instance?.displayName?.trim() || (instance ? PRODUCT_NAMES[instance.driverKind] ?? instance.driverKind : engine);
}

/** A line for the turn's text when its engine is nearly out of usage, so the bot can set up its own continuation. */
export function nearLimitNote(limit: EngineLimit | undefined, name: string, timeZone: string, model?: string, now = Date.now()): string {
  if (!limit || limit.usedPercent === null || limit.usedPercent < NEAR_LIMIT_PERCENT) return "";
  if (limit.checkedAt !== undefined || (limit.resetsAt !== null && (!Number.isFinite(limit.resetsAt) || limit.resetsAt <= now))) return "";
  if (model && !planCoversModel(limit.driver, model)) return "";
  let resets = "";
  if (limit.resetsAt !== null) {
    try { resets = `; it resets ${new Date(limit.resetsAt).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone })} (${timeZone})`; }
    catch { resets = `; it resets ${new Date(limit.resetsAt).toISOString()}`; }
  }
  return ` ${name}'s ${limit.window === "weekly" ? "weekly" : "usage"} limit is ${Math.round(limit.usedPercent)}% used${resets}.`;
}

export interface LimitClockOptions {
  /** The signed-in subscription engines whose usage can be read. */
  accounts: () => PlanAccount[];
  /** Observations must postdate the last account or configuration change. */
  usageSince?: (engine: string) => number | undefined;
  /** Plan usage for those engines; the default reads each engine's own sign-in, or OMB_TEST_PLAN_USAGE_FILE. */
  loadUsage?: (accounts: PlanAccount[], refresh: boolean) => Promise<PlanUsageReport>;
  /** Something is waiting on a reset time, so usage is checked again on its own. */
  waiting?: () => boolean;
  /** The known reset times changed. */
  onChange?: () => void;
  /** Fresh usage showed this engine's refusal is over before the reset it named. */
  onHoldReleased?: (engine: string, heldUntil: number) => void;
  now?: () => number;
  /** Where the refusals' holds are kept across restarts; none in tests that need no file. */
  file?: string;
}

/** A test fixture's plan usage, read fresh each time so a test can move a reset. Never set outside tests. */
function fixtureUsage(path: string, now: number): PlanUsageReport {
  try {
    const report = JSON.parse(readFileSync(path, "utf8")) as PlanUsageReport;
    return { fetchedAt: new Date(now).toISOString(), providers: Array.isArray(report.providers) ? report.providers : [] };
  } catch {
    return { fetchedAt: new Date(now).toISOString(), providers: [] };
  }
}

/** With no reset time named, a usage limit holds its engine this long after its last refusal. */
export const UNNAMED_LIMIT_MS = 60 * 60_000;

export class LimitResetClock {
  private readonly options: LimitClockOptions;
  private readonly now: () => number;
  private usage = new Map<string, EngineLimit>();
  /** When each engine's usage was last read successfully. */
  private readonly readAt = new Map<string, number>();
  private readonly diagnosticFetchedAt = new Map<string, number>();
  private readonly refusals = new Map<string, number>();
  /** Engines held by a refusal that named no reset time: the hold is a guess, never shown as a reset. */
  private readonly guessed = new Set<string>();
  /** When each hold began: a usage read from before it (a cached one) says nothing about whether it is over. */
  private readonly heldAt = new Map<string, number>();
  private readonly turnEngines = new Map<string, string>();
  private checkedAt = 0;
  private startedAt: number | undefined;
  /** The last runtime event of any turn: while turns run, usage is kept five minutes fresh (limit-poll.ts). */
  private lastTurnAt = -Infinity;
  /** Reads in a row that failed: a quiet home retries them sooner than its hourly read (limit-poll.ts). */
  private failures = 0;
  private loading: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private soon: ReturnType<typeof setTimeout> | null = null;

  constructor(options: LimitClockOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.loadHolds();
  }

  /** Preserve missing windows through partial Go reports. A healthy rolling window says nothing about a full month. */
  continuationWindows(engine: string, model: string, previous?: SavedContinuation): ResetWindowDeadline[] {
    if (!planCoversModel("opencode", model)) return [];
    const now = this.now();
    const { windows, recovered } = continuationHolds(previous, this.meterFor(engine, model), now);
    if (recovered && previous?.windows && (this.refusal(engine) ?? 0) > now) {
      // Persist the observed end of this cycle independently of either kind of
      // account pause. Keep it stable through a failed poll or a cold start.
      const at = this.readAt.get(engine) ?? now;
      return previous.windows.map(({ window, resetsAt }) => ({ window, resetsAt: Math.min(resetsAt ?? at, at) }));
    }
    return windows;
  }

  /** The reset a limit-reset automation for this engine waits for: a refusal's own time unless usage shows a later
   * window still at its limit; otherwise the usage's. It may have passed, which means the limit has reset. */
  resetAt(engine: string, model?: string, previous?: SavedContinuation): number | null {
    const refusal = this.refusal(engine);
    const usage = this.meterFor(engine, model);
    // A cold start or failed Go poll cannot replace a saved Continue time with a shorter account pause.
    if (previous && planCoversModel("opencode", model)) {
      // The last scheduled time can include a longer rolling hold or account pause that has since ended.
      const now = this.now();
      const { windows: holds, recovered } = continuationHolds(previous, usage, now);
      if (holds.some(w => w.resetsAt === null)) return null;
      const fallback = !previous.windows?.length && !usage?.windows?.length ? previous.at ?? 0 : 0;
      const floor = Math.max(fallback, ...holds.map(w => w.resetsAt ?? 0));
      if (floor > now) return Math.max(floor, knownMeterHold(usage), refusal ?? 0);
      // This Continue was waiting for the window that just recovered. Its new date belongs to the next cycle.
      if (recovered && (refusal ?? 0) <= now) return Math.max(this.readAt.get(engine) ?? now, refusal ?? 0);
    }
    if (usage?.blocked && usage.resetsAt === null) return null;
    // An undated account pause does not exhaust a healthy subscription window.
    if (this.guessed.has(engine) && (refusal ?? 0) > this.now() && !usage?.blocked) return null;
    const refused = this.guessed.has(engine) ? null : refusal;
    if (refused === null) return usage?.resetsAt ?? null;
    return usage && knownMeterHold(usage) > refused ? usage.resetsAt : refused;
  }

  /** Until when this engine refuses work, as far as is known; null when it should be working. With `model`, for that
   * model: OpenCode's usage meter is the Go subscription's, so at its limit Zen's free models still run. */
  blockedUntil(engine: string, model?: string): number | null {
    const now = this.now();
    const refused = this.refusal(engine);
    const usage = this.meterFor(engine, model);
    const until = Math.max(refused ?? 0, knownMeterHold(usage));
    return until > now ? until : null;
  }

  /** Whether only the usage meter holds this engine now, with no refusal of its own. */
  meterOnly(engine: string, model?: string): boolean {
    return (this.refusal(engine) ?? 0) <= this.now() && this.blockedUntil(engine, model) !== null;
  }

  /** A meter-only failover may end early on a new reading of the windows that held it.
   * A failed poll, an empty response or a different model's allowance proves nothing. */
  failoverMeter(engine: string, model: string) {
    const usage = this.meterFor(engine, model);
    const fetchedAt = this.diagnosticFetchedAt.get(engine);
    const now = this.now();
    if (!usage || fetchedAt === undefined || fetchedAt > now || (!usage.blocked && now - fetchedAt > LIMIT_POLL_MS)) return;
    const windows = (usage.windows ?? []).filter(window =>
      Number.isFinite(window.usedPercent) && window.usedPercent >= 0 && (window.resetsAt === null || window.resetsAt > now) &&
      (!usage.blocked || window.usedPercent >= 100));
    if (windows.length) return { fetchedAt, blocked: usage.blocked, heldUntil: knownMeterHold(usage), windows: windows.map(window => `${usage.driver}/${window.window}`) };
  }

  /** What holds this engine for `model` now, as far as is known: `"engine"` when a refusal holds it or its usage meter
   * covers every model of the account, `"model"` when only a meter that covers some models does (OpenCode's meter is the
   * Go subscription's, so at its limit the account's other providers still run), null when nothing does. */
  holdScope(engine: string, model?: string): "engine" | "model" | null {
    const now = this.now();
    const refused = this.refusal(engine);
    const usage = this.meterFor(engine, model);
    const until = Math.max(refused ?? 0, knownMeterHold(usage));
    if (until <= now) return null;
    return (refused ?? 0) <= now && (usage?.driver === "opencode" || usage?.driver === "codex") && model ? "model" : "engine";
  }

  /** The engine's usage reading when its meter covers `model` (every model when none is named): OpenCode's meter is
   * the Go subscription's and never covers Zen's free models. */
  private meterFor(engine: string, model?: string): EngineLimit | undefined {
    const usage = this.reading(engine);
    // A reading kept through a failed read (lastReading) is shown only: whether the engine is held is left to fresh ones.
    if (!usage || usage.checkedAt !== undefined) return undefined;
    return !model || planCoversModel(usage.driver, model) ? usage : undefined;
  }

  limit(engine: string): EngineLimit | undefined {
    return this.report().engines.find((candidate) => candidate.engine === engine);
  }

  // Diagnostics must not read credentials or trigger provider activity.
  cachedDiagnosticUsage(engine: string, authority: { driverKind: string; notBefore: number } | null): { checkedAt: number; stale: boolean; windows: NonNullable<EngineLimit["windows"]> } | null {
    const reading = this.reading(engine), checkedAt = this.diagnosticFetchedAt.get(engine);
    const expectedDriver = authority?.driverKind === "claudeAgent" ? "claude" : authority?.driverKind === "codex" ? "codex"
      : authority?.driverKind === "opencodeGo" ? "opencode" : null;
    if (!authority || !Number.isFinite(authority.notBefore) || !reading || reading.driver !== expectedDriver ||
        checkedAt === undefined || checkedAt <= authority.notBefore || !reading.windows?.length) return null;
    return { checkedAt, stale: reading.checkedAt !== undefined, windows: reading.windows };
  }

  report(): EngineLimitsReport {
    const engines = new Map([...this.usage].filter(([engine]) => this.reading(engine)));
    for (const engine of this.refusals.keys()) {
      const reading = engines.get(engine);
      const known = reading?.meter ? undefined : reading;
      const refusal = this.refusal(engine);
      if (refusal === null || refusal <= this.now()) continue;
      // Keep an account pause separate from a full provider window. Only the
      // pause applies to Zen or a custom Codex provider on the same instance.
      if (known?.driver === "codex" || known?.driver === "opencode") {
        engines.set(engine, { ...known, blocked: true, held: true, window: null,
          windows: known.checkedAt === undefined ? known.windows : undefined,
          checkedAt: undefined, usedPercent: null, resetsAt: this.guessed.has(engine) ? null : refusal,
          automationResetsAt: this.resetAt(engine) });
        continue;
      }
      const until = this.blockedUntil(engine);
      if (until === null) continue;
      const limit: EngineLimit = { ...(known ?? this.unnamed(engine)), blocked: true, usedPercent: 100, resetsAt: this.guessed.has(engine) ? known?.resetsAt ?? null : until };
      if (!known?.blocked) limit.held = true;
      engines.set(engine, limit);
    }
    return { checkedAt: this.checkedAt, engines: [...engines.values()] };
  }

  /** A usage reading counts only while its account's usage is read: one taken before its meter was turned off (or a
   * report fetched before that) says nothing now. A refusal's hold is kept apart and still counts. */
  private reading(engine: string): EngineLimit | undefined {
    const usage = this.usage.get(engine);
    const since = this.options.usageSince?.(engine);
    if (since !== undefined && (this.diagnosticFetchedAt.get(engine) ?? 0) <= since) return undefined;
    return usage && !this.options.accounts().some((account) => account.id === engine && account.noUsage) ? usage : undefined;
  }

  /** Every runtime event, with the engine its turn runs on when known: a refusal holds the engine, and a turn that
   * works on it afterwards ends the hold, since the account plainly has room again (another model, plan or account). */
  noteRuntimeEvent(engine: string | undefined, event: RuntimeEvent): void {
    this.lastTurnAt = this.now();
    if (event.type === "turn.started" && engine) this.turnEngines.set(event.threadId, engine);
    else if (event.type === "runtime.error") {
      const refused = engine ?? this.turnEngines.get(event.threadId);
      // One model's own limit leaves the engine's other models working: only that model is held (host/limit-takeover).
      if (event.limit === "engine") this.noteLimit(refused, event.limitResetsAt);
      else if (event.limit === undefined) this.noteRefusal(refused, event.limitResetsAt);
    }
    else if (event.type === "turn.completed" || event.type === "session.exited") {
      const ran = this.turnEngines.get(event.threadId) ?? engine;
      this.turnEngines.delete(event.threadId);
      if (event.type === "turn.completed" && event.ok && ran && this.refusals.delete(ran)) { this.guessed.delete(ran); this.saveHolds(); this.options.onChange?.(); }
    }
  }

  /** The engine's own usage limit refused a turn: held until the reset it named, or for an hour after this refusal when
   * it named none (a guess, never shown as a reset time). A reset already past (a stale window, a skewed clock) names
   * none: the refusal still holds the engine, so the next turn does not go there again at once. */
  noteLimit(engine: string | undefined, resetsAt: number | undefined): void {
    if (resetsAt !== undefined && resetsAt > this.now()) return this.noteRefusal(engine, resetsAt);
    // A reset the engine named still stands: a refusal that names none never shortens it.
    if (!engine || ((this.refusal(engine) ?? 0) > this.now() && !this.guessed.has(engine))) return;
    this.hold(engine, this.now() + UNNAMED_LIMIT_MS, true);
  }

  /** A turn on this engine was refused by its usage limit; `resetsAt` is when the engine said it resets. */
  noteRefusal(engine: string | undefined, resetsAt: number | undefined): void {
    if (!engine || resetsAt === undefined || !Number.isFinite(resetsAt) || resetsAt <= this.now()) return;
    // Without this refresh, a usage read between two refusals would end the hold.
    if (this.refusals.get(engine) === resetsAt && !this.guessed.has(engine)) { this.heldAt.set(engine, this.now()); this.saveHolds(); return; }
    this.hold(engine, resetsAt, false);
  }

  private hold(engine: string, until: number, guessed: boolean): void {
    if (guessed) this.guessed.add(engine);
    else this.guessed.delete(engine);
    this.refusals.set(engine, until);
    this.heldAt.set(engine, this.now());
    this.saveHolds();
    this.options.onChange?.();
    if (this.soon) clearTimeout(this.soon);
    this.soon = setTimeout(() => { this.soon = null; void this.refresh(true); }, SOON_AFTER_REFUSAL_MS);
    this.soon.unref?.();
  }

  noteUsage(report: PlanUsageReport): void {
    const next = new Map<string, EngineLimit>();
    const fetchedAt = Date.parse(report.fetchedAt);
    let released = false;
    for (const row of report.providers) {
      const since = this.options.usageSince?.(row.id);
      if (since !== undefined && !(fetchedAt > since && fetchedAt <= this.now())) {
        const latest = this.reading(row.id);
        if (latest) next.set(row.id, latest);
        else this.startedAt = 0;
        continue;
      }
      const limit = engineLimitFromUsage(row);
      if (!limit) {
        const kept = row.ok ? undefined : this.lastReading(row.id);
        if (kept) next.set(row.id, kept);
        continue;
      }
      next.set(limit.engine, limit);
      this.readAt.set(limit.engine, this.now());
      if (Number.isFinite(fetchedAt) && fetchedAt > 0 && fetchedAt <= this.now()) this.diagnosticFetchedAt.set(limit.engine, fetchedAt);
      else this.diagnosticFetchedAt.delete(limit.engine);
      if (fetchedAt >= (this.heldAt.get(limit.engine) ?? 0) && holdGone(limit, this.refusals.get(limit.engine), this.guessed.has(limit.engine))) {
        const heldUntil = this.refusals.get(limit.engine);
        this.refusals.delete(limit.engine);
        this.heldAt.delete(limit.engine);
        released = true;
        if (heldUntil !== undefined) this.options.onHoldReleased?.(limit.engine, heldUntil);
      }
    }
    if (released) this.saveHolds();
    this.usage = next;
    for (const engine of this.diagnosticFetchedAt.keys()) if (!next.has(engine)) this.diagnosticFetchedAt.delete(engine);
    this.checkedAt = this.now();
    this.options.onChange?.();
  }

  /** A failed read (a refused or timed-out request, a laptop just woken) leaves the engine's last reading in place, so
   * the usage shown does not vanish until the next read: for an hour at most, and only while none of its windows has
   * reset since. It carries when it was read, and is shown only: it never says the engine refuses work. */
  private lastReading(engine: string): EngineLimit | undefined {
    const usage = this.reading(engine), at = this.readAt.get(engine), now = this.now();
    if (!usage || at === undefined || now - at > LIMIT_IDLE_POLL_MS) return undefined;
    if ((usage.windows ?? []).some((window) => window.resetsAt !== null && window.resetsAt <= now)) return undefined;
    return { ...usage, blocked: false, checkedAt: at };
  }

  /** The person's "Try again now": the engine's hold ends at once, so the next turn goes to it. A refusal holds it again. */
  release(engine: string): boolean {
    if (!this.refusals.delete(engine)) return false;
    this.guessed.delete(engine);
    this.heldAt.delete(engine);
    this.saveHolds();
    this.options.onChange?.();
    return true;
  }

  private loginChanged(): boolean {
    return !!this.options.usageSince && this.options.accounts().some(account => {
      const since = this.options.usageSince?.(account.id);
      return since !== undefined && this.startedAt !== undefined && since >= this.startedAt;
    });
  }

  /** Reads usage again when what is known is older than `maxAgeMs`; one read at a time. */
  async ensureFresh(maxAgeMs = LIMIT_POLL_MS): Promise<void> {
    const changed = this.loginChanged();
    if (!changed && this.now() - this.checkedAt < maxAgeMs) return;
    await this.refresh(changed);
  }

  async refresh(force: boolean): Promise<void> {
    if (this.loading) {
      if (!this.loginChanged()) return this.loading;
      // A refresh during a sign-in switch must wait for the new account, too.
      // The first waiter starts it and all other waiters share that same read.
      await this.loading;
      if (this.loading) return this.loading;
      if (!this.loginChanged()) return;
      force = true;
    }
    const accounts = this.options.accounts();
    this.startedAt = this.now();
    this.loading = (async () => {
      try {
        if (!accounts.length) { this.usage.clear(); this.diagnosticFetchedAt.clear(); this.checkedAt = this.now(); this.failures = 0; return; }
        const report = await this.load(accounts, force);
        // No account answered (offline, a laptop just woke): a quiet home tries again in minutes, not in an hour.
        this.failures = report.providers.length && report.providers.every((row) => !row.ok) ? this.failures + 1 : 0;
        this.noteUsage(report);
      } catch {
        // A transport failure must not advance the timestamp of the last successful reading.
        for (const engine of this.usage.keys()) {
          const previous = this.lastReading(engine);
          if (previous) this.usage.set(engine, previous);
          else { this.usage.delete(engine); this.diagnosticFetchedAt.delete(engine); }
        }
        this.checkedAt = this.now();
        this.failures += 1;
      }
    })().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  start(): void {
    if (this.timer) return;
    // While an engine is held its usage is read again too, so a limit that reset early ends the hold: every few minutes
    // while turns run, else just after each known reset and hourly (limit-poll.ts), so a quiet home reads nothing more.
    this.timer = setInterval(() => {
      if (!this.holding() && !this.options.waiting?.()) return;
      if (limitReadDue({ now: this.now(), checkedAt: this.checkedAt, lastTurnAt: this.lastTurnAt, resets: this.knownResets(), failures: this.failures })) void this.refresh(false);
    }, 60_000);
    this.timer.unref?.();
  }

  /** Every reset time known now: the holds' and each usage window's. */
  private knownResets(): number[] {
    const resets = [...this.refusals.values()];
    for (const limit of this.usage.values()) for (const window of limit.windows ?? []) if (window.resetsAt !== null) resets.push(window.resetsAt);
    return resets;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.soon) clearTimeout(this.soon);
    this.timer = this.soon = null;
  }

  private load(accounts: PlanAccount[], force: boolean): Promise<PlanUsageReport> {
    if (this.options.loadUsage) return this.options.loadUsage(accounts, force);
    const fixture = process.env.OMB_TEST_PLAN_USAGE_FILE;
    if (fixture) return Promise.resolve(fixtureUsage(fixture, this.now()));
    return loadPlanUsage({ accounts, refresh: force });
  }

  /** Whether any hold is still live; reading each one drops a hold that ran out, so polling stops with the last. */
  private holding(): boolean {
    if ([...this.refusals.keys()].some((engine) => this.refusal(engine) !== null)) return true;
    // A plan can recover early, including a Go month that blocked work without a refusal.
    return [...this.usage.keys()].some(engine => knownMeterHold(this.reading(engine)) > this.now());
  }

  private refusal(engine: string): number | null {
    const at = this.refusals.get(engine);
    if (at === undefined) return null;
    if (at < this.now() - REFUSAL_GRACE_MS) {
      this.refusals.delete(engine);
      this.guessed.delete(engine);
      this.saveHolds();
      return null;
    }
    return at;
  }

  /** The holds a restart left, without the ones already past. */
  private loadHolds(): void {
    if (!this.options.file) return;
    let saved: unknown;
    try { saved = JSON.parse(readFileSync(this.options.file, "utf8")); } catch { return; }
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
    for (const [engine, hold] of Object.entries(saved as Record<string, { until?: unknown; guessed?: unknown; heldAt?: unknown } | null>)) {
      const until = hold?.until;
      if (typeof until !== "number" || !Number.isFinite(until) || until < this.now() - REFUSAL_GRACE_MS) continue;
      this.refusals.set(engine, until);
      if (hold?.guessed === true) this.guessed.add(engine);
      // A file from before heldAt was kept: only a usage read made after this start can end the hold.
      const heldAt = hold?.heldAt;
      this.heldAt.set(engine, typeof heldAt === "number" && Number.isFinite(heldAt) ? heldAt : this.now());
    }
  }

  private saveHolds(): void {
    if (!this.options.file) return;
    const holds = Object.fromEntries([...this.refusals].map(([engine, until]) => [engine, { until, guessed: this.guessed.has(engine), heldAt: this.heldAt.get(engine) ?? this.now() }]));
    try {
      writeFileAtomic(this.options.file, JSON.stringify(holds), { mode: 0o600 });
    } catch (error) {
      console.error(`limit holds: could not save: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private unnamed(engine: string): EngineLimit {
    const account = this.options.accounts().find((candidate) => candidate.id === engine);
    return { engine, name: account?.name ?? engine, driver: account && REPORTED_DRIVERS.has(account.driver) ? account.driver as Driver : "claude", window: null, usedPercent: null, resetsAt: null, blocked: false };
  }
}
