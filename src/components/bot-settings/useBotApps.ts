// Modified for StartupBot.
import { useEffect, useMemo, useState } from "react";

import { botAppScope } from "@/lib/bot-app-access";
import { t } from "@/lib/i18n";
import type { Bot } from "@/state/store";
import type { ConnectorScope } from "../../../shared/connector-scopes";
import { EMAIL_SLUG, type EmailStatus } from "../../../shared/email";
import { preloadConnectedApps, type ConnectorInventory } from "@/lib/connected-apps";
import type { ConnectorAccount } from "@/lib/connector-status";
import type { ToolkitCard } from "../ServiceIcon";
import { cardsBySlug, loadAppCards, onAppCatalog } from "@/lib/app-catalog-cache";
import { botMailPath, onBotMailChange, readMailState } from "./bot-mail-availability";

export { loadAppCards };

export interface BotApp {
  slug: string;
  label: string;
  blurb: string;
  card: Pick<ToolkitCard, "logo" | "domain" | "label">;
  scope: ConnectorScope | null;
  /** the app's connected accounts, when the inventory lists them */
  accounts?: ConnectorAccount[];
}

export interface BotApps {
  phase: "loading" | "ready" | "unknown";
  apps: BotApp[];
  connectedSlugs: string[];
  accounts?: Record<string, ConnectorAccount[]>;
}

function slugLabel(slug: string): string {
  return slug.charAt(0).toUpperCase() + slug.slice(1).replace(/[_-]+/g, " ");
}

/** Email is connected natively, not through the Composio inventory, so it brings its own card. */
export function emailAppCard(): Pick<ToolkitCard, "logo" | "domain" | "label"> & { blurb: string } {
  return { logo: null, domain: null, label: t("email.title"), blurb: t("email.description") };
}

type AppAccess = Pick<Bot, "composio" | "connectorScopes" | "connectorTools"> & { id?: string };

/** Where there is no bot: every app's access is off, so it lists none. */
export const NO_APP_ACCESS: AppAccess = { composio: false };

export function botAppsFrom(
  bot: AppAccess,
  inventory: ConnectorInventory | null,
  cards: ReadonlyMap<string, ToolkitCard>,
  email: Pick<EmailStatus, "state"> | null = null,
): BotApps {
  if (!inventory) return { phase: "loading", apps: [], connectedSlugs: [] };
  if (!inventory.authoritative) return { phase: "unknown", apps: [], connectedSlugs: [] };
  const connectedSlugs = Object.entries(inventory.services)
    .filter(([, status]) => status.connected)
    .map(([slug]) => slug);
  if (email?.state === "connected" && !connectedSlugs.includes(EMAIL_SLUG)) connectedSlugs.push(EMAIL_SLUG);
  connectedSlugs.sort((a, b) => a.localeCompare(b));
  const apps = connectedSlugs.map((slug) => {
    if (slug === EMAIL_SLUG && email?.state === "connected") {
      const { blurb, ...card } = emailAppCard();
      return { slug, label: card.label, blurb, card, scope: botAppScope(bot, slug) };
    }
    const card = cards.get(slug);
    const label = card?.label ?? slugLabel(slug);
    return {
      slug,
      label,
      blurb: card?.blurb ?? "",
      card: { logo: card?.logo ?? null, domain: card?.domain ?? null, label },
      scope: botAppScope(bot, slug),
      accounts: inventory.services[slug]?.accounts ?? [],
    };
  });
  const accounts = Object.fromEntries(Object.entries(inventory.services)
    .filter(([, service]) => service.accounts?.length)
    .map(([slug, service]) => [slug, service.accounts!]));
  return { phase: "ready", apps, connectedSlugs, ...(Object.keys(accounts).length ? { accounts } : {}) };
}

/** The apps plus whether this lookup's inventory, app catalog and Email requests have answered (or failed); the values alone
 * can't tell pending from failed, and an inventory kept from an earlier lookup is not this lookup's answer. */
export interface BotAppsState extends BotApps {
  inventorySettled: boolean;
  cardsSettled: boolean;
  emailSettled: boolean;
}

/** `load` false skips the requests until it turns true (the settings search loads apps only once someone searches). */
export function useBotApps(bot: AppAccess, load = true): BotAppsState {
  const [inventory, setInventory] = useState<ConnectorInventory | null>(null);
  const [cards, setCards] = useState<ReadonlyMap<string, ToolkitCard>>(() => new Map());
  const mailPath = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" ? null : botMailPath(bot.id);
  const [mail, setMail] = useState<{ path: string; result: Pick<EmailStatus, "state"> | null }>();
  const emailSettled = mailPath === null || mail?.path === mailPath;
  const email = mail?.path === mailPath ? mail.result : null;
  const [inventorySettled, setInventorySettled] = useState(false);
  const [cardsSettled, setCardsSettled] = useState(false);

  useEffect(() => {
    if (!load) return;
    let cancelled = false;
    setInventorySettled(false);
    setCardsSettled(false);
    void preloadConnectedApps().then((result) => {
      if (cancelled) return;
      setInventory(result);
      setInventorySettled(true);
    });
    void loadAppCards().then((result) => {
      if (cancelled) return;
      setCards(result);
      setCardsSettled(true);
    });
    const stopCatalog = onAppCatalog((catalog) => setCards(cardsBySlug(catalog)));
    return () => {
      cancelled = true;
      stopCatalog();
    };
  }, [load]);

  useEffect(() => {
    if (!load || !mailPath) return;
    let current: AbortController | undefined;
    const refresh = () => {
      current?.abort();
      current = new AbortController();
      const { signal } = current;
      setMail(undefined);
      void readMailState(mailPath, signal).then(result => {
        if (!signal.aborted) setMail({ path: mailPath, result });
      }).catch(() => {
        if (!signal.aborted) setMail({ path: mailPath, result: null });
      });
    };
    refresh();
    const stop = onBotMailChange(id => { if (id === bot.id) refresh(); });
    return () => { current?.abort(); stop(); };
  }, [load, mailPath, bot.id]);

  // An incomplete list must not turn implicit access into an explicit grant list missing Email.
  const apps = useMemo<BotApps>(() => {
    if (mailPath && mailPath !== "/api/email" && !email) {
      return { phase: emailSettled ? "unknown" : "loading", apps: [], connectedSlugs: [] };
    }
    return botAppsFrom(bot, inventory, cards, email);
  }, [bot, inventory, cards, email, emailSettled, mailPath]);
  return { ...apps, inventorySettled, cardsSettled, emailSettled };
}
