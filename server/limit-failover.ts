// Modified for StartupBot.
import { type ServerText } from "../shared/server-text.ts";
// A conversation whose engine hit its usage limit, or was signed out, continues on the configured backup, and goes back to
// its own engine once that limit has reset or it is signed in again.
import { readFileSync } from "node:fs";

import { otherSignInOfSameSubscription } from "../shared/limit-backup.ts";
import { sameModelSelection } from "../shared/thread-model.ts";
import type { ModelSelection } from "../shared/wire.ts";
import { writeFileAtomic } from "./atomic.ts";
import type { InstanceConfig } from "./contracts.ts";
import { hostTimeZone } from "./turn-clock.ts";

/** An engine instance with one of these keys bills each use instead of drawing on a subscription's limit. */
const PAY_PER_USE_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "XAI_API_KEY"];
/** Engines this app signs in only with a subscription account: no key in their environment makes one bill each use. */
const ACCOUNT_ONLY_DRIVERS: ReadonlySet<string> = new Set(["antigravityAgent"]);

type Engine = { instanceId: string; driverKind: string };

/** Whether `to` may take over a turn `from`'s usage limit refused. Never the same engine, and never another sign-in to
 * the same subscription engine: rotating accounts to get past a provider's usage limit breaks its terms and can get the
 * accounts closed. Another engine, or a pay-per-use key on either side of the same one, is fine. */
export function limitBackupAllowed(from: Engine, to: Engine, toConfig?: Pick<InstanceConfig, "environment" | "access">,
  fromConfig?: Pick<InstanceConfig, "environment" | "access">): boolean {
  if (to.instanceId === from.instanceId) return false;
  if (!otherSignInOfSameSubscription(from, to)) return true;
  const fromKey = fromConfig?.environment?.ANTHROPIC_API_KEY?.trim();
  if (from.driverKind === "claudeAgent" && fromKey && fromKey === toConfig?.environment?.ANTHROPIC_API_KEY?.trim()) return false;
  return !ACCOUNT_ONLY_DRIVERS.has(to.driverKind) && (billsEachUse(toConfig) || billsEachUse(fromConfig));
}

/** An engine instance that bills each use (a pay-per-use key, as its access or in its environment) instead of drawing on
 * a plan's limit. */
export function billsEachUse(config?: Pick<InstanceConfig, "environment" | "access">): boolean {
  return config?.access === "api" || PAY_PER_USE_KEYS.some((key) => Boolean(config?.environment?.[key]?.trim()));
}

export function resetClock(at: number, timeZone = hostTimeZone()): string {
  try {
    const sameDay = new Date(at).toDateString() === new Date().toDateString();
    return new Date(at).toLocaleString("en-US", { ...(sameDay ? {} : { weekday: "short" }), hour: "numeric", minute: "2-digit", timeZone });
  } catch {
    return new Date(at).toISOString().slice(11, 16) + " UTC";
  }
}

/** "Claude hit its limit (resets 3:40 PM), so Codex took over." */
export function failoverLine(from: string, to: string, resetsAt: number | undefined): string {
  return `${from} hit its limit${resetsAt ? ` (resets ${resetClock(resetsAt)})` : ""}, so ${to} took over.`;
}

export function backLine(engine: string, why?: LimitFailover["why"]): string {
  return why === "signed-out" ? `${engine} is signed in again, so this conversation is back on ${engine}.`
    : `${engine}'s limit has reset, so this conversation is back on ${engine}.`;
}

/** "Claude is signed out, so Codex took over." */
export function signedOutLine(from: string, to: string): string {
  return `${from} is signed out, so ${to} took over.`;
}

export interface LimitFailover {
  botId: string;
  threadId: string;
  from: ModelSelection;
  to: ModelSelection;
  /** When `from`'s limit resets; unknown means its usage decides, after UNKNOWN_RESET_WAIT_MS. */
  resetsAt: number | null;
  at: number;
  /** `from` was signed out, not limited: the conversation goes back once it is signed in again. */
  why?: "signed-out";
  /** Only the usage meter held `from`. Fresh evidence of recovery can shorten the wait. */
  meter?: true;
  /** Provider windows that were full at takeover, retained across restarts. */
  meterWindows?: string[];
}

/** With no reset time known, a conversation tries its own engine again no sooner than this. */
const UNKNOWN_RESET_WAIT_MS = 60 * 60_000;
/** How far a failover's reset and the refusal that caused it can differ and still be the same hold. */
const HOLD_MATCH_MS = 60_000;

export interface LimitFailoverDeps {
  file: string;
  now?: () => number;
  /** Until when this engine refuses work; null when it should be working. */
  blockedUntil: (engine: string, model?: string) => number | null;
  meterReading?: (engine: string, model: string) => { fetchedAt: number; blocked: boolean; heldUntil?: number; windows: string[] } | undefined;
  /** This engine refused a turn because it is signed out, and has not been signed in again since. */
  signedOut?: (engine: string) => boolean;
  /** The thread's model now, or null when the thread is gone. */
  threadModel: (botId: string, threadId: string) => ModelSelection | null;
  /** Switches the thread back; false when that is not allowed now (a busy thread, a permission change). */
  switchBack: (failover: LimitFailover) => boolean;
  /** One plain line in the conversation. */
  note: (threadId: string, line: string, text?: ServerText) => void;
  engineName: (engine: string) => string;
}

function load(file: string): LimitFailover[] {
  try {
    const rows = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(rows) ? rows.filter((row): row is LimitFailover => typeof row?.botId === "string" && typeof row?.threadId === "string" &&
      typeof row?.from?.instanceId === "string" && typeof row?.to?.instanceId === "string" && (row.resetsAt === null || Number.isFinite(row.resetsAt)) &&
      Number.isFinite(row.at) && (row.why === undefined || row.why === "signed-out") && (row.meter === undefined || row.meter === true) &&
      (row.meterWindows === undefined || (Array.isArray(row.meterWindows) && row.meterWindows.every((key: unknown) => typeof key === "string")))) : [];
  } catch {
    return [];
  }
}

export class LimitFailovers {
  private readonly deps: LimitFailoverDeps;
  private rows: LimitFailover[];

  constructor(deps: LimitFailoverDeps) {
    this.deps = deps;
    this.rows = load(deps.file);
  }

  /** A thread moved to `to` because `from`'s usage limit refused it, or `from` was signed out. */
  record(failover: LimitFailover): void {
    const earlier = this.rows.find((row) => row.threadId === failover.threadId);
    // A second failover keeps the engine the conversation started on, so it still goes back there.
    const original = earlier && sameModelSelection(earlier.to, failover.from) ? earlier : undefined;
    const from = original?.from ?? failover.from;
    // A reset already past when the limit refused names no time: the engine's own hold decides when it goes back.
    const named = failover.resetsAt !== null && failover.resetsAt > failover.at ? failover.resetsAt : null;
    // One full window can have no reset while another still gives us a known minimum wait.
    const reading = failover.meter && !original ? this.deps.meterReading?.(from.instanceId, from.model) : undefined;
    const held = reading?.heldUntil ?? (failover.meter && !original ? this.deps.blockedUntil(from.instanceId, from.model) : null);
    const resetsAt = held && held > (named ?? failover.at + UNKNOWN_RESET_WAIT_MS) ? held : named;
    // A second backup cannot replace the original meter's reset with its own.
    const next = original && (original.meter || failover.meter) ? { ...original, to: failover.to }
      : { ...failover, from, resetsAt, ...(reading?.blocked ? { meterWindows: reading.windows } : {}) };
    this.rows = [...this.rows.filter((row) => row.threadId !== failover.threadId), next].slice(-500);
    this.save();
  }

  /** Before a turn: a thread on a backup goes back to its own engine once that engine's limit has reset, or it is
   * signed in again, with one line saying so. A thread someone moved to another model since is left alone. */
  restore(botId: string, threadId: string): boolean {
    const row = this.rows.find((candidate) => candidate.threadId === threadId && candidate.botId === botId);
    if (!row) return false;
    const now = this.deps.now?.() ?? Date.now();
    const current = this.deps.threadModel(botId, threadId);
    if (!current || !sameModelSelection(current, row.to)) return this.forget(threadId);
    const blocked = this.deps.blockedUntil(row.from.instanceId, row.from.model) !== null;
    if (blocked) return false;
    const waitUntil = row.why === "signed-out" ? row.at : row.resetsAt ?? row.at + UNKNOWN_RESET_WAIT_MS;
    if (waitUntil > now && !this.meterRecovered(row)) return false;
    if (row.why === "signed-out" && this.deps.signedOut?.(row.from.instanceId)) return false;
    if (!this.deps.switchBack(row)) return false;
    this.forget(threadId);
    this.deps.note(threadId, backLine(this.deps.engineName(row.from.instanceId), row.why), row.why === "signed-out" ? { key: "chat.notice.failoverSignedInAgain", params: { engine: this.deps.engineName(row.from.instanceId) } } : undefined);
    return true;
  }

  private meterRecovered(row: LimitFailover): boolean {
    // Older records do not say which windows were full. A partial report cannot clear those.
    if (!row.meter || !row.meterWindows?.length) return false;
    const reading = this.deps.meterReading?.(row.from.instanceId, row.from.model);
    return !!reading && !reading.blocked && reading.fetchedAt >= row.at &&
      row.meterWindows.every(window => reading.windows.includes(window));
  }

  /** Save confirmed recovery while the reading is fresh, even if the next turn comes after a restart. */
  refreshMeters(): void {
    const now = this.deps.now?.() ?? Date.now();
    let changed = false;
    for (const row of this.rows) {
      if (!row.meter) continue;
      const deadline = row.resetsAt ?? row.at + UNKNOWN_RESET_WAIT_MS;
      const reading = this.deps.meterReading?.(row.from.instanceId, row.from.model);
      if (!reading || reading.fetchedAt < row.at) continue;
      if (reading.blocked) {
        // A separate account refusal is enforced by restore(), never saved as the subscription's reset.
        const held = reading.heldUntil ?? 0;
        if (held <= now) continue;
        if (held > deadline) { row.resetsAt = held; changed = true; }
        const windows = row.meterWindows;
        if (deadline <= now) {
          row.meterWindows = [...reading.windows];
          row.at = reading.fetchedAt;
        } else if (windows?.length && reading.windows.some(key => !windows.includes(key))) {
          row.meterWindows = [...new Set([...windows, ...reading.windows])];
          changed = true;
        }
      } else if (deadline > now && this.meterRecovered(row)) {
        row.resetsAt = now;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /** Fresh usage showed `engine`'s limit over before the reset it named: the conversations waiting on that same
   * reset go back at their next turn instead. Returns how many rows were shortened. */
  recoverHold(engine: string, heldUntil: number): number {
    const now = this.deps.now?.() ?? Date.now();
    let changed = 0;
    this.rows = this.rows.map((row) => {
      if (row.from.instanceId !== engine || row.why === "signed-out" || row.meter || row.resetsAt === null) return row;
      if (Math.abs(row.resetsAt - heldUntil) > HOLD_MATCH_MS) return row;
      changed++;
      return { ...row, resetsAt: now };
    });
    if (changed) this.save();
    return changed;
  }

  forget(threadId: string): false {
    const kept = this.rows.filter((row) => row.threadId !== threadId);
    if (kept.length !== this.rows.length) {
      this.rows = kept;
      this.save();
    }
    return false;
  }

  list(): LimitFailover[] {
    return this.rows.map((row) => ({ ...row }));
  }

  private save(): void {
    try {
      writeFileAtomic(this.deps.file, JSON.stringify(this.rows, null, 2), { mode: 0o600 });
    } catch (error) {
      console.error(`limit failovers: could not save: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
