import { accountLimit, type ConnectorScopes } from "./connector-scopes.ts";

interface Service {
  connected: boolean;
  pending?: boolean;
  own?: boolean;
  accounts?: readonly { id: string; status: string }[];
}

export function eligibleBusinessAccount(service: Service | undefined, app: string, scopes?: ConnectorScopes) {
  if (!service?.connected || service.own || service.pending || (scopes && !scopes.apps[app])) return;
  const active = service.accounts?.filter(account => /^active$/i.test(account.status));
  const id = active?.length === 1 && active[0].id;
  const allowed = accountLimit(scopes, app);
  return id && (!allowed || allowed.includes(id)) ? id : undefined;
}

export const reportSources = [
  ["gmail", "Gmail", ["receivables", "invoices"]],
  ["outlook", "Outlook", ["receivables", "invoices"]],
  ["googlecalendar", "Google Calendar", ["meetings"]],
] as const;

export const reportFields = new Set([
  "fromBusinessOffer", "businessOfferKey", "businessReport", "botId", "name", "prompt",
  "enabled", "access", "schedule", "resultsThreadId",
]);

export function reportSchedule(expression: unknown) {
  return typeof expression === "string" && /^(?:[0-9]|[1-5][0-9]) (?:[0-9]|1[0-9]|2[0-3]) \* \* (?:\*|1-5|0,6)$/.test(expression);
}
