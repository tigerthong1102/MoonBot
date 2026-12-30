// Modified for StartupBot.
import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { Check, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { connectorDescription } from "@/lib/app-catalog";
import { reusableConnectionUrl, type PendingAuthorization } from "@/lib/connector-oauth";
import {
  accountToReconnect,
  connectorActionLabel,
  hasActiveConnection,
  needsReconnect,
  type ConnectorAccount,
  type ConnectorInventoryPhase,
  type ConnectorStatus,
} from "@/lib/connector-status";
import type { AppState, Bot } from "@/state/store";
import { managedConnectorUnavailableReason } from "../../shared/connector-availability";
import { BotAvatar } from "./Avatar";
import { ServiceIcon, type ToolkitCard } from "./ServiceIcon";

export const USED_BY_AVATAR_SIZE = 16;

export interface AppTileActions {
  connect(slug: string, alias?: string, replacing?: ConnectorAccount): void;
  openUrl(url: string): void;
  /** Opens the app's account-name form, or closes it when it is the one open. */
  toggleAlias(slug: string): void;
  setAliasDraft(value: string): void;
  aliasRequired(): void;
  changeBots(slug: string): void;
  disconnect(target: { slug: string; label: string; account: ConnectorAccount }): void;
  openBotApps(botId: string): void;
  /** On a Team Cloud, who a first connection is for. */
  chooseWhom(whom: ConnectWhom): void;
}

export type ConnectWhom = "me" | "team";

export interface AppTileProps {
  card: ToolkitCard;
  checkStatus?: () => void;
  resumePolling?: () => void;
  serviceStatus: ConnectorStatus | undefined;
  pendingUrl: PendingAuthorization | undefined;
  /** The account name being typed for this app; null while its form is closed. */
  aliasDraft: string | null;
  busy: boolean;
  configured: boolean;
  inventoryPhase: ConnectorInventoryPhase;
  mode: "managed" | "self-hosted" | "unavailable";
  policy: NonNullable<AppState["config"]>["managedPolicy"] | undefined;
  usedBy: readonly Bot[];
  /** The bots that may use only some of this app's tools. */
  limited: readonly Bot[];
  canChangeBots: boolean;
  /** On a Team Cloud where it can be theirs: who this app's first connection is for, and the team's name. */
  whom: { team: string; choice: ConnectWhom } | null;
  actions: AppTileActions;
}

export function linkedAccountName(account: ConnectorAccount, accounts: ConnectorAccount[]) {
  const alias = account.alias?.trim();
  const labels = accounts.map(item => item.alias?.trim().toLowerCase());
  if (alias && labels.every(Boolean) && new Set(labels).size === accounts.length) return alias;
  const number = 1 + accounts.filter(other => other.id < account.id).length;
  return t("model.account") + " " + number + (alias ? " · " + alias : "");
}

function linkedAccountStatus(account: ConnectorAccount) {
  if (/^active$/i.test(account.status)) return t("apps.connected");
  if (!needsReconnect(account)) return t("connectors.card.waiting");
  if (/^expired$/i.test(account.status)) return t("chat.callRecord.expired");
  if (/^failed$/i.test(account.status)) return t("subagents.failed");
  return t("connectors.action.unavailable");
}

export function tileStanding(card: ToolkitCard, serviceStatus: ConnectorStatus | undefined) {
  const failed = Boolean(serviceStatus?.status && /^(expired|failed)$/i.test(serviceStatus.status));
  const pending = Boolean(serviceStatus?.pending && !failed);
  const accounts = serviceStatus?.accounts ?? [];
  const included = card.noAuth === true
    || (serviceStatus?.connected === true && !accounts.length && !pending && !failed);
  return { failed, pending, accounts, included, connected: hasActiveConnection(serviceStatus) };
}

/** Actions that stay the same objects from render to render, each calling the newest one given, so a tile is not rendered
 * again for a handler that was only made anew. */
export function useTileActions(actions: AppTileActions, busy: boolean): AppTileActions {
  const submittedTile = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const tile = submittedTile.current;
    if (!tile || busy) return;
    submittedTile.current = null;
    if (!tile.isConnected || document.activeElement !== document.body) return;
    const target = tile.querySelector<HTMLElement>("form input") ?? tile.querySelector<HTMLElement>("[data-connector-action]:not([disabled])");
    target?.focus();
  });
  const latest = useRef(actions);
  latest.current = actions;
  return useMemo<AppTileActions>(() => ({
    connect: (slug, alias, replacing) => {
      const tile = globalThis.document?.activeElement?.closest("form")?.closest<HTMLElement>("[data-app-tile]");
      if (tile?.dataset.appTile === slug) submittedTile.current = tile;
      latest.current.connect(slug, alias, replacing);
    },
    openUrl: (url) => latest.current.openUrl(url),
    toggleAlias: (slug) => latest.current.toggleAlias(slug),
    setAliasDraft: (value) => latest.current.setAliasDraft(value),
    aliasRequired: () => latest.current.aliasRequired(),
    changeBots: (slug) => latest.current.changeBots(slug),
    disconnect: (target) => latest.current.disconnect(target),
    openBotApps: (botId) => latest.current.openBotApps(botId),
    chooseWhom: (whom) => latest.current.chooseWhom(whom),
  }), []);
}

/** One app in the Apps panel. Props only and no hooks: it is rendered again only when something it shows changed. */
export function AppTileView({ card, checkStatus, resumePolling, serviceStatus, pendingUrl, aliasDraft, busy, configured, inventoryPhase, mode, policy, usedBy, limited, canChangeBots, whom, actions }: AppTileProps) {
  const focused = Boolean(checkStatus);
  const { failed, pending, accounts, included, connected } = tileStanding(card, serviceStatus);
  const activeAccounts = accounts.filter((account) => /^active$/i.test(account.status));
  const foldSignedOut = activeAccounts.length > 0 && accounts.some(needsReconnect);
  const listedAccounts = foldSignedOut ? accounts.filter((account) => !needsReconnect(account)) : accounts;
  const foldedAccounts = foldSignedOut ? accounts.filter(needsReconnect) : [];
  const pendingAuthorization = pending && !failed ? pendingUrl : undefined;
  const authorizationUrl = reusableConnectionUrl(pendingAuthorization);
  const reconnect = pending ? undefined : accountToReconnect(serviceStatus);
  const addingAccount = aliasDraft !== null && !included;
  const choosingWhom = addingAccount && whom !== null && !connected && accounts.length === 0;
  const unavailableReason = policy?.apps && !policy.apps.allowAll && !policy.apps.allowlist.includes(card.slug) ? t("policy.managedBy", { organization: policy.organizationName })
    : managedConnectorUnavailableReason(mode, card.slug) ? t("connectors.selfHostOnlyReason") : null;
  const connectionBlocked = (!configured && import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1")
    || inventoryPhase !== "ready" || busy || included || Boolean(unavailableReason);
  const usedByLabel = t("apps.usedBy", { names: usedBy.map((candidate) => candidate.name).join(", ") });
  const description = unavailableReason ?? (
    pending
      ? authorizationUrl || !accounts.length
        ? t("connectors.finishSetup")
        : t("connectors.finishSetupOrDisconnect")
      : reconnect
        ? t("connectors.signedOut")
        : failed && !accounts.length
          ? t("connectors.authExpired")
          : connectorDescription(card)
  );
  const accountRow = (account: ConnectorAccount) => {
    const active = /^active$/i.test(account.status);
    const label = focused ? linkedAccountName(account, accounts) : account.alias || account.id;
    const reconnectable = needsReconnect(account) && account.id !== reconnect?.id;
    return (
      <div key={account.id} className={cn("flex min-w-0 flex-wrap items-center gap-2 leading-5",focused ? "text-sm" : "text-[12px]")}>
        {active ? <Check size={12} className="shrink-0 text-success" /> : <span className="size-3 shrink-0" />}
        <span className={cn("min-w-0 text-ink",focused ? "flex-1 basis-3/4 [overflow-wrap:anywhere]" : "flex-[1_1_5rem] truncate")} title={focused ? undefined : `${account.alias ? `${account.id} · ` : ""}${account.status.toLowerCase()}`}>
          {label}
          <span className="text-ink-secondary"> · {focused ? linkedAccountStatus(account) : account.status.toLowerCase()}</span>
        </span>
        {reconnectable && (
          <button
            type="button"
            disabled={connectionBlocked}
            onClick={() => actions.connect(card.slug, account.alias, account)}
            className="ms-auto shrink-0 rounded-full px-2 text-[12px] font-medium leading-5 text-accent-text transition-colors hover:bg-raised-hover disabled:opacity-40"
            aria-label={t("connectors.reconnectAria", { account: label, service: card.label })}
          >
            {t("connectors.action.reconnect")}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => actions.disconnect({ slug: card.slug, label: card.label, account: focused ? { ...account, alias: label } : account })}
          className={cn("shrink-0 rounded-full px-2 text-[12px] font-medium leading-5 text-ink-secondary transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-40", !reconnectable && "ms-auto")}
          aria-label={t("connectors.disconnectAria", {
            account: label,
            service: card.label,
          })}
        >
          {t("connectors.disconnect")}
        </button>
      </div>
    );
  };

  return (
    <div
      data-app-tile={card.slug}
      className="@container/tile flex min-w-0 flex-col rounded-xl px-2 py-2 transition-colors hover:bg-raised/40 [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 @max-[14rem]/tile:gap-x-2">
        <ServiceIcon card={card} className="size-10 shrink-0 rounded-[8px] @max-[14rem]/tile:size-7" />
        <div className="min-w-0 flex-[1_1_min(7rem,55%)]">
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5">
            <span className="min-w-0 break-words text-[14px] font-semibold leading-5 text-ink">{card.label}</span>
            {connected && !pending && (
              <Check size={13} strokeWidth={2.5} className="shrink-0 text-success" aria-label={t("apps.connected")} />
            )}
            {activeAccounts.length > 1 && (
              <span data-app-accounts={card.slug} className="shrink-0 text-[12px] leading-5 text-ink-secondary">{t("apps.accountCount", { count: activeAccounts.length })}</span>
            )}
            {serviceStatus?.own && connected && (
              <span data-app-own={card.slug} className="shrink-0 text-[12px] leading-5 text-ink-secondary">{t("apps.onlyYou")}</span>
            )}
            {usedBy.length > 0 && (
              <span
                className="ms-1 flex shrink-0 -space-x-1.5 rtl:space-x-reverse"
                title={usedByLabel}
                aria-label={usedByLabel}
                role="img"
              >
                {usedBy.slice(0, 3).map((candidate) => (
                  <span
                    key={candidate.id}
                    data-used-by-avatar={candidate.id}
                    className="flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-menu ring-2 ring-menu"
                  >
                    <BotAvatar bot={candidate} size={USED_BY_AVATAR_SIZE} animated={false} />
                  </span>
                ))}
              </span>
            )}
          </div>
          <div className={cn(pending ? "text-ink" : "text-ink-secondary", focused ? "text-sm leading-5" : "text-[13px] leading-[18px]", !focused && !pending && "truncate")} title={description}>
            {description}
          </div>
        </div>
        <button
          type="button"
          data-connector-action
          disabled={connectionBlocked}
          title={unavailableReason ?? (!configured && import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" ? t("keys.composio.signIn.button") : undefined)}
          onClick={() => {
            if (pending && !failed) {
              const url = reusableConnectionUrl(pendingAuthorization);
              if (url) {
                resumePolling?.();
                actions.openUrl(url);
              } else if (checkStatus) {
                checkStatus();
              } else {
                actions.connect(card.slug);
              }
            } else if (reconnect) {
              actions.connect(card.slug, reconnect.alias, reconnect);
            } else {
              actions.toggleAlias(card.slug);
            }
          }}
          className={cn("ms-auto inline-flex min-w-[64px] max-w-full shrink-0 items-center justify-center gap-2 rounded-full font-medium leading-5 disabled:opacity-40",
            focused ? cn("ui-button w-full whitespace-normal", !addingAccount && !connected && "ui-button-primary") : "min-h-7 bg-control/80 px-3 py-1 text-[13px] touch:min-h-11 text-ink transition-colors hover:bg-raised-hover")}
        >
          {unavailableReason ? (
            t("connectors.selfHostOnly")
          ) : busy ? (
            <Loader2 size={14} className="animate-spin" />
          ) : focused && addingAccount ? t("common.cancel") : (
            connectorActionLabel(inventoryPhase, {
              busy,
              included,
              canContinue: Boolean(focused ? authorizationUrl : pendingAuthorization),
              pending,
              reconnect: Boolean(reconnect),
              hasAccounts: accounts.length > 0,
              failed: Boolean(failed),
            })
          )}
        </button>
      </div>
      <div className={focused ? "" : "ps-[52px] @max-[18rem]/tile:ps-0"}>
        {authorizationUrl && !connectionBlocked && (
          <a href={authorizationUrl} target="_blank" rel="noopener noreferrer" onClick={(event) => {
            if (!reusableConnectionUrl(pendingAuthorization)) {
              event.preventDefault();
              if (checkStatus) checkStatus(); else actions.connect(card.slug);
            } else resumePolling?.();
          }} className={cn("mt-1.5 inline-flex max-w-full items-center text-ink underline underline-offset-2", focused ? "min-h-11 text-sm" : "min-h-7 text-[13px] touch:min-h-11")}>
            {t("connectors.openAuthorizationPage")}
          </a>
        )}
        {connected && !pending && import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1" && (
          <div data-app-bots={card.slug} className="mt-1.5 flex min-w-0 items-center gap-2 text-[12px] leading-5 text-ink-secondary">
            <span className="min-w-0 truncate" title={usedBy.length ? usedByLabel : undefined}>
              {usedBy.length ? usedByLabel : t("apps.usedByNone")}
            </span>
            {canChangeBots && (
              <button
                type="button"
                onClick={() => actions.changeBots(card.slug)}
                aria-label={t("apps.whichBots", { app: card.label })}
                className="ms-auto shrink-0 rounded-full px-2 text-[12px] font-medium leading-5 text-accent-text transition-colors hover:bg-raised-hover"
              >
                {t("apps.usedByChange")}
              </button>
            )}
          </div>
        )}
        {accounts.length > 0 && (
          <div className="mt-1.5 space-y-0.5">
            {listedAccounts.map(accountRow)}
            {foldedAccounts.length > 0 && (
              <details data-app-signed-out-accounts={card.slug}>
                <summary className="cursor-pointer text-[12px] leading-5 text-ink-secondary">{t("apps.accountsSignedOut", { count: foldedAccounts.length })}</summary>
                <div className="space-y-0.5">{foldedAccounts.map(accountRow)}</div>
              </details>
            )}
          </div>
        )}
        {(serviceStatus?.connected || included) && (() => {
          if (!limited.length) return null;
          const names = limited.slice(0, 4).map((candidate, index) => (
            <span key={candidate.id}>
              {index > 0 && ", "}
              <button
                type="button"
                onClick={() => actions.openBotApps(candidate.id)}
                className="font-medium text-ink underline underline-offset-2 hover:text-accent-text"
              >
                {candidate.name}
              </button>
            </span>
          ));
          return (
            <div className="mt-1.5 text-[12px] leading-relaxed text-ink-secondary">
              <span>{t("connectors.grants.limited", { count: limited.length })}</span>{" "}
              {names}
              {limited.length > 4 && <span>{t("connectors.grants.more", { count: limited.length - 4 })}</span>}
            </div>
          );
        })()}
        {choosingWhom && (
          <div data-connect-whom={card.slug} className="mt-2">
            <div role="radiogroup" aria-label={card.label} className="inline-flex max-w-full rounded-full @max-[18rem]/tile:flex-col @max-[18rem]/tile:rounded-xl bg-inset p-0.5">
              {(["me", "team"] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  role="radio"
                  aria-checked={whom.choice === choice}
                  onClick={() => actions.chooseWhom(choice)}
                  className={cn("rounded-full px-3 text-[12px] font-medium leading-6", whom.choice === choice ? "bg-raised text-ink shadow-sm" : "text-ink-secondary hover:text-ink")}
                >
                  {choice === "me" ? t("apps.whom.me") : t("apps.whom.team", { team: whom.team })}
                </button>
              ))}
            </div>
            <div className="mt-1 text-[12px] leading-5 text-ink-secondary">
              {whom.choice === "me" ? t("apps.whom.meHint") : t("apps.whom.teamHint", { team: whom.team })}
            </div>
          </div>
        )}
        {addingAccount && (
          <form
            className={cn("mt-2 flex items-center gap-2 @max-[18rem]/tile:flex-col @max-[18rem]/tile:[&>*]:w-full @max-[18rem]/tile:[&_input]:flex-none",focused && "flex-col [&>*]:w-full [&_input]:flex-none")}
            onSubmit={(event) => {
              event.preventDefault();
              if (connectionBlocked) return;
              const alias = (aliasDraft ?? "").trim();
              if (!alias) {
                actions.aliasRequired();
                return;
              }
              actions.connect(card.slug, alias);
            }}
          >
            {focused && <span className="text-sm text-ink-secondary">{t(accounts.length ? "connectors.aliasAriaAnother" : "connectors.aliasAriaNew", {service:card.label})}</span>}
            <input
              autoFocus
              value={aliasDraft ?? ""}
              maxLength={64}
              onChange={(event) => actions.setAliasDraft(event.target.value)}
              placeholder={t("connectors.aliasPlaceholder")}
              aria-label={accounts.length > 0
                ? t("connectors.aliasAriaAnother", { service: card.label })
                : t("connectors.aliasAriaNew", { service: card.label })}
              className="h-8 min-w-0 flex-1 rounded-full bg-inset px-3 text-[13px] text-ink placeholder:text-ink-secondary focus:outline-none focus:ring-1 focus:ring-accent"
            />
            <button
              type="submit"
              disabled={connectionBlocked || !(aliasDraft ?? "").trim()}
              className="inline-flex h-7 shrink-0 items-center justify-center rounded-full bg-accent px-3 text-[13px] font-medium leading-5 text-accent-ink disabled:opacity-40"
            >
              {t("connectors.action.continue")}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

export const AppTile = memo(AppTileView);
