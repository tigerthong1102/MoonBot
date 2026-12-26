import { type ConnectorScopes } from "../../shared/connector-scopes";
import { eligibleBusinessAccount } from "../../shared/business-offer";
import { browserRecord } from "./browser-records";
import { businessTemplates, templateSources, type BusinessSource, type BusinessTemplate } from "./business-automations";
import type { ConnectorInventory } from "./connected-apps";
import { sha256Hex } from "./sha256";
import { t } from "./i18n";
import type { SessionState } from "./session";
import type { Routine } from "./routines";

const apps = { Gmail: "gmail", Outlook: "outlook", "Google Calendar": "googlecalendar" } as const;
const sources = Object.keys(apps) as BusinessSource[];

export interface BusinessOffer {
  template: BusinessTemplate;
  source: BusinessSource;
  key: string;
}

export function offerOwner(session: SessionState) {
  if (session.kind === "loopback" && !session.trust) return "local";
  if (session.kind === "session" && !session.team && !session.cloudGuest && session.scopes.includes("admin")) return session.id;
  return "";
}

export async function businessOffers(
  inventory: ConnectorInventory,
  owner: string,
  botId: string,
  scopes: ConnectorScopes | undefined,
  routines: readonly Pick<Routine, "botId" | "access" | "name" | "businessReport">[],
): Promise<BusinessOffer[]> {
  if (!inventory.authoritative || inventory.refused || !owner || !botId) return [];
  const offers: BusinessOffer[] = [];
  for (const source of sources) {
    const app = apps[source];
    const accountId = eligibleBusinessAccount(inventory.services[app], app, scopes);
    if (!accountId) continue;
    const access = app === "googlecalendar" ? "read-calendar" : `read-${app}`;
    for (const template of businessTemplates) {
      if (!(templateSources[template] as readonly string[]).includes(source)) continue;
      const name = t(`blueprint.${template}`);
      if (routines.some(item => item.botId === botId && item.access === access && (item.businessReport?.template === template || item.name === name))) continue;
      const digest = await sha256Hex(new TextEncoder().encode(JSON.stringify([owner, botId, app, accountId, template])));
      offers.push({ template, source, key: "business-offer:" + digest });
    }
  }
  return offers;
}

export async function pendingOffers(offers: BusinessOffer[]) {
  const pending = await Promise.all(offers.map(async offer =>
    await browserRecord("readonly", store => store.get(offer.key)) ? null : offer));
  return pending.filter(offer => offer !== null).slice(0, 5);
}

export function dismissOffer(offer: BusinessOffer) {
  return browserRecord("readwrite", store => store.put(true, offer.key));
}
