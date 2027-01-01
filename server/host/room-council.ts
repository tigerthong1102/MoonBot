import { kenRoomCheckpoint } from "../ken-room-status.ts";
import { randomUUID } from "node:crypto";
import type { BotRecord, Store } from "../store.ts";
import type { ProviderInstance } from "../contracts.ts";
import { boardChair, boardLeader, runCouncil, type CouncilMember } from "../room-council.ts";
import { serverLine } from "../server-lines.ts";
import { UsdTotal } from "../prices.ts";
import { RunBudgetReached } from "../cap-tokens.ts";
import { measuredSpend } from "../model-prices.ts";
import type { PriceList } from "../prices.ts";
import type { UsageRow, UsageTrigger } from "../usage-ledger.ts";
import { CAP_FIELDS, effectiveCaps, type UsageCapsConfig } from "../usage-caps.ts";

export function hasSharedCouncilCap(caps: UsageCapsConfig | undefined, monthlyUsd?: number, env = process.env) {
  if ((monthlyUsd ?? 0) > 0) return true;
  const { stops, server } = effectiveCaps(caps, env);
  return stops === "everything" && CAP_FIELDS.some(({ field }) => (server[field] ?? 0) > 0);
}

interface CouncilInput {
  store: Store; threadId: string; messageId: string; language?: string; signal: AbortSignal; chairId?: string;
  members: BotRecord[]; boardCurrent?(): boolean; selectedCount?: number; botIds: Set<string>; question: { question: string; critique: boolean; board?: boolean; twin?: boolean }; twinAnswer?(): string | undefined; trigger?: UsageTrigger;
  eligible(id: string): { bot: BotRecord; instance: ProviderInstance; model: string; seat: CouncilMember["seat"]; call: NonNullable<ProviderInstance["generateText"]> } | undefined;
  sharedCap: boolean;
  checkBudget(id: string): void; cap(): UsageCapsConfig["run"]; prices(): PriceList | null;
  book(row: Omit<UsageRow, "at" | "costSource">, tokensReported: boolean): void;
  refreshUsage(): Promise<void>;
}

export type Meter = Pick<CouncilInput, "threadId" | "trigger" | "eligible" | "checkBudget" | "book" | "prices" | "cap" | "refreshUsage">;

export function meteredCouncil(input: Meter, checkStatus: () => void, timeoutMs = 120000) {
  const councilUsage: { tokens: number | null; usd: UsdTotal | null } = { tokens: 0, usd: new UsdTotal() };
  return async (writer: NonNullable<ReturnType<Meter["eligible"]>>, prompt: string, signal: AbortSignal) => {
    const live = input.eligible(writer.bot.id);
    if (!live || live.model !== writer.model || live.instance !== writer.instance ||
        live.seat !== writer.seat) throw new Error("Council membership or provider changed");
    const checkBudget = () => {
      signal.throwIfAborted();
      checkStatus();
      const authorized = input.eligible(writer.bot.id);
      if (!authorized || authorized.instance !== live.instance || authorized.model !== live.model || authorized.seat !== live.seat)
        throw new Error("Council seat changed");
      input.checkBudget(writer.bot.id);
      const cap = input.cap();
      if ((cap?.tokens && (councilUsage.tokens === null || councilUsage.tokens >= cap.tokens)) ||
          (cap?.usd && (councilUsage.usd === null || councilUsage.usd.reaches(cap.usd)))) throw new RunBudgetReached("Council budget reached");
    };
    checkBudget();
    let reported = false;
    let answer: string;
    try {
      answer = await live.call.call(live.instance, prompt, {
        model: live.model, requireIsolatedText: true, signal, timeoutMs, beforeRequest: checkBudget,
        onUsage: usage => {
          reported = true;
          const { tokens, usd: cost } = measuredSpend(usage.model, live.instance.driverKind, usage, input.prices());
          const row = { botId: writer.bot.id, botName: writer.bot.name, threadId: input.threadId, usageId: randomUUID(),
            model: usage.model, instanceId: live.instance.instanceId, driverKind: live.instance.driverKind,
            input: usage.input ?? 0, output: usage.output ?? 0, cachedInput: usage.cachedInput,
            costUsd: usage.costUsd ?? null, trigger: input.trigger ?? { kind: "owner" as const } };
          councilUsage.tokens = councilUsage.tokens === null || tokens === null ? null : councilUsage.tokens + tokens;
          if (cost === null || (typeof cost === "number" && (!Number.isFinite(cost) || cost < 0))) councilUsage.usd = null;
          else councilUsage.usd?.add(cost);
          input.book(row, tokens !== null);
        },
      });
    } finally {
      if (!reported) {
        councilUsage.tokens = null;
        councilUsage.usd = null;
      }
    }
    checkStatus();
    const current = input.eligible(writer.bot.id);
    if (!current || current.instance !== live.instance || current.model !== live.model ||
        current.seat !== writer.seat) throw new Error("Council seat changed during this round");
    return answer;
  };
}

export async function invokeRoomCouncil(input: CouncilInput) {
  const readStatus = () => {
    const group = input.store.groupByThread(input.threadId);
    return group && kenRoomCheckpoint(input.store, group.id, input.threadId);
  };
  const board = input.question.board ? input.store.groupByThread(input.threadId) : undefined;
  const checkpoint = readStatus();
  const status = checkpoint?.facts(input.messageId);
  const checkStatus = () => {
    if (input.boardCurrent && !input.boardCurrent()) throw new Error("Council changed");
    if (!checkpoint || readStatus()?.revision !== checkpoint.revision) throw new Error("Task status changed");
  };
  const ownerBrief = input.question.twin ? input.twinAnswer?.() : undefined;
  if (input.question.twin && !ownerBrief) {
    input.store.appendMessage(input.threadId, { role: "bot", kind: "activity", replyToId: input.messageId,
      tool: { name: serverLine(input.language, "server.roomCouncil.shareTwin"), ok: false } });
    return;
  }
  const candidates: CouncilMember[] = [];
  const selected = input.question.board ? boardChair(input.members.filter(boardLeader), input.chairId) : undefined;
  const send = meteredCouncil(input, () => {
    checkStatus();
    if (ownerBrief && input.twinAnswer?.() !== ownerBrief) throw new Error("Shared Twin answer changed");
  });
  for (const member of input.members) {
    const writer = input.eligible(member.id);
    if (!writer) continue;
    const ceo = input.question.board && boardLeader(writer.bot);
    if (ceo && selected?.id !== member.id) continue;
    candidates.push({ id: member.id, model: writer.model, seat: writer.seat, ceo, task: !ceo && board?.kenBoardIds?.includes(member.id) ? board.kenBoardTasks?.[member.id] : undefined,
      ask: (prompt, signal) => send(writer, prompt, signal) });
  }

  for (const candidate of candidates) input.botIds.add(candidate.id);
  const cap = input.cap();
  await runCouncil({ ...input.question, boardCurrent: input.boardCurrent, serialize: input.sharedCap || !!(cap?.tokens || cap?.usd), status, ownerBrief, selectedCount: input.selectedCount, members: candidates, chairId: input.chairId, signal: input.signal, language: input.language,
    notice: body => { input.store.appendMessage(input.threadId, { role: "bot", kind: "activity", replyToId: input.messageId, tool: { name: body, ok: false } }); },
    post: (member, phase, body) => {
      checkStatus();
      const bot = input.eligible(member.id)?.bot;
      if (!bot) return;
      const label = serverLine(input.language, ({ answer: "server.roomCouncil.answer", critique: "server.roomCouncil.critique", summary: "server.roomCouncil.summary" } as const)[phase]);
      input.store.appendMessage(input.threadId, { role: "bot", kind: "text", from: { botId: bot.id, name: bot.name, color: bot.color },
        ...(input.question.board && phase === "summary" ? { kenDecision: ownerBrief ? "twin" as const : "board" as const } : {}),
        replyToId: input.messageId, text: `**${label} · ${member.seat} (${member.model})**\n\n${body}` });
    },
  }).finally(input.refreshUsage);
}
