import { useEffect, useLayoutEffect, useRef } from "react";
import { reusableConnectionUrl, type PendingAuthorization, type reserveConnectionPage } from "@/lib/connector-oauth";
import { pollConnector } from "@/lib/connector-poll";
import type { ConnectorStatus } from "@/lib/connector-status";
import { connectorConnect } from "@/lib/product-events";
import { useStoreSelector } from "@/state/store-select";

export type ConnectionPage = PendingAuthorization & {
  before?: ConnectorStatus;
  alias?: string;
  grant?: (current: () => boolean) => Promise<void>;
};

function authorizationStatus(page: ConnectionPage, service: ConnectorStatus | undefined, accounts: WeakMap<ConnectionPage, string>) {
  if (!service || !page.grant) return service;
  if (!page.alias || !Array.isArray(service.accounts)) return;
  const matches = service.accounts.filter(row => row.alias?.trim().toLowerCase() === page.alias?.toLowerCase());
  if (matches.length !== 1) return;
  const account = matches[0]!;
  if (account.alias?.trim() !== page.alias || !account.id?.trim() || page.before?.accounts?.some(row => row.id === account.id)) return;
  const seen = accounts.get(page);
  if (seen && seen !== account.id) return;
  accounts.set(page, account.id);
  if (/^active$/i.test(account.status) && service.connected !== true) return;
  return { ...service, accounts: [account] };
}

export function useConnectorSession(onChange: () => void) {
  const identity = useStoreSelector(state => {
    const config = state.config, key = config?.composio;
    return JSON.stringify([config?.profile?.email, key?.mode, key?.configured, key?.last4, key?.personal]);
  });
  const previous = useRef(identity);
  const epoch = useRef(0);
  const opening = useRef<ReturnType<typeof reserveConnectionPage> | null>(null);
  const polls = useRef(new Map<string, () => void>());
  const accounts = useRef(new WeakMap<ConnectionPage, string>());
  const pausedSignIns = useRef(new Map<string, PendingAuthorization>());
  const reconnecting = useRef(new Set<string>());
  const reset = () => {
    epoch.current++;
    opening.current?.cancel();
    opening.current = null;
    for (const stop of polls.current.values()) stop();
    polls.current.clear();
    pausedSignIns.current.clear();
    reconnecting.current.clear();
  };
  const switched = () => {
    reset();
    onChange();
  };
  useLayoutEffect(() => {
    if (previous.current === identity) return;
    previous.current = identity;
    if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1") switched();
  }, [identity, switched]);
  useEffect(() => reset, []);

  const stopPolling = (slug: string) => {
    polls.current.get(slug)?.();
    polls.current.delete(slug);
  };
  const startPolling = (slug: string, page: ConnectionPage, read: () => Promise<ConnectorStatus | undefined>) => {
    stopPolling(slug);
    const current = (): boolean => polls.current.get(slug) === stop;
    const eligible = () => current() && !!reusableConnectionUrl(page);
    const check = async () => {
      const service = await read();
      if (current()) return authorizationStatus(page, service, accounts.current);
    };
    const stop = pollConnector(page.before, check, async result => {
      if (!current()) return;
      connectorConnect(slug, result);
      try {
        if (result === "connected" && eligible()) await page.grant?.(eligible);
      } finally {
        if (current()) polls.current.delete(slug);
      }
    });
    polls.current.set(slug, stop);
  };
  return { epoch, opening, pausedSignIns, reconnecting, startPolling, stopPolling, reset, switched };
}
