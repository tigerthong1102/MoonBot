// Modified for StartupBot.
import { delegateMessage, HANDOFF_TOO_LONG, handoffFits, resultContractError, type ResultContract } from "../../shared/skill-burger/result-contract.ts";
import type { WorkflowRef, WorkflowStep, WorkflowText } from "../../shared/skill-burger/format.ts";
import { teammateNames } from "../../shared/skill-burger/format.ts";

type DelegateStep = Extract<WorkflowStep, { kind: "delegate" }>;
export type Teammate = { id: string; name: string; title?: string };
export type Settled = { status: string; result: string; finishedAt?: number };

/** Where a delegation is between pauses: who each part went to, the hand-offs out now, and the replies so far. */
export interface DelegationState {
  round: number;
  deadline?: number;
  /** A saved teammate's name → who does its part now; null when the bot left that part out. */
  who: Record<string, { id: string; name: string } | null>;
  requests: Array<{ part: string; botId: string; name: string; requestId: string; resultContract?: ResultContract }>;
  replies: Record<string, { name: string; ok: boolean; text: string; round: number; data?: unknown }>;
  pendingRedo?: Record<string, string>;
  /** A round still being sent; its requests already accepted work, and only the remaining parts may be sent. */
  pendingSend?: { fixes?: Record<string, string> };
}

type DelegateReceipt = { botId: string; name: string; requestId: string };

export interface DelegateExecutors {
  /** The teammates this bot can hand work to now. */
  teammates(signal: AbortSignal): Promise<Teammate[]>;
  /** One coordinate_bots call as this turn: its receipts, or why it was refused. */
  delegate(input: { botIds: string[]; message: string; doneWhen?: string; rework?: boolean; consult?: boolean; signal: AbortSignal }): Promise<{ ok: true; receipts: DelegateReceipt[] } | { ok: false; error: string; definitive?: boolean; receipts?: DelegateReceipt[] }>;
  /** A hand-off's status and result, once it can be read. */
  assignment(id: string, signal: AbortSignal): Promise<Settled | null>;
}

const SETTLED = new Set(["completed", "failed", "cancelled", "done"]);
const REPLY_MAX = 3_000;
const REPLIES_MAX = 9_000;
const norm = (value: string) => value.trim().toLowerCase().replace(/^@/, "");

/** `text` with its gaps filled: args and earlier steps' outputs, as plain words. */
export function textOf(value: WorkflowText, fill: (ref: WorkflowRef) => unknown): string {
  if (typeof value === "string") return value;
  return value.map((part) => {
    if (typeof part === "string") return part;
    const got = fill(part);
    return got === undefined || got === null ? "" : typeof got === "string" ? got : JSON.stringify(got);
  }).join("");
}

/** Who does each saved part now: the same bot by id, else by name, else the one teammate with the same role. A part
 * the bot already reassigned keeps its choice. Unmatched parts are returned as missing. */
export function matchTeammates(step: DelegateStep, roster: readonly Teammate[], chosen: DelegationState["who"] = {}): { who: DelegationState["who"]; missing: DelegateStep["tasks"] } {
  const who: DelegationState["who"] = Object.assign(Object.create(null) as DelegationState["who"], chosen);
  const missing: DelegateStep["tasks"] = [];
  for (const task of step.tasks) {
    if (Object.hasOwn(who, task.bot.name)) continue;
    const byId = task.bot.id ? roster.find((bot) => bot.id === task.bot.id) : undefined;
    const byName = roster.filter((bot) => norm(bot.name) === norm(task.bot.name));
    const byRole = task.bot.role ? roster.filter((bot) => bot.title && norm(bot.title) === norm(task.bot.role!)) : [];
    const found = byId ?? (byName.length === 1 ? byName[0] : undefined) ?? (byRole.length === 1 ? byRole[0] : undefined);
    if (found) who[task.bot.name] = { id: found.id, name: found.name };
    else missing.push(task);
  }
  return { who, missing };
}

/** The bot's answer for parts whose teammate is gone: "Ada" for one part, or "Kiwi=Ada, Rio=skip" for several. */
export function readReassignment(response: string, missing: DelegateStep["tasks"], roster: readonly Teammate[]): DelegationState["who"] | { error: string } {
  const out: DelegationState["who"] = Object.create(null) as DelegationState["who"];
  const pairs = /[=:]/.test(response) ? response.split(/[,;\n]+/).map((pair) => pair.split(/[=:]/).map((side) => side.trim())) : [[missing[0]?.bot.name ?? "", response.trim()]];
  for (const [part = "", pick = ""] of pairs) {
    const task = missing.find((one) => norm(one.bot.name) === norm(part));
    if (!task) continue;
    if (/^(?:skip|none|no one|nobody)$/i.test(pick)) { out[task.bot.name] = null; continue; }
    const bot = roster.find((one) => norm(one.name) === norm(pick) || one.id === pick);
    if (!bot) return { error: `${pick} isn't one of your teammates. Answer with a name from list_bots, or "skip".` };
    out[task.bot.name] = { id: bot.id, name: bot.name };
  }
  const left = missing.filter((task) => !Object.hasOwn(out, task.bot.name));
  return left.length ? { error: `Say who does ${teammateNames(left, false)}'s part ("${left[0]!.bot.name}=<teammate>", or "skip").` } : out;
}

/** The handed prompt for parts whose teammate is gone. */
export function missingPrompt(missing: DelegateStep["tasks"]): string {
  const parts = missing.map((task) => `${task.bot.name}${task.bot.role ? ` (${task.bot.role})` : ""}`).join(", ");
  return `${parts} ${missing.length > 1 ? "aren't" : "isn't"} one of your teammates any more. Pick who does ${missing.length > 1 ? "each" : "that"} part from list_bots and resume with ${missing.length > 1 ? '"Name=Teammate, …"' : "their name"}, or "skip" to leave it out. If you can't tell who fits, ask the person once, then resume.`;
}

/** Sends the round's work: each part's message to whoever does it now, one call per distinct message (at most four
 * teammates a call). Returns the hand-offs, or why a call was refused. */
export async function sendRound(step: DelegateStep, state: DelegationState, fill: (ref: WorkflowRef) => unknown, exec: DelegateExecutors, signal: AbortSignal,
  fixes?: Record<string, string>, accepted: DelegationState["requests"] = []): Promise<{ ok: true; requests: DelegationState["requests"] } | { ok: false; error: string; unsafeToRetry?: boolean; requests: DelegationState["requests"] }> {
  const calls = new Map<string, { parts: string[]; botIds: string[]; message: string; correction?: string; doneWhen?: string }>();
  for (const task of step.tasks) {
    const to = Object.hasOwn(state.who, task.bot.name) ? state.who[task.bot.name] : undefined;
    if (!to || (fixes && !(task.bot.name in fixes)) || accepted.some((request) => request.part === task.bot.name)) continue;
    const base = delegateMessage(textOf(task.message, fill), task.resultContract);
    let message = fixes ? `${fixes[task.bot.name]}\n\nThe work, as first asked:\n${base}` : base;
    const doneWhen = task.doneWhen ? textOf(task.doneWhen, fill) : undefined;
    if (doneWhen && doneWhen.length > 1_000) return { ok: false, requests: accepted, error: "The completed criteria exceed 1,000 characters." };
    if (task.resultContract) {
      const input = { botIds: [to.id], message, doneWhen, rework: fixes ? true : undefined, consult: step.consult || undefined };
      if (fixes && !handoffFits(input)) message = fixes[task.bot.name]!;
      if (!handoffFits({ ...input, message })) return { ok: false, requests: accepted, error: HANDOFF_TOO_LONG };
    }
    let key = `${message}\u0000${doneWhen ?? ""}`;
    if (task.resultContract || calls.get(key)?.botIds.includes(to.id)) key += `\u0000${task.bot.name}`;
    const call = calls.get(key) ?? { parts: [], botIds: [], message, ...(fixes ? { correction: fixes[task.bot.name] } : {}), ...(doneWhen ? { doneWhen } : {}) };
    call.parts.push(task.bot.name); call.botIds.push(to.id);
    calls.set(key, call);
  }
  const requests: DelegationState["requests"] = [...accepted];
  for (const call of calls.values()) {
    for (let at = 0; at < call.botIds.length; at += 4) {
      const botIds = call.botIds.slice(at, at + 4);
      const summary = { botIds, message: call.message, doneWhen: call.doneWhen, rework: fixes ? true : undefined, consult: step.consult ? true : undefined };
      const message = call.correction && !handoffFits(summary) ? call.correction : call.message;
      const sent = await exec.delegate({ botIds, message, ...(call.doneWhen ? { doneWhen: call.doneWhen } : {}), ...(fixes ? { rework: true } : {}), ...(step.consult ? { consult: true } : {}), signal }).catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error), receipts: [], definitive: false }));
      for (const [index, botId] of botIds.entries()) {
        const receipt = sent.receipts?.find((one) => one.botId === botId);
        const contract = step.tasks.find(task => task.bot.name === call.parts[at + index])?.resultContract;
        if (receipt?.requestId) requests.push({ ...(contract ? { resultContract: contract } : {}), part: call.parts[at + index]!, botId, name: receipt.name, requestId: receipt.requestId });
      }
      if (!sent.ok) return { ok: false, error: sent.error, requests, unsafeToRetry: !sent.definitive };
      if (botIds.some(botId => !sent.receipts.some(r => r.botId === botId && r.requestId))) {
        return { ok: false, error: "the coordinator did not confirm every hand-off", requests, unsafeToRetry: true };
      }
    }
  }
  return requests.length ? { ok: true, requests } : { ok: false, error: "no teammate took the work", requests };
}

/** The replies, once every hand-off of the round has settled; the names still working while some haven't. */
export async function collect(state: DelegationState, exec: DelegateExecutors, signal: AbortSignal, now = Date.now): Promise<{ waiting: string[] } | { replies: DelegationState["replies"] }> {
  const replies = { ...state.replies };
  const waiting: string[] = [];
  for (const request of state.requests) {
    const got = await exec.assignment(request.requestId, signal);
    const settled = got !== null && SETTLED.has(got.status);
    const deadline = state.deadline;
    const late = deadline !== undefined && (settled ? got.finishedAt !== undefined && got.finishedAt > deadline : now() >= deadline);
    if (late) { replies[request.part] = { name: request.name, ok: false, text: "The worker result deadline passed.", round: state.round }; continue; }
    if (!settled) { waiting.push(request.name); continue; }
    if ((got.status === "completed" || got.status === "done") && request.resultContract) {
      let data: unknown;
      if (got.result.length <= REPLY_MAX * 4) { try { data = JSON.parse(got.result); } catch { data = undefined; } }
      const issue = resultContractError(request.resultContract, data);
      replies[request.part] = { name: request.name, ok: !issue, text: issue ?? got.result, round: state.round, ...(issue ? {} : { data }) };
      continue;
    }
    replies[request.part] = { name: request.name, ok: got.status === "completed" || got.status === "done", text: got.result.slice(0, REPLY_MAX * 4), round: state.round };
  }
  return waiting.length ? { waiting } : { replies };
}

/** The replies as the review prompt and later steps read them. */
export function repliesText(replies: DelegationState["replies"]): string {
  const each = Math.max(600, Math.floor(REPLIES_MAX / Math.max(1, Object.keys(replies).length)));
  return Object.entries(replies).map(([part, reply]) => `## ${reply.name}${reply.name !== part ? ` (for ${part})` : ""}${reply.ok ? "" : " (did not finish)"}\n${reply.text.slice(0, Math.min(each, REPLY_MAX))}`).join("\n\n");
}

export function reviewPrompt(step: DelegateStep, state: DelegationState, fill: (ref: WorkflowRef) => unknown): string {
  const done = step.tasks.map((task) => (task.doneWhen ? `${task.bot.name}: ${textOf(task.doneWhen, fill).replace(/[.\s]+$/, "")}` : "")).filter(Boolean);
  const left = (step.review?.rounds ?? 0) - (state.round - 1);
  return [
    `Check each teammate's reply${done.length ? ` against what done means:\n${done.join("\n")}` : " for whether it does what was asked"}`,
    step.review?.example ? `When this workflow was saved, the extra round asked: ${step.review.example.replace(/\s+/g, " ").slice(0, 600)}` : "",
    `Answer with JSON only: {"redo": {"<teammate>": "what to fix or check again"}} for replies that fall short, or {"redo": {}} when all are done. ${left} more round${left === 1 ? "" : "s"} allowed.`,
  ].filter(Boolean).join("\n");
}

/** The bot's review answer: who goes back with what. Null when it isn't that JSON. */
export function readReview(response: string, state: DelegationState): Record<string, string> | null {
  const json = /\{[\s\S]*\}/.exec(response)?.[0];
  if (!json) return /^\s*(?:done|all done|pass|ok)\b/i.test(response) ? {} : null;
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return null; }
  const redo = parsed && typeof parsed === "object" ? (parsed as { redo?: unknown }).redo : undefined;
  if (!redo || typeof redo !== "object" || Array.isArray(redo)) return null;
  const out: Record<string, string> = {};
  for (const [name, fix] of Object.entries(redo as Record<string, unknown>)) {
    const entries = Object.entries(state.replies);
    const direct = entries.find(([key]) => norm(key) === norm(name));
    const aliases = entries.filter(([, reply]) => norm(reply.name) === norm(name));
    const part = direct?.[0] ?? (aliases.length === 1 ? aliases[0]?.[0] : undefined);
    if (!part || typeof fix !== "string" || !fix.trim() || part in out) return null;
    out[part] = fix.trim().slice(0, 2_000);
  }
  return out;
}
