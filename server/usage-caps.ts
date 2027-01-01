// Modified for StartupBot.
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";

import { UsdTotal } from "./prices.ts";
import { capTokens, positive } from "./cap-tokens.ts";
export { capTokens } from "./cap-tokens.ts";
import { directTurnKind } from "./agents-turn.ts";
import { isUsageRow, usageFileFor, usageRowKey, type UsageRow } from "./usage-ledger.ts";
import type { CapLimits, UsageCapsConfig } from "./usage-caps-config.ts";

export { usageCapsSchema, type CapLimits, type UsageCapsConfig } from "./usage-caps-config.ts";

export const CAP_WARN_PERCENT = 80;
const CACHE_MS = 15_000;
const DAY_MS = 24 * 60 * 60_000;

export type CapPeriod = "day" | "month";
export type CapUnit = "usd" | "tokens";
export type CapStops = "unattended" | "everything";

export const CAP_FIELDS = [
  { field: "dailyUsd", period: "day", unit: "usd", env: "OMB_USAGE_CAP_DAILY_USD" },
  { field: "monthlyUsd", period: "month", unit: "usd", env: "OMB_USAGE_CAP_MONTHLY_USD" },
  { field: "dailyTokens", period: "day", unit: "tokens", env: "OMB_USAGE_CAP_DAILY_TOKENS" },
  { field: "monthlyTokens", period: "month", unit: "tokens", env: "OMB_USAGE_CAP_MONTHLY_TOKENS" },
] as const satisfies ReadonlyArray<{ field: keyof CapLimits; period: CapPeriod; unit: CapUnit; env: string }>;
export const CAP_STOPS_ENV = "OMB_USAGE_CAP_STOPS";

export interface Used { usd: number; tokens: number }
export interface UsageTotals {
  month: string;
  day: string;
  server: Record<CapPeriod, Used>;
  bots: Map<string, Record<CapPeriod, Used>>;
}

type Entry = { at: string; botId: string; usd: number | UsdTotal; tokens: number };
type Running = { usd: UsdTotal; tokens: number };
type Periods = Record<CapPeriod, Running>;
type Sums = { server: Periods; bots: Map<string, Periods> };
export type PendingUsage = Running & { bot: string };
type Read = {
  at: number; day: string; month: string; size: number; mtimeMs: number; sums: Sums;
  keys: Set<string>;
  fromMemory: Set<string>;
};
const cache = new Map<string, Read>();
const unwritten = new Map<string, Map<string, Entry>>();

type CapRow = Pick<UsageRow, "at" | "botId" | "costUsd" | "costUsdExact" | "capCostUsd" | "capCostUsdExact" | "tokensPartial" | "input" | "output" | "cachedInput">;
function entryOf(row: CapRow): Entry {
  const usd = row.capCostUsd === undefined
    ? UsdTotal.fromReceipt(positive(row.costUsd), row.costUsdExact)
    : UsdTotal.fromReceipt(positive(row.capCostUsd), row.capCostUsdExact);
  return { at: row.at, botId: row.botId, usd, tokens: capTokens(row) };
}

export const dayKey = (now: Date): string => now.toISOString().slice(0, 10);
export const monthKeyOf = (now: Date): string => now.toISOString().slice(0, 7);

export function periodEnd(period: CapPeriod, now: Date): number {
  return period === "day"
    ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + DAY_MS
    : Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
}

const zero = (): Periods => ({ day: { usd: new UsdTotal(), tokens: 0 }, month: { usd: new UsdTotal(), tokens: 0 } });

function addTo(sums: Sums, entry: Entry, month: string, day: string): void {
  if (!entry.at.startsWith(month)) return;
  const bot = sums.bots.get(entry.botId) ?? zero();
  sums.bots.set(entry.botId, bot);
  for (const used of entry.at.startsWith(day) ? [sums.server.month, bot.month, sums.server.day, bot.day] : [sums.server.month, bot.month]) {
    used.usd.add(entry.usd);
    used.tokens += entry.tokens;
  }
}

function countLines(read: Read, bytes: Buffer): number {
  const end = bytes.lastIndexOf(10) + 1;
  for (const line of bytes.subarray(0, end).toString("utf8").split("\n")) {
    if (!line) continue;
    let value: unknown;
    try { value = JSON.parse(line); } catch { continue; }
    if (!isUsageRow(value)) continue;
    const key = usageRowKey(value);
    if (read.fromMemory.delete(key)) continue;
    read.keys.add(key);
    addTo(read.sums, entryOf(value), read.month, read.day);
  }
  return end;
}

function statOf(file: string): { size: number; mtimeMs: number } {
  try {
    const { size, mtimeMs } = statSync(file);
    return { size, mtimeMs };
  } catch {
    return { size: 0, mtimeMs: 0 };
  }
}

function readMonth(dataDir: string, now: Date): Read {
  const read: Read = { at: now.getTime(), day: dayKey(now), month: monthKeyOf(now), size: 0, mtimeMs: 0, sums: { server: zero(), bots: new Map() }, keys: new Set(), fromMemory: new Set() };
  const file = usageFileFor(dataDir, now);
  let bytes: Buffer;
  try { bytes = readFileSync(file); } catch { return read; }
  read.mtimeMs = statOf(file).mtimeMs;
  read.size = countLines(read, bytes);
  return read;
}

function refresh(dataDir: string, read: Read, now: Date): Read {
  const file = usageFileFor(dataDir, now);
  const { size, mtimeMs } = statOf(file);
  read.at = now.getTime();
  if (size === read.size && mtimeMs === read.mtimeMs) return read;
  if (size < read.size) return readMonth(dataDir, now);
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const bytes = Buffer.alloc(size - read.size);
    const got = readSync(fd, bytes, 0, bytes.length, read.size);
    read.size += countLines(read, bytes.subarray(0, got));
    read.mtimeMs = mtimeMs;
    return read;
  } catch {
    return readMonth(dataDir, now);
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { }
  }
}

function currentSums(dataDir: string, now: Date): Sums {
  const month = monthKeyOf(now), day = dayKey(now);
  let read = cache.get(dataDir);
  if (!read || read.day !== day) read = readMonth(dataDir, now);
  else if (now.getTime() - read.at >= CACHE_MS) read = refresh(dataDir, read, now);
  cache.set(dataDir, read);
  const pending = unwritten.get(dataDir);
  if (!pending?.size) return read.sums;
  const copy = (v: Running) => ({ usd: new UsdTotal().add(v.usd), tokens: v.tokens });
  const clone = (p: Periods) => ({ day: copy(p.day), month: copy(p.month) });
  const totals = { server: clone(read.sums.server), bots: new Map(read.sums.bots) };
  for (const [key, entry] of pending) {
    if (entry.at.slice(0, 7) < month) pending.delete(key);
    else if (!read.keys.has(key)) {
      const prior = read.sums.bots.get(entry.botId);
      if (prior && totals.bots.get(entry.botId) === prior) totals.bots.set(entry.botId, clone(prior));
      addTo(totals, entry, month, day);
    }
  }
  if (pending.size === 0) unwritten.delete(dataDir);
  return totals;
}

export function usageTotals(dataDir: string, now = new Date()): UsageTotals {
  const sums = currentSums(dataDir, now);
  const used = (v: Running) => ({ usd: v.usd.value, tokens: v.tokens });
  const snapshot = (v: Periods) => ({ day: used(v.day), month: used(v.month) });
  return { month: monthKeyOf(now), day: dayKey(now), server: snapshot(sums.server),
    bots: new Map([...sums.bots].map(([id, value]) => [id, snapshot(value)])) };
}

export function monthlyCharges(dataDir: string, now: Date, pending: readonly PendingUsage[] = []) {
  const total = new UsdTotal().add(currentSums(dataDir, now).server.month.usd);
  for (const item of pending) total.add(item.usd);
  return total;
}

export function noteUsage(dataDir: string, row: CapRow & Pick<UsageRow, "threadId" | "usageId">, written: Promise<boolean>): void {
  const entry = entryOf(row);
  if (!entry.usd && !entry.tokens) return;
  const key = usageRowKey(row);
  const entries = unwritten.get(dataDir) ?? new Map<string, Entry>();
  unwritten.set(dataDir, entries);
  entries.set(key, entry);
  void written.then((landed) => {
    if (!landed) return;
    entries.delete(key);
    if (entries.size === 0 && unwritten.get(dataDir) === entries) unwritten.delete(dataDir);
    const read = cache.get(dataDir);
    if (read && !read.keys.has(key) && entry.at.startsWith(read.month)) {
      read.keys.add(key);
      read.fromMemory.add(key);
      addTo(read.sums, entry, read.month, read.day);
    }
  });
}

export function resetUsageTotalsForTests(): void {
  cache.clear();
  unwritten.clear();
}

export function measure(limit: number, used: number, warnAtPercent = CAP_WARN_PERCENT): { percent: number; warn: boolean; reached: boolean } {
  const percent = Math.min(999, Math.round((used / limit) * 100));
  return { percent, warn: percent >= warnAtPercent, reached: used >= limit };
}

export interface CapState {
  id: string;
  scope: "server" | "bot";
  botId?: string;
  period: CapPeriod;
  unit: CapUnit;
  limit: number;
  used: number;
  percent: number;
  warn: boolean;
  reached: boolean;
  periodKey: string;
  resetsAt: number;
}

function numberFrom(raw: string | undefined, whole: boolean): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && (!whole || Number.isInteger(value)) ? value : undefined;
}

/** A headless server's caps: `OMB_USAGE_CAP_DAILY_USD`, `…_MONTHLY_USD`, `…_DAILY_TOKENS`, `…_MONTHLY_TOKENS` set the
 * server's caps and `OMB_USAGE_CAP_STOPS` what they stop. A value that is not a number is ignored. */
export function capsFromEnv(env: NodeJS.ProcessEnv = process.env): { stops?: CapStops; server: CapLimits } {
  const server: CapLimits = {};
  for (const { field, unit, env: name } of CAP_FIELDS) {
    const value = numberFrom(env[name], unit === "tokens");
    if (value !== undefined) server[field] = value;
  }
  const stops = env[CAP_STOPS_ENV]?.trim().toLowerCase();
  return { ...(stops === "unattended" || stops === "everything" ? { stops } : {}), server };
}

/** The caps in force: what the environment sets wins over `config.json`, field by field. */
export function effectiveCaps(saved: UsageCapsConfig | undefined, env: NodeJS.ProcessEnv = process.env): { stops: CapStops; server: CapLimits; bots: Record<string, CapLimits> } {
  const fromEnv = capsFromEnv(env);
  return { stops: fromEnv.stops ?? saved?.stops ?? "unattended", server: { ...saved?.server, ...fromEnv.server }, bots: saved?.bots ?? {} };
}

function statesOf(scope: "server" | "bot", botId: string | undefined, limits: CapLimits | undefined, used: Periods | undefined, now: Date, pending: readonly PendingUsage[]): CapState[] {
  const states: CapState[] = [];
  for (const { field, period, unit } of CAP_FIELDS) {
    const limit = limits?.[field];
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) continue;
    const base = used?.[period];
    let tokens = base?.tokens ?? 0;
    const usd = unit === "usd" ? new UsdTotal().add(base?.usd ?? 0) : undefined;
    for (const item of pending) {
      if (scope === "bot" && item.bot !== botId) continue;
      if (usd) usd.add(item.usd);
      else tokens += item.tokens;
    }
    const spent = usd?.value ?? tokens;
    states.push({
      id: `${scope === "bot" ? `bot:${botId}` : "server"}:${period}:${unit}`, scope, ...(botId ? { botId } : {}), period, unit, limit, used: spent,
      ...measure(limit, spent), reached: usd ? usd.reaches(limit) : tokens >= limit,
      periodKey: period === "day" ? dayKey(now) : monthKeyOf(now), resetsAt: periodEnd(period, now),
    });
  }
  return states;
}

export function capStates(saved: UsageCapsConfig | undefined, dataDir: string, now = new Date(), env: NodeJS.ProcessEnv = process.env, botId?: string, pending: readonly PendingUsage[] = []): CapState[] {
  const caps = effectiveCaps(saved, env);
  const bots = Object.entries(caps.bots).filter(([id]) => botId === undefined || id === botId);
  if (!bots.length && !CAP_FIELDS.some(({ field }) => (caps.server[field] ?? 0) > 0)) return [];
  const totals = currentSums(dataDir, now);
  return [...statesOf("server", undefined, caps.server, totals.server, now, pending), ...bots.flatMap(([id, limits]) => statesOf("bot", id, limits, totals.bots.get(id), now, pending))];
}

/** Of several reached caps, the one that resets last: the work cannot start before it does. */
export function blockingCap(states: readonly CapState[]): CapState | null {
  return states.reduce<CapState | null>((blocking, state) =>
    state.reached && (!blocking || state.resetsAt > blocking.resetsAt) ? state : blocking, null);
}

/** The reached cap that keeps this work from starting, or null. A person's own message is stopped only by `everything`. */
export function reachedCap(saved: UsageCapsConfig | undefined, dataDir: string, work: { botId?: string; personWaiting: boolean }, now = new Date(), env: NodeJS.ProcessEnv = process.env): CapState | null {
  if (work.personWaiting && effectiveCaps(saved, env).stops !== "everything") return null;
  return blockingCap(capStates(saved, dataDir, now, env, work.botId ?? ""));
}

export interface ThreadStanding {
  unattended: boolean;
  automation: string | undefined;
  origin: "user" | "outside" | undefined;
}

export function personWaiting(turn: Parameters<typeof directTurnKind>[0] & { origin?: { kind: "user" | "outside" } }, thread: ThreadStanding): boolean {
  const kind = directTurnKind(turn);
  if (kind === "person") return true;
  if (kind === "routine") return turn.automationSource === "manual";
  if (kind === "webhook" || kind === "api") return false;
  if (turn.unattended || (turn.peerAsk as { unattended?: boolean } | undefined)?.unattended || thread.unattended) return false;
  if (kind === "handoff") return (turn.origin?.kind ?? thread.origin) === "user";
  return thread.automation === undefined || thread.automation === "manual";
}

export function personWaitingInRoom(run: { personStarted?: boolean } | undefined, routineTrigger: string | undefined): boolean {
  return run?.personStarted !== false && (routineTrigger === undefined || routineTrigger === "manual");
}
