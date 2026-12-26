import { createHash } from "node:crypto";
import { eligibleBusinessAccount, reportSources as sources, reportSchedule, reportFields as offerFields } from "../shared/business-offer.ts";
import type { ConnectorScopes } from "../shared/connector-scopes.ts";
import { supportsReadOnlyRoutine, type Routine } from "../shared/routines.ts";
import type { ConnectedServicesInventory } from "./composio.ts";
import { sanitizeInput, type RoutineInput } from "./routine-input.ts";

export interface BusinessOfferHost {
  inventory(): Promise<ConnectedServicesInventory>;
  bot(id: string): { driverKind?: string; composio?: boolean; connectorScopes?: ConnectorScopes } | undefined;
}

function offerKey(owner: string, bot: string, app: string, account: string, template: string): string {
  const data = JSON.stringify([owner, bot, app, account, template]);
  return "business-offer:" + createHash("sha256").update(data).digest("hex");
}

// Native clients get only eligible templates, never account identifiers or credentials.
export async function reportSuggestions(botId: string, owner: string, host?: BusinessOfferHost) {
  if (!host || !botId || !host.bot(botId)) return [];
  const inventory = await host.inventory();
  const bot = host.bot(botId);
  if (!inventory.complete || inventory.accountProof !== true || !bot || bot.composio === false || !supportsReadOnlyRoutine(bot.driverKind)) return [];
  return sources.flatMap(([app, source, templates]) => {
    const account = eligibleBusinessAccount(inventory.services[app], app, bot.connectorScopes);
    if (!account) return [];
    return templates.map(template => ({ source, template, key: offerKey(owner, botId, app, account, template) }));
  });
}

export async function checkBusinessOffer(input: unknown, owner: string, host?: BusinessOfferHost) {
  if (!input || typeof input !== "object" || Object.keys(input).some(key => !offerFields.has(key))) return;
  const raw = input as RoutineInput & { businessReport?: Routine["businessReport"]; businessOfferKey?: unknown };
  const report = raw.businessReport;
  if (!host || raw.enabled !== false || raw.schedule?.type !== "cron" || !report || ![1, 7, 30].includes(report.days) ||
    typeof raw.businessOfferKey !== "string" || typeof raw.botId !== "string" || raw.botId !== raw.botId.trim() ||
    typeof raw.name !== "string" || typeof raw.prompt !== "string" ||
    (raw.resultsThreadId != null && (typeof raw.resultsThreadId !== "string" || !raw.resultsThreadId.trim()))) return;
  const app = raw.access === "read-gmail" ? "gmail" : raw.access === "read-outlook" ? "outlook" :
    raw.access === "read-calendar" ? "googlecalendar" : undefined;
  if (!app || (app === "googlecalendar" ? report.template !== "meetings" :
    report.template !== "receivables" && report.template !== "invoices")) return;
  const normalized = sanitizeInput(raw, Date.now());
  const schedule = normalized.schedule;
  if (schedule.type !== "cron" || !reportSchedule(schedule.expression)) return;
  const offers = await reportSuggestions(normalized.botId, owner, host);
  const source = sources.find(([slug]) => slug === app)?.[1];
  if (!offers.some(item => item.key === raw.businessOfferKey && item.template === report.template && item.source === source)) return;
  const destination = raw.resultsThreadId?.trim();
  const businessReport: NonNullable<Routine["businessReport"]> = {
    template: report.template, days: report.days, ...(raw.resultsThreadId === null ? { newThread: true } : {}),
  };
  const matches = (routine: Routine) => routine.schedule.type === "cron" && routine.access === normalized.access &&
    routine.botId === normalized.botId && routine.schedule.expression === schedule.expression && routine.schedule.timeZone === schedule.timeZone &&
    (routine.resultsThreadId === destination || (businessReport.newThread === true && routine.businessReport?.newThread === true)) &&
    ((routine.businessReport?.template === report.template && routine.businessReport.days === report.days) ||
      (routine.name === normalized.name && routine.prompt === normalized.prompt));
  return { businessReport, matches };
}
