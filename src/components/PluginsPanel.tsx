// Modified for StartupBot.
import { ActionIcon } from "@/components/ActionIcon";
import { Fragment, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, RefreshCw, Search, Server, TriangleAlert, X } from "lucide-react";
import { api, type Bot, type InstanceInfo } from "@/state/store";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { cn } from "@/lib/cn";
import { connectorLinkTarget } from "@/lib/business-link";
import { glassPopupFrameStyle } from "@/lib/glass-popup";
import { activeLocale, intlLocale, t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { readCachedInventory } from "@/lib/connected-apps-cache";
import { canResumeFirstLink, displayLinks, unlinked, useFirstLinkRecovery, useLinkExpiry, verifyUnlinked, withoutService } from "@/lib/connector-first-link";
import { connectorStatusMemory, forgetConnectedApps, ownAppsPossible, preloadConnectedApps, rememberConnectorStatus } from "@/lib/connected-apps";
import { reserveConnectionPage, reusableConnectionUrl } from "@/lib/connector-oauth";
import { mcpSignInLink } from "@/lib/mcp-sign-in";
import { connectorPollEnd } from "@/lib/connector-poll";
import { useConnectorSession, type ConnectionPage } from "./use-connector-session";
import { managedConnectorUnavailableReason } from "../../shared/connector-availability";
import { isConnectorToolGrantShape } from "@/lib/connector-grants";
import {
  accountAliasTaken, connectedInventoryCopy, connectorSetupNotice, hasActiveConnection, requiresAccountAlias,
  type ConnectorAccount, type ConnectorInventoryPhase, type ConnectorStatus,
} from "@/lib/connector-status";
import { SidebarPopoverMenu } from "./SidebarPopoverMenu";
import { appCategoryLabel, CATEGORY_SECTION_SIZE, catalogSections, connectorDescription, inCategory, listedConnection, rankCategories, withConnectedCards } from "@/lib/app-catalog";
import { McpServersPanel } from "./McpServersPanel";
import { ComposioDashboardBanner } from "./ComposioDashboardBanner";
import { composioAppName } from "./keys/ComposioUsers";
import { HOSTED_MCP_APPS, mcpServerConnected, ownMcpServer, type HostedApp, type HostedConnections } from "@/lib/hosted-mcp-apps";
import { isRemoteMcpListing, type McpServerListing } from "./mcp-draft";
import { useSuggestedApps } from "@/lib/app-suggestions";
import { matchesCatalogSearch } from "../../shared/app-suggestions";
import { EmailCard } from "./EmailCard";
import { PostizCard } from "./PostizCard";
import { POSTIZ_CATALOG_CARD, POSTIZ_SEARCH } from "@/lib/postiz";
import { X_CARD_SEARCH, XCard } from "./XCard";
import { GITHUB_CARD_CATEGORIES, GITHUB_CARD_SEARCH, GithubAppCard } from "./github/GithubAppCard";
import { useGithubConnected, useGithubShown } from "@/lib/github-sign-in";
import { mergeCompleteConnectorStatus, mergeCurrentConnectorStatus, onlyLatestConnectorResponses } from "@/lib/connector-status-merge";
import { openBotSettings } from "./bot-panel/panel-link";
import { openKeySettings } from "./keys/key-focus";
import { lacksAdminScope } from "@/lib/admin-scope";
import { LocalPluginPanels } from "./LocalPluginPanels"; import { SavedKeysReset } from "./SavedKeysReset";
import { botAppScope } from "@/lib/bot-app-access";
import { AppGrantPrompt, botsForApps, useAppGrants } from "./AppGrantPrompt";
import { ConfirmDialog } from "./ConfirmDialog";
import { ServiceIcon, type ToolkitCard } from "./ServiceIcon"; import { AppsSection } from "./AppsSection";
import { AppTile, tileStanding, useTileActions, type ConnectWhom } from "./AppTile";
import { useAppTileWindow } from "./app-tile-window";
import { appCatalogMemory, loadAppCatalog, onAppCatalog, type AppCatalog, type CatalogPagination, type ConnectorSetup } from "@/lib/app-catalog-cache";
export { ServiceIcon, type ToolkitCard } from "./ServiceIcon";

export { preloadConnectedApps, type ConnectorInventory } from "@/lib/connected-apps";

const connectedOnlyCard = (slug: string): ToolkitCard => ({ slug, label: composioAppName(slug), blurb: "", logo: null, domain: null });

export function disconnectAccountConfirmation(service: string, account: { id: string; alias?: string }) {
  const identity = account.alias ? `“${account.alias}” (${account.id})` : `“${account.id}”`;
  return t("connectors.disconnectConfirm", { identity, service });
}

export function botsWithLimitedServiceTools(bots: Bot[], instances: InstanceInfo[], slug: string): Bot[] {
  return bots.filter((bot) => {
    if (bot.hidden || bot.composio === false) return false;
    if (!instances.find((instance) => instance.instanceId === bot.modelSelection.instanceId)
      ?.capabilities?.composioMcp) return false;
    const record: unknown = bot.connectorTools;
    if (!record || typeof record !== "object" || Array.isArray(record)) return false;
    const grant = (record as Record<string, unknown>)[slug];
    if (grant === undefined) return true;
    return !isConnectorToolGrantShape(grant) || grant.tools !== "*";
  });
}

/** Whether a hosted app's card shows: it matches the search, and the filter is All, or Connected and it isn't known to be
 * disconnected (unknown while its servers load). */
export function hostedShown(app: HostedApp, search: string, filter: AppsFilter, connected: HostedConnections | null): boolean {
  const matches = !search || `${app.label} ${app.keywords} ${t(app.description)}`.toLowerCase().includes(search.toLowerCase().trim());
  return matches && (filter === "all" || (filter === "connected" && connected?.[app.id] !== false));
}

export type { CatalogPagination, ConnectorSetup } from "@/lib/app-catalog-cache";

export { connectorSetupNotice } from "@/lib/connector-status";

export type AppsFilter = "all" | "connected" | "mcp";

export const APPS_PREVIEW_COUNT = 48;

export { USED_BY_AVATAR_SIZE } from "./AppTile";

const NO_BOTS: readonly Bot[] = [];
/** A config frame brings the policy as a new object each time; the tiles get the one they have while it says the same. */
const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function botsUsingService(bots: Bot[], instances: InstanceInfo[], slug: string): Bot[] {
  return botsForApps(bots, instances).filter((bot) => botAppScope(bot, slug) !== null);
}

import { preferZalo } from "@/lib/zalo-market";
import { useBusinessApps } from "./BusinessApps";
import { ZaloAppCard, matchesZalo } from "./ZaloAppCard";
import { BrowserConnections } from "./BrowserConnections";
const web = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1";
export function PluginsPanel() {
  const surface = useStoreSelector((state) => web ? "apps" : state.pluginsSurface);
  const bots = useStoreSelector((state) => state.bots);
  const instances = useStoreSelector((state) => state.instances);
  const policy = useStoreSelector((state) => state.config?.managedPolicy, sameJson);
  const allowZalo = useStoreSelector(s => !s.config?.team && (web || (!s.config?.cloudHome && globalThis.window?.ogb?.remoteClient?.active === false)));
  const teamName = useStoreSelector((state) => state.config?.team?.name ?? null);
  const forYou = useStoreSelector((state) => Boolean(state.config?.composio?.personal && !state.config.composio.personal.held && !state.config.composio.personal.choose));
  const dispatch = useStoreDispatch();
  const accountButton = useRef<HTMLButtonElement>(null);
  const requestedApp = useRef<string | null>(null);
  const remoteClient = window.ogb?.remoteClient?.active === true;
  const dialogRef = useRef<HTMLDivElement>(null);
  const connectedFilter = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const pluginsSearch = useStoreSelector(s => s.pluginsSearch);
  const linked = web ? connectorLinkTarget(pluginsSearch ?? "") : undefined;
  const webEmail = useStoreSelector(s => linked && s.config?.profile?.email);
  const [cards, setCards] = useState<ToolkitCard[] | null>(() => linked ? null : appCatalogMemory()?.cards ?? null);
  const [source, setSource] = useState<"api" | "curated">(() => appCatalogMemory()?.source ?? "curated");
  const [pagination, setPagination] = useState<CatalogPagination | null>(() => appCatalogMemory()?.pagination ?? null);
  const [configured, setConfigured] = useState(() => appCatalogMemory()?.configured ?? false);
  const [mode, setMode] = useState<AppCatalog["mode"]>(() => appCatalogMemory()?.mode ?? "unavailable");
  const [setup, setSetup] = useState<ConnectorSetup | undefined>(() => appCatalogMemory()?.setup);
  const [inventory, setInventory] = useState<Record<string, ConnectorStatus>>(
    () => linked ? {} : connectorStatusMemory()?.services ?? readCachedInventory()?.services ?? {},
  );
  const [inventoryTrust, setInventoryTrust] = useState<"current" | "stale" | "legacy">(
    connectorStatusMemory()?.authoritative === false ? "stale" : "current",
  );
  const stale = inventoryTrust !== "current";
  const [pendingUrls, setPendingUrls] = useState<Record<string, ConnectionPage>>({});
  const status = useMemo(() => displayLinks(inventory, pendingUrls, web), [inventory, pendingUrls]);
  const [aliasSlug, setAliasSlug] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState("");
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [inventoryPhase, setInventoryPhase] = useState<ConnectorInventoryPhase>(
    linked || connectorStatusMemory() === null ? "loading" : "ready",
  );
  const [error, setError] = useState<string | { key: LocaleKey } | null>(null);
  const [typed, setSearch] = useState(linked?.label ?? (web && pluginsSearch?.startsWith("@") ? "" : pluginsSearch ?? ""));
  const [tab, setTab] = useState<"marketplace" | "connected">("marketplace");
  const [showAllApps, setShowAllApps] = useState(false);
  const [hostedConnected, setHostedConnected] = useState<HostedConnections | null>(null);
  const [cardsRefresh, setCardsRefresh] = useState(0);
  const [category, setCategory] = useState<string | null>(null);
  // Appended after the older state so tests that seed state by call order keep their indices.
  const [xConnected, setXConnected] = useState<boolean | null>(null);
  const [postizConnected, setPostizConnected] = useState<boolean | null>(null);
  const [emailConnected, setEmailConnected] = useState<boolean | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServerListing[]>([]);
  const githubSignedIn = useGithubConnected(); const githubShown = useGithubShown();

  const disconnectingRef = useRef<{ slug: string; label: string; account: ConnectorAccount } | null>(null);
  const { epoch, opening, pausedSignIns, reconnecting, startPolling, stopPolling, switched, reset } = useConnectorSession(onSwitched);
  const statusGenerations = useRef(new Map<string, number>());
  const latestStatusRequests = useRef(new Map<string, number>());
  const inventoryRequest = useRef(0);
  const listedServices = useRef<Record<string, ConnectorStatus>>({});

  useLinkExpiry(pendingUrls, setPendingUrls);
  useFirstLinkRecovery(
    !web && inventoryTrust === "legacy" && inventoryPhase === "ready" && !refreshing && configured,
    inventory, listedServices, pendingUrls, inventoryRequest, statusGenerations, setInventory,
  );

  const forgetSettledUrls = (services: Record<string, ConnectorStatus>, requestGenerations: ReadonlyMap<string, number>) => {
    setPendingUrls(current => {
      let next = current;
      for (const [slug, page] of Object.entries(current)) {
        const state = services[slug];
        if (!state || (statusGenerations.current.get(slug) ?? 0) !== (requestGenerations.get(slug) ?? 0)) continue;
        const settled = web ? connectorPollEnd(page.before, state, 0) :
          (state.connected && !state.pending) || /^(expired|failed)$/i.test(state.status ?? "");
        if (!settled) continue;
        next = withoutService(next, slug);
      }
      return next;
    });
  };
  const refreshStatus = useCallback((slugs: string[]): Promise<Record<string, ConnectorStatus>> => {
    if (!slugs.length) return Promise.resolve({});
    const account = epoch.current;
    const requestGenerations = new Map(slugs.map((slug) => [slug, statusGenerations.current.get(slug) ?? 0]));
    const requestIds = new Map(slugs.map((slug) => {
      const requestId = (latestStatusRequests.current.get(slug) ?? 0) + 1;
      latestStatusRequests.current.set(slug, requestId);
      return [slug, requestId];
    }));
    return api(`/api/connectors?services=${slugs.join(",")}`)
      .then((r) => {
        if (epoch.current !== account) return {};
        const services = onlyLatestConnectorResponses(
          r.services ?? {},
          latestStatusRequests.current,
          requestIds,
        );
        // A one-service poll must not erase other apps' state, and a request older than Connect must not erase the
        // newer INITIATED state.
        setInventory((current) => mergeCurrentConnectorStatus(
          current,
          services,
          statusGenerations.current,
          requestGenerations,
        ));
        forgetSettledUrls(services, requestGenerations);
        return services;
      })
      .catch(() => ({}));
  }, []);

  const loadConnectionInventory = useCallback((force = false): Promise<Record<string, ConnectorStatus>> => {
    const request = ++inventoryRequest.current;
    const cached = connectorStatusMemory();
    if (!cached) setInventoryPhase("loading");
    setError(null);
    const requestGenerations = new Map(statusGenerations.current);
    setRefreshing(true);
    return (web ? preloadConnectedApps(true, false, true) : preloadConnectedApps(force || cached?.authoritative === false))
      .then(({ services, authoritative, refused, verifyFirstConnection }) => {
        if (request !== inventoryRequest.current) return {};
        listedServices.current = services;
        setInventoryTrust(!web && verifyFirstConnection ? "legacy" : !authoritative || (web && refused) ? "stale" : "current");
        if (refused) setError({ key: "connectors.adminOnly" });
        setInventory((current) => mergeCompleteConnectorStatus(
          current,
          services,
          statusGenerations.current,
          requestGenerations,
          authoritative,
        ));
        forgetSettledUrls(services, requestGenerations);
        setInventoryPhase("ready");
        return services;
      })
      .catch((cause) => {
        if (request !== inventoryRequest.current) return {};
        setInventoryTrust("stale");
        setInventoryPhase("error");
        setError(cause instanceof Error ? cause.message : String(cause));
        return {};
      })
      .finally(() => { if (request === inventoryRequest.current) setRefreshing(false); });
  }, []);

  const appGrants = useAppGrants({ status, emailConnected, inventoryReady: inventoryPhase === "ready" && !stale });
  function onSwitched() {
    appGrants.reset();
    setDisconnecting(null);
    setBusySlug(null);
    setAliasDraft("");
    setAliasSlug(null);
    setPendingUrls({});
    setInventory({});
    forgetConnectedApps();
    void loadConnectionInventory(true);
  }

  const inventoryEpoch = epoch.current;
  useEffect(() => {
    if (inventoryPhase !== "ready" || inventoryEpoch !== epoch.current) return;
    rememberConnectorStatus(inventory, !stale);
  }, [inventoryPhase, stale, inventory, inventoryEpoch]);

  useEffect(() => {
    let alive = true;
    void loadConnectionInventory();
    const stop = onAppCatalog((r) => {
      setCards(r.cards);
      setSource(r.source);
      setPagination(r.pagination);
      setConfigured(r.configured);
      setMode(r.mode);
      setSetup(r.setup);
    });
    loadAppCatalog().catch((e) => {
      if (!alive) return;
      setCards((current) => current ?? []);
      if (!linked || lacksAdminScope(e)) setError(lacksAdminScope(e) ? { key: "connectors.adminOnly" } : e.message);
    });
    return () => {
      alive = false;
      stop();
    };
  }, [loadConnectionInventory, linked]);

  useEffect(() => {
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const focusable = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.getClientRects().length > 0);

    const controls = focusable();
    (controls.find((element) => element.matches("input")) ?? controls[0] ?? dialog)?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (disconnectingRef.current || event.defaultPrevented ||
          (event.target as Element | null)?.closest?.('[aria-labelledby="zalo-connect-title"],[data-zalo-shop]')) return;
      if (event.key === "Escape") {
        event.preventDefault();
        dispatch({ type: "togglePlugins", open: false });
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const items = focusable();
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = items[0];
      const last = items.at(-1)!;
      if (!items.some((element) => element === document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      returnFocus?.focus();
    };
  }, [dispatch]);

  const { suggestions, picking, pick } = useSuggestedApps(!web && cards !== null && configured && inventoryPhase === "ready", `${cardsRefresh}:${Object.keys(status).filter((slug) => status[slug]?.connected).sort().join()}`);
  const [disconnecting, setDisconnecting] = useState<{ slug: string; label: string; account: ConnectorAccount } | null>(null); disconnectingRef.current = disconnecting;
  const [whom, setWhom] = useState<ConnectWhom>("me");

  const openConnectUrl = async (url: string) => {
    if (opening.current) return;
    const launch = reserveConnectionPage();
    opening.current = launch;
    try {
      if (!await launch.open(url) && opening.current === launch) {
        setError({ key: "connectors.popupBlockedContinue" });
      }
    } finally {
      launch.cancel();
      if (opening.current === launch) opening.current = null;
    }
  };

  const poll = (slug: string, page: ConnectionPage) => startPolling(slug, page, async () => (await refreshStatus([slug]))[slug]);

  useEffect(() => {
    if (stale || inventoryPhase !== "ready") return;
    for (const [slug, paused] of pausedSignIns.current) {
      if (busySlug === slug) continue;
      pausedSignIns.current.delete(slug);
      const page = pendingUrls[slug];
      if (page === paused && reusableConnectionUrl(page) && !connectorPollEnd(page.before, inventory[slug], 0)) {
        poll(slug, { ...page, grant: undefined });
      }
    }
  }, [inventoryPhase, inventory, stale, pendingUrls, busySlug]);

  /** A first connection from this app's open form, on a Team Cloud where it can be the admin's own: who it is for. */
  const whomFor = (slug: string) => teamName !== null && ownAppsPossible() && aliasSlug === slug && !hasActiveConnection(status[slug]) && !status[slug]?.accounts?.length;
  const firstLink = (slug: string) => inventoryTrust === "legacy" && !refreshing && !pendingUrls[slug] && (!status[slug] || unlinked(status[slug]));
  const connect = async (slug: string, alias?: string, replacing?: ConnectorAccount) => {
    if (busySlug || opening.current || (!web && (!configured || inventoryPhase !== "ready"))) return;
    if (!web && stale && (replacing || !firstLink(slug))) return;
    const launch = reserveConnectionPage();
    opening.current = launch;
    stopPolling(slug);
    statusGenerations.current.set(slug, (statusGenerations.current.get(slug) ?? 0) + 1);
    setBusySlug(slug);
    setError(null);
    if (replacing) reconnecting.current.add(slug);
    const firstConnection = !reconnecting.current.has(slug) && !hasActiveConnection(status[slug]);
    try {
      const verifiedFirst = !web && stale;
      if (verifiedFirst) {
        const request = inventoryRequest.current;
        const allowed = await verifyUnlinked(slug);
        if (opening.current !== launch || request !== inventoryRequest.current) return;
        if (!allowed) {
          void loadConnectionInventory(true);
          setError({ key: "connectors.empty.errorTitle" });
          return;
        }
      }
      const grant = !web && firstConnection && alias && appGrants.bots.length
        ? await appGrants.prepareGrant(slug, appName(slug), mode === "self-hosted") : undefined;
      if (opening.current !== launch) return;
      const createdAt = Date.now();
      if (replacing && !web) await api(`/api/connectors/${slug}/accounts/${encodeURIComponent(replacing.id)}`, { method: "DELETE" });
      if (opening.current !== launch) return;
      if (whomFor(slug)) await api("/api/team/connection-scopes", { method: "PUT", body: JSON.stringify({ kind: "app", id: slug, scope: whom === "me" ? "person" : "team" }) });
      if (opening.current !== launch) return;
      const request: RequestInit = { method: "POST" };
      if (alias) request.body = JSON.stringify({ alias });
      const result = await api(`/api/connectors/${slug}/authorize`, request);
      if (opening.current !== launch) return;
      const url = mcpSignInLink(typeof result.url === "string" ? result.url : null);
      if (!url) throw new Error(t("connectors.invalidAuthorizationUrl"));
      const page = { url, createdAt, before: status[slug], verifiedFirst, alias, grant };
      setPendingUrls((current) => ({ ...current, [slug]: page }));
      if (!web && !verifiedFirst) setInventory((current) => ({
        ...current,
        [slug]: {
          ...current[slug],
          connected: current[slug]?.connected ?? false,
          pending: true,
          status: "INITIATED",
        },
      }));
      setAliasSlug(null);
      setAliasDraft("");
      poll(slug, page);
      if (!await launch.open(url) && opening.current === launch) {
        setError({ key: "connectors.popupBlockedContinue" });
      }
    } catch (e) {
      if (opening.current !== launch) return;
      const message = e instanceof Error ? e.message : String(e);
      if (requiresAccountAlias(message)) {
        setAliasSlug(slug);
        setAliasDraft("");
        setError({ key: "connectors.aliasNeeded" });
        void refreshStatus([slug]);
      } else {
        setError(accountAliasTaken(message) ? { key: "connectors.aliasTaken" } : message);
      }
    } finally {
      launch.cancel();
      if (opening.current === launch) {
        opening.current = null;
        setBusySlug(null);
      }
    }
  };

  const disconnectAccount = async (slug: string, accountId: string) => {
    const account = epoch.current;
    const page = pendingUrls[slug];
    const keepSignIn = page?.before?.accounts?.some(account => account.id === accountId);
    setBusySlug(slug);
    const invalidate = () => statusGenerations.current.set(slug, (statusGenerations.current.get(slug) ?? 0) + 1);
    stopPolling(slug);
    invalidate();
    if (keepSignIn && page) pausedSignIns.current.set(slug, page);
    if (web) {
      inventoryRequest.current++;
      setRefreshing(false);
      setError(null);
      if (!keepSignIn) setPendingUrls(current => withoutService(current, slug));
      setInventoryPhase("loading");
      rememberConnectorStatus(withoutService(inventory, slug), false);
      setInventory(current => withoutService(current, slug));
    }
    try {
      await api(`/api/connectors/${slug}/accounts/${encodeURIComponent(accountId)}`, { method: "DELETE" });
      if (epoch.current !== account) return;
      invalidate();
      if (!web && page && !keepSignIn) {
        setPendingUrls(current => current[slug] === page ? withoutService(current, slug) : current);
      }
      const updated = (await refreshStatus([slug]))[slug];
      if (web) {
        if (!Array.isArray(updated?.accounts) || updated.accounts.some(a => a.id === accountId)) throw Error("Removal unconfirmed");
        setInventoryPhase("ready");
      }
    } catch (cause) {
      if (epoch.current !== account) return;
      if (web) {
        setInventoryPhase("error");
        setInventory(current => withoutService(current, slug));
      } else {
        setError(cause instanceof Error ? cause.message : String(cause));
        invalidate();
        const row = (await refreshStatus([slug]))[slug];
        if (page && row && unlinked(row)) setPendingUrls(current => current[slug] === page ? withoutService(current, slug) : current);
      }
    } finally {
      if (epoch.current === account) setBusySlug(null);
    }
  };

  const search = useDeferredValue(typed);
  const selected = linked?.slug;
  const unavailable = (web && inventoryPhase === "error") || (selected && (stale || (cards !== null && !cards.some(card => card.slug === selected))));
  const reloadCatalog = () => void loadAppCatalog().catch(e => {
    if (selected) setCards([]);
    if (lacksAdminScope(e)) setError({ key: "connectors.adminOnly" });
    else if (!selected) setError(current => typeof current === "object" && current?.key === "connectors.adminOnly" ? current : e.message);
  });
  const stalePopup = typeof error === "object" && error?.key === "connectors.popupBlockedContinue"
    && (selected ? !pendingUrls[selected] : !Object.keys(pendingUrls).length);
  const shownCards = useMemo(() => cards ? withConnectedCards(cards, status, connectedOnlyCard) : null, [cards, status]);
  const matching = useMemo(() => (shownCards ?? []).filter((c) => (!managedConnectorUnavailableReason(mode, c.slug) || listedConnection(status[c.slug]))
    && (selected ? c.slug === selected : matchesCatalogSearch(`${c.label} ${c.slug} ${connectorDescription(c)} ${(c.categories ?? []).join(" ")}`, search))), [shownCards, mode, status, search, selected]);
  const isConnected = useCallback((slug: string) => listedConnection(status[slug]), [status]);
  const filter: AppsFilter = surface === "mcp" ? "mcp" : tab === "connected" ? "connected" : "all";
  const searching = search.trim().length > 0;
  /** A search covers the whole catalog, whichever view it was typed in. */
  const listing: AppsFilter = searching && filter === "connected" ? "all" : filter;
  const shownHosted = new Set(HOSTED_MCP_APPS.filter((app) => hostedShown(app, search, listing, hostedConnected)).map((app) => app.id));
  const showEmail = (!search || `email mail imap smtp mailbox ${t("email.description")}`.toLowerCase().includes(search.toLowerCase().trim())) && (listing === "all" || (listing === "connected" && emailConnected !== false));
  const showX = (!search || `${X_CARD_SEARCH} ${t("apps.x.description")}`.toLowerCase().includes(search.toLowerCase().trim())) && (listing === "all" || (listing === "connected" && xConnected !== false));
  const showGithub = !web && githubShown && (!search || `${GITHUB_CARD_SEARCH} ${t("githubSignIn.pitch")}`.toLowerCase().includes(search.toLowerCase().trim())) && (listing === "all" || (listing === "connected" && githubSignedIn === true));
  const showPostiz = (!search || `${POSTIZ_SEARCH} ${t("postiz.description")}`.toLowerCase().includes(search.toLowerCase().trim())) && (listing === "all" || (listing === "connected" && postizConnected !== false));
  const activeApp = useCallback((slug: string) => hasActiveConnection(status[slug]), [status]);
  const signedOut = useMemo(() => listing === "connected" ? matching.filter((card) => isConnected(card.slug) && !activeApp(card.slug)) : [], [listing, matching, isConnected, activeApp]);
  const visible = useMemo(() => (listing === "connected" ? matching.filter((card) => activeApp(card.slug)) : matching)
    .map((card, index) => ({ card, index }))
    .sort((a, b) => Number(isConnected(b.card.slug)) - Number(isConnected(a.card.slug)) || a.index - b.index)
    .map(({ card }) => card), [listing, matching, isConnected, activeApp]);
  const connectedHosted = HOSTED_MCP_APPS.filter((app) => hostedConnected?.[app.id]);
  const ownServers = mcpServers.filter((server) => ownMcpServer(server));
  const ownServerShown = (server: McpServerListing) => matchesCatalogSearch(`${server.name} ${isRemoteMcpListing(server) ? server.url : [server.command, ...server.args].join(" ")}`, search);
  const business = useBusinessApps({
    refreshKey: cardsRefresh,
    web, search, category: searching ? null : category, connected: listing === "connected", initial: pluginsSearch,
    enabled: !selected && allowZalo && !remoteClient && filter !== "mcp" && !(typeof error === "object" && error?.key === "connectors.adminOnly"),
  });
  const connectedCount = business.count + Object.values(status).filter(hasActiveConnection).length + connectedHosted.length + ownServers.filter(mcpServerConnected).length + Number(emailConnected === true) + Number(githubSignedIn === true) + Number(xConnected === true) + Number(postizConnected === true);
  const close = () => dispatch({ type: "togglePlugins", open: false });
  const appName = (slug: string) => cards?.find((card) => card.slug === slug)?.label ?? composioAppName(slug);
  const setupNotice = !web && connectorSetupNotice({ configured, stale, setup, remoteClient });
  const serviceUnavailable = !web && cards !== null && !configured && !stale && setup !== "needs-setup";
  const connectedPhase = (serviceUnavailable || stale) && inventoryPhase === "ready" ? "error" : inventoryPhase;
  const connectedEmptyCopy = connectedInventoryCopy(connectedPhase);
  const refreshConnections = () => {
    setCardsRefresh(value => value + 1);
    void loadConnectionInventory(true);
    reloadCatalog();
  };
  const chooseFilter = (next: AppsFilter) => {
    setCategory(null);
    if (next === "mcp") {
      dispatch({ type: "togglePlugins", open: true, surface: "mcp" });
      return;
    }
    setTab(next === "connected" ? "connected" : "marketplace");
    if (surface !== "apps") dispatch({ type: "togglePlugins", open: true, surface: "apps" });
  };

  const ranked = useMemo(() => web ? rankCategories(cards ?? []) : rankCategories([...(cards ?? []), POSTIZ_CATALOG_CARD], undefined, POSTIZ_CATALOG_CARD.categories), [cards]);
  const moreCategories = ranked.more;
  const categoryInMore = category !== null && moreCategories.includes(category);
  const inCategoryView = filter === "all" && category !== null && !searching;
  const showZalo = !selected && allowZalo && !remoteClient && listing === "all" && matchesZalo(search, inCategoryView ? category : null)
    && !(typeof error === "object" && error?.key === "connectors.adminOnly");
  const directZalo = showZalo && ((!configured && !searching) || (preferZalo() && filter === "all"));
  const zaloSearch = showZalo && searching && search.toLowerCase().includes("zalo");
  const postizHere = showPostiz && (!inCategoryView || inCategory(POSTIZ_CATALOG_CARD, category));
  const githubHere = showGithub && (!inCategoryView || inCategory({ slug: "github", categories: GITHUB_CARD_CATEGORIES }, category));
  const nativeCardsShown = !web && ((!inCategoryView && (shownHosted.size > 0 || showEmail || showX)) || postizHere || githubHere || (filter === "connected" && ownServers.some((server) => server.enabled && ownServerShown(server))));
  const categoryCards = useMemo(() => inCategoryView ? visible.filter((card) => inCategory(card, category)) : visible, [inCategoryView, visible, category]);
  const sectioned = filter === "all" && !searching && category === null;
  const sections = useMemo(() => sectioned ? catalogSections(visible, activeApp, ranked.inline) : [], [sectioned, visible, activeApp, ranked]);
  const allSection = sections.find((section) => section.kind === "all");
  /** In the sectioned view the GitHub sign-in row sits just before the GitHub app's tile, in that tile's section. */
  const githubBeside = (section: (typeof sections)[number]) => showGithub && section.kind !== "all" && (section.kind === "category" || githubSignedIn === true)
    && section.cards.slice(0, CATEGORY_SECTION_SIZE).some((card) => card.slug === "github");
  const githubSectioned = sections.some(githubBeside);
  const allCards = sectioned ? allSection?.cards ?? [] : categoryCards;
  const allCapped = sectioned && !showAllApps && allCards.length > APPS_PREVIEW_COUNT;
  const allShown = allCapped ? allCards.slice(0, APPS_PREVIEW_COUNT) : allCards;
  const emptyGrid = cards !== null && allShown.length === 0 && !showZalo && !business.visible && !nativeCardsShown && sections.length <= 1;
  const emptyConnections = emptyGrid && listing === "connected";
  const setupLink = serviceUnavailable && !remoteClient && filter !== "mcp" && !zaloSearch && (
    <button type="button" className="ms-1 font-medium text-ink underline underline-offset-2 touch:min-h-[44px]"
      onClick={() => { close(); dispatch(openKeySettings("composio")); }} title={t("connectors.openSettings")}><ActionIcon label={t("connectors.openSettings")} name="Settings" /></button>
  );
  const connectedCards = useMemo(() => (cards ?? []).filter((card) => hasActiveConnection(status[card.slug])), [cards, status]);
  const botLists = useMemo(() => {
    const cached = (find: (slug: string) => Bot[]) => {
      const found = new Map<string, Bot[]>();
      return (slug: string) => found.get(slug) ?? found.set(slug, find(slug)).get(slug)!;
    };
    return { usedBy: cached((slug) => botsUsingService(bots, instances, slug)), limited: cached((slug) => botsWithLimitedServiceTools(bots, instances, slug)) };
  }, [bots, instances]);
  const tileActions = useTileActions({
    connect: (slug, alias, replacing) => void connect(slug, alias, replacing),
    openUrl: (url) => { setError(null); void openConnectUrl(url).catch((e) => setError(e.message)); },
    toggleAlias: (slug) => {
      if (web && !configured) {
        requestedApp.current=selected ? null : slug;
        const button=accountButton.current;
        button?.scrollIntoView({block:"nearest"});button?.focus();button?.click();
        return;
      }
      setAliasSlug((current) => current === slug ? null : slug); setAliasDraft(""); setWhom("me"); },
    chooseWhom: setWhom,
    setAliasDraft,
    aliasRequired: () => setError({ key: "connectors.aliasRequired" }),
    changeBots: appGrants.change,
    disconnect: setDisconnecting,
    openBotApps: (botId) => { close(); openBotSettings(dispatch, "access", { botId, page: "apps" }); },
  }, busySlug !== null);
  const tileWindow = useAppTileWindow(allShown, filter !== "mcp" && allShown.length > APPS_PREVIEW_COUNT, aliasSlug);
  useLayoutEffect(() => {
    const results = tileWindow.scrollRef.current;
    if (results && zaloSearch) results.scrollTop = 0;
  }, [search, zaloSearch, tileWindow.scrollRef]);
  const pickCategory = (next: string | null) => {
    setCategory(next);
    setTab("marketplace");
    if (surface !== "apps") dispatch({ type: "togglePlugins", open: true, surface: "apps" });
  };
  const listTitle = searching
    ? t("connectors.section.results")
    : filter === "connected"
      ? t("connectors.section.yours")
      : category ? appCategoryLabel(category) : (sections.length > 1 ? t("apps.section.all") : t("connectors.section.available"));
  const panelTitle = linked?.label ?? t("apps.title");
  const connectedLabel = connectedCount > 0 ? t("apps.connectedCount", { count: connectedCount }) : t("apps.filter.connected");
  const pill = "inline-flex h-7 shrink-0 items-center justify-center gap-2 rounded-full px-3 text-[13px] font-medium leading-5 transition-colors touch:min-h-[40px]";
  const pillTone = (selected: boolean) => selected
    ? "bg-ink text-app"
    : "bg-control/70 text-ink-secondary hover:bg-raised-hover hover:text-ink";

  return (
    <div
      className="glass-popup-frame"
      style={glassPopupFrameStyle()}
      onMouseDown={(event) => event.target === event.currentTarget && close()}
    >
      {/* A sibling, not the parent: a backdrop-filter on an ancestor would stop the pop-up's own glass from seeing the app behind it. */}
      <div aria-hidden="true" className="glass-scrim pointer-events-none absolute inset-0" />
      <div
        ref={dialogRef}
        style={web ? { background:"var(--color-menu)" } : undefined}
        data-tour="apps-panel"
        data-linked-connector={selected}
        role="dialog" data-look="dialog"
        aria-modal="true"
        aria-labelledby="plugins-title"
        tabIndex={-1}
        className="glass-surface glass-popup @container/apps animate-pop-in relative flex max-w-[780px] flex-col overflow-hidden rounded-2xl
          data-[linked-connector]:max-w-md data-[linked-connector]:outline-none
          data-[linked-connector]:[&_button]:min-h-11 data-[linked-connector]:[&_button]:min-w-11
          data-[linked-connector]:[&_input]:min-h-11 data-[linked-connector]:[&_input]:text-base
          data-[linked-connector]:[&_textarea]:text-base"
      >
        <header className="flex min-h-0 max-h-[61.8%] shrink-0 flex-col gap-4 px-5 pb-4 pt-5 sm:px-7 sm:pt-6 @max-[32rem]/apps:gap-2 @max-[32rem]/apps:py-2 @max-[28rem]/apps:px-3">
          <div className="flex shrink-0 flex-wrap items-center gap-1">
              <h2 id="plugins-title" title={panelTitle} className={cn("min-w-0 flex-1 text-[20px] font-semibold leading-7 tracking-[-0.01em] text-ink", selected ? "break-words" : "truncate")}>{panelTitle}</h2>
              {!selected && <button
                type="button"
                ref={connectedFilter}
                data-apps-filter="connected"
                title={connectedLabel}
                aria-pressed={filter === "connected"}
                onClick={() => chooseFilter(filter === "connected" ? "all" : "connected")}
                className={cn(
                  "inline-flex h-8 min-w-0 max-w-full items-center gap-2 rounded-full ps-1.5 pe-2 text-[13px] font-medium leading-5 transition-colors touch:min-h-[44px] @max-[32rem]/apps:order-last @max-[32rem]/apps:basis-full @min-[32rem]/apps:max-w-1/2",
                  filter === "connected" ? "bg-raised text-ink" : "text-ink-secondary hover:bg-raised/60 hover:text-ink",
                )}
              >
                {connectedCards.length > 0 && (
                  <span aria-hidden="true" className="flex -space-x-1.5 max-[419px]:hidden rtl:space-x-reverse">
                    {connectedCards.slice(0, 4).map((card) => (
                      <span key={card.slug} className="flex size-5 items-center justify-center overflow-hidden rounded-md bg-menu ring-2 ring-menu">
                        <ServiceIcon card={card} className="size-5 rounded-md" />
                      </span>
                    ))}
                  </span>
                )}
                <span className="truncate">{connectedLabel}</span>
                <ChevronRight size={14} aria-hidden="true" className="shrink-0 rtl:-scale-x-100" />
              </button>}
              <button
                type="button"
                onClick={refreshConnections}
                disabled={refreshing || (web && !!busySlug)}
                className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink disabled:opacity-50 touch:size-[44px]"
                title={t("connectors.refreshTitle")}
                aria-label={t("connectors.refreshTitle")}
              >
                <RefreshCw size={16} className={cn(refreshing && "animate-spin")} />
              </button>
              <button type="button" data-tour="apps-close"
                onClick={close}
                aria-label={t("connectors.closeAria")}
                className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink touch:size-[44px]"
              >
                <X size={18} />
              </button>
          </div>
          {!selected && <div className="-m-1 flex min-h-0 flex-col gap-4 overflow-y-auto p-1 @max-[32rem]/apps:gap-2">
            <label className="flex h-9 min-w-0 shrink-0 items-center gap-2.5 rounded-full bg-control/70 px-3.5 focus-within:ring-1 focus-within:ring-accent touch:min-h-[44px]">
              <Search size={15} className="shrink-0 text-ink-secondary" />
              <input
                value={typed}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("connectors.searchPlaceholder")}
                aria-label={t("connectors.searchPlaceholder")}
                className="min-w-0 flex-1 bg-transparent text-[14px] text-ink placeholder:text-ink-secondary focus:outline-none"
              />
            </label>
            <div className="-m-1 flex shrink-0 flex-wrap items-center gap-2 p-1 @max-[40rem]/apps:flex-nowrap @max-[40rem]/apps:overflow-x-auto @max-[40rem]/apps:[&>*]:shrink-0" role="group" aria-label={t("apps.categoriesAria")}>
            <button
              type="button"
              data-apps-filter="all"
              aria-pressed={filter === "all" && category === null}
              onClick={() => { chooseFilter("all"); setCategory(null); }}
              className={cn(pill, pillTone(filter === "all" && category === null))}
            >
              {t("apps.filter.all")}
            </button>
            {ranked.inline.map((name) => (
              <button
                key={name}
                type="button"
                data-apps-category={name}
                aria-pressed={filter === "all" && category === name}
                onClick={() => pickCategory(category === name ? null : name)}
                className={cn(pill, pillTone(filter === "all" && category === name))}
              >
                {appCategoryLabel(name)}
              </button>
            ))}
            {moreCategories.length > 0 && (
              <SidebarPopoverMenu
                ariaLabel={t("apps.moreCategories")}
                items={moreCategories.map((name) => ({ key: name, label: appCategoryLabel(name), active: category === name, onSelect: () => pickCategory(name) }))}
                renderTrigger={({ open }) => (
                  <span className={cn(pill, pillTone(filter === "all" && categoryInMore), open && !categoryInMore && "bg-raised-hover text-ink")}>
                    {categoryInMore ? appCategoryLabel(category) : t("apps.more")}
                    <ChevronDown size={14} aria-hidden="true" />
                  </span>
                )}
              />
            )}
            {!web && <button
              type="button"
              data-apps-filter="mcp"
              aria-pressed={filter === "mcp"}
              onClick={() => chooseFilter(filter === "mcp" ? "all" : "mcp")}
              className={cn(pill, pillTone(filter === "mcp"))}
            >
              <Server size={14} aria-hidden="true" />
              {t("apps.filter.mcp")}
            </button>}
            </div>
          </div>}
        </header>

        <div ref={tileWindow.scrollRef} data-apps-scroll="" className="min-h-0 flex-1 overflow-y-auto px-5 pb-7 sm:px-7 @max-[28rem]/apps:px-3">
          {!web && !emptyConnections && <p className="mb-3 text-[13px] leading-5 text-ink-secondary">
            {t("apps.subtitle")}
            {setupLink}
          </p>}
          {directZalo && filter !== "mcp" && <div className="mb-3"><ZaloAppCard web={web} /></div>}
          {business.cards}
          {selected && webEmail && <p dir="ltr" className="mb-2 break-all text-sm text-ink-secondary">{webEmail}</p>}
          {web && (!selected || cards?.length && !unavailable && inventoryPhase === "ready") ? <BrowserConnections linkedSlug={selected} accountButton={accountButton} configured={configured} name={appName} status={status}
            initial={pluginsSearch?.startsWith("@") && !pluginsSearch.startsWith("@counter-") ? pluginsSearch.slice(1) : ""}
            refresh={(signedIn) => {
              reset();
              setBusySlug(null);
              setDisconnecting(null);
              setPendingUrls({});setInventory({});setError(null);setAliasDraft("");
              setAliasSlug(signedIn?requestedApp.current:null);requestedApp.current=null;
              if(!signedIn){setConfigured(false);setTab("marketplace");setSearch(linked?.label ?? "");setCategory(null);}
              void loadConnectionInventory(true);
              reloadCatalog();
            }}/> : null}
          {unavailable ? (
            <div role="alert" className="my-3 text-sm text-ink">
              <p>{t("connectors.empty.errorTitle")}</p>
              <button className="ui-button mt-2 w-full" disabled={refreshing} onClick={() => { void loadConnectionInventory(true); reloadCatalog(); }}>
                {t("connectors.action.retry")}
              </button>
            </div>
          ) : inventoryTrust === "stale" && !emptyConnections ? (
            <div className="mb-3 flex items-start gap-2 rounded-xl bg-warning/10 px-3 py-2 text-[13px] text-warning">
              <TriangleAlert size={14} className="mt-px shrink-0" />
              <span>
                {t("connectors.stale")}
                {!web && <SavedKeysReset />}
              </span>
            </div>
          ) : (
            !web && <SavedKeysReset notice />
          )}
          <ComposioDashboardBanner active={!web && configured && mode === "self-hosted" && !remoteClient && filter !== "mcp"} onSwitched={switched} nameOf={appName} />
          {setupNotice && filter !== "mcp" && !zaloSearch && (
            <div className="mb-3 rounded-xl bg-control/50 px-4 py-3 text-[13px] text-ink-secondary">
              {connectedHosted.length > 0
                ? t("hostedMcp.otherAppsSetup", { services: new Intl.ListFormat(activeLocale(), { style: "long", type: "conjunction" }).format(connectedHosted.map((app) => app.label)) })
                : t(setupNotice)}{" "}
              <button
                className={cn("font-medium text-ink underline underline-offset-2", remoteClient && "hidden")}
                onClick={() => { close(); dispatch(openKeySettings("composio")); }}
               title={t("connectors.openSettings")}><ActionIcon label={t("connectors.openSettings")} name="Settings" /></button>
            </div>
          )}
          {!web && configured && !remoteClient && source === "curated" && mode === "self-hosted" && filter !== "mcp" && (
            <div data-apps-featured className="mb-3 text-[12px] text-ink-secondary">{t("connectors.featuredUnread")}</div>
          )}
          {error && !stalePopup && <div role="alert" className="mb-3 rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-ink">{typeof error === "string" ? error : t(error.key)}</div>}

          {selected ? (cards === null || inventoryPhase === "loading"
            ? <p role="status">{t("connectors.empty.loadingTitle")}</p>
            : !unavailable && configured && inventoryPhase === "ready" && categoryCards.map(card => renderTile(card)))
          : filter !== "mcp" && (
            <div data-apps-grid className="@container flex flex-col gap-7 pt-1">
              {!sections.some((section) => section.kind === "connected") && renderSuggested()}
              {sections.filter((section) => section.kind !== "all").map((section) => section.kind === "connected" ? (
                <Fragment key="connected">
                  <AppsSection
                    id="apps-section-connected"
                    title={t("apps.section.connected")}
                    viewAll={section.cards.length > CATEGORY_SECTION_SIZE ? { label: t("apps.viewAll"), onClick: () => chooseFilter("connected") } : undefined}
                  >
                    {section.cards.slice(0, CATEGORY_SECTION_SIZE).map((card) => githubBeside(section) && card.slug === "github" ? githubPair(card) : renderTile(card))}
                  </AppsSection>
                  {renderSuggested()}
                </Fragment>
              ) : (
                <AppsSection
                  key={section.category}
                  id={`apps-section-${section.category}`}
                  title={appCategoryLabel(section.category)}
                  viewAll={section.more ? { label: t("apps.viewAll"), onClick: () => pickCategory(section.category) } : undefined}
                >
                  {section.cards.map((card) => githubBeside(section) && card.slug === "github" ? githubPair(card) : renderTile(card))}
                </AppsSection>
              ))}
              <AppsSection
                id="apps-grid-title"
                gridRef={tileWindow.gridRef}
                title={listTitle}
                hideTitle={emptyConnections}
                note={filter === "all" && !search && category === null && pagination
                  && (pagination.stalled || (pagination.totalItems !== undefined && pagination.items < pagination.totalItems))
                  ? `${pagination.totalItems !== undefined && pagination.items < pagination.totalItems
                    ? t("connectors.marketplace.partialCount", {
                      shown: pagination.items.toLocaleString(intlLocale()),
                      total: pagination.totalItems.toLocaleString(intlLocale()),
                    })
                    : t("connectors.marketplace.partialStalled")}${pagination.reason
                    ? ` — ${t("connectors.marketplace.partialReason", { reason: pagination.reason })}`
                    : ""}`
                  : undefined}
                viewAll={allCapped ? { label: t("apps.viewAll"), onClick: () => setShowAllApps(true) } : undefined}
                after={(
                  <>
                    {cards === null && (
                      <div className="flex items-center justify-center gap-2 py-24 text-[13px] text-ink-secondary">
                        <Loader2 size={14} className="animate-spin" /> {t("connectors.loadingCatalog")}
                      </div>
                    )}
                    {allCapped && (
                      <div className="mt-4 flex justify-center">
                        <button
                          type="button"
                          onClick={() => setShowAllApps(true)}
                          className={cn(pill, "bg-control/70 px-4 text-ink hover:bg-raised-hover")}
                        >
                          {t("apps.showAll", { count: allCards.length.toLocaleString(intlLocale()) })}
                        </button>
                      </div>
                    )}
                    {emptyGrid && (
                      <div className={cn("flex flex-col items-center text-center", !emptyConnections && "min-h-40 justify-center")}>
                        <div role={emptyConnections ? "status" : undefined} className="text-[14px] font-medium text-ink">
                          {emptyConnections ? connectedEmptyCopy.title : t("connectors.noAppsFound")}
                        </div>
                        {emptyConnections && !unavailable && connectedPhase === "error" && (
                          <button
                            type="button"
                            disabled={refreshing}
                            ref={retryButton}
                            aria-describedby="apps-empty-description"
                            onClick={() => {
                              if (retryButton.current?.matches(":focus")) connectedFilter.current?.focus({ preventScroll: true });
                              refreshConnections();
                            }}
                            className={cn(pill, "my-2 bg-raised text-ink hover:bg-raised-hover disabled:opacity-50")}
                          >
                            <RefreshCw size={14} className={cn(refreshing && "animate-spin")} />
                            {t("connectors.action.retry")}
                          </button>
                        )}
                        <div id="apps-empty-description" className="mt-1 text-[13px] text-ink-secondary">
                          {emptyConnections ? connectedEmptyCopy.description : t("connectors.tryDifferentSearch")}
                        </div>
                        {emptyConnections && setupLink}
                      </div>
                    )}
                  </>
                )}
              >
                {showZalo && !directZalo && !sectioned && <ZaloAppCard web={web} />}
                {!web && <><McpServersPanel hostedCards={{ shown: (id) => !inCategoryView && shownHosted.has(id), onConnections: setHostedConnected, onServers: setMcpServers, ...(filter === "connected" ? { ownServers: { shown: ownServerShown, manage: () => chooseFilter("mcp") } } : {}) }} refreshKey={cardsRefresh} />
                <div data-native-card="github" className={githubHere && !githubSectioned ? "contents" : "hidden"}><GithubAppCard refreshKey={cardsRefresh} /></div>
                <div data-native-card="x" className={showX && !inCategoryView ? "contents" : "hidden"}><XCard refreshKey={cardsRefresh} onConnection={setXConnected} /></div>
                <div data-native-card="email" className={showEmail && !inCategoryView ? "contents" : "hidden"}><EmailCard refreshKey={cardsRefresh} onConnection={setEmailConnected} /></div>
                <div data-native-card="postiz" className={postizHere ? "contents" : "hidden"}><PostizCard refreshKey={cardsRefresh} onConnection={setPostizConnected} /></div>
                </>}
                {tileWindow.render(renderTile)}
              </AppsSection>
              {signedOut.length > 0 && (
                <details data-apps-signed-out className="px-0">
                  <summary className="mb-1.5 min-h-7 cursor-pointer px-2 text-[14px] font-semibold leading-7 text-ink">{t("apps.section.signedOut", { count: signedOut.length })}</summary>
                  <div className="grid grid-cols-1 items-start gap-x-6 gap-y-1 @xl:grid-cols-2">{signedOut.map((card) => renderTile(card))}</div>
                </details>
              )}
            </div>
          )}

          {!web && filter === "all" && category === null && !search && <LocalPluginPanels />}
          {!web && !zaloSearch && filter !== "connected" && category === null && (
            <div className={cn(filter === "all" && "mt-8 border-t border-hairline/30 pt-6", filter === "mcp" && "pt-1")}>
              <McpServersPanel embedded hideHosted={filter === "all"} />
            </div>
          )}
        </div>
        <ConfirmDialog open={disconnecting !== null} layer="z-[60]" tone="danger" title={t("connectors.disconnect")} confirmLabel={t("connectors.disconnect")}
          body={disconnecting ? `${disconnectAccountConfirmation(disconnecting.label, disconnecting.account)}${web || forYou ? ` ${t("connectors.disconnectForYou")}` : ""}` : ""} onCancel={() => setDisconnecting(null)}
          onConfirm={() => { if (disconnecting) disconnectAccount(disconnecting.slug, disconnecting.account.id); setDisconnecting(null); }} />
        {appGrants.changing && (
          <AppGrantPrompt
            key={appGrants.changing}
            app={cards?.find((card) => card.slug === appGrants.changing)?.label ?? appGrants.changing}
            slug={appGrants.changing}
            bots={appGrants.bots}
            onDone={appGrants.done}
            onDismiss={appGrants.dismiss}
          />
        )}
      </div>
    </div>
  );

  function renderSuggested() {
    const shown = suggestions.cards.filter((card) => !isConnected(card.slug));
    const suggestZalo = showZalo && !directZalo;
    if (!sectioned || (shown.length === 0 && !suggestZalo)) return null;
    const action = !shown.length ? undefined : suggestions.pick === "available"
      ? { label: t(picking ? "apps.suggested.picking" : "apps.suggested.show"), onClick: pick }
      : suggestions.pick === "needs-key" && !remoteClient
        ? { label: t("apps.suggested.addKey"), onClick: () => { close(); dispatch(openKeySettings("jev")); } }
        : undefined;
    return (
      <AppsSection id="apps-section-suggested" title={t("apps.section.suggested")} note={shown.length && suggestions.pick === "picked" ? t("apps.suggested.picked") : undefined} viewAll={action}>
        {suggestZalo && <ZaloAppCard web={web} />}
        {shown.map((card) => renderTile(card))}
      </AppsSection>
    );
  }

  function githubPair(card: ToolkitCard) {
    return <Fragment key="github-pair"><div data-native-card="github" className="contents"><GithubAppCard /></div>{renderTile(card)}</Fragment>;
  }

  function renderTile(card: ToolkitCard) {
    const serviceStatus = status[card.slug];
    const page = pendingUrls[card.slug];
    const standing = tileStanding(card, serviceStatus);
    const resume = inventoryTrust === "legacy" && standing.pending && canResumeFirstLink(page);
    const unavailable = serviceUnavailable || (!web && stale && !resume && !firstLink(card.slug));
    return (
      <AppTile
        key={card.slug}
        checkStatus={selected === card.slug ? () => void loadConnectionInventory(true) : undefined}
        resumePolling={page && !busySlug && inventoryPhase === "ready" && (!stale || resume)
          ? () => poll(card.slug, page) : undefined}
        card={card}
        serviceStatus={serviceStatus}
        pendingUrl={page}
        aliasDraft={aliasSlug === card.slug ? aliasDraft : null}
        busy={busySlug === card.slug}
        configured={configured}
        inventoryPhase={unavailable && inventoryPhase === "ready" ? "error" : inventoryPhase}
        mode={mode}
        policy={policy}
        usedBy={!web && (standing.connected || standing.included) ? botLists.usedBy(card.slug) : NO_BOTS}
        limited={serviceStatus?.connected || standing.included ? botLists.limited(card.slug) : NO_BOTS}
        canChangeBots={!web && appGrants.canChange}
        whom={aliasSlug === card.slug && whomFor(card.slug) ? { team: teamName!, choice: whom } : null}
        actions={tileActions}
      />
    );
  }
}
