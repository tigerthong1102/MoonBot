import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { api } from "@/state/store";
import { hasActiveConnection, type ConnectorStatus } from "./connector-status";
import { AUTHORIZATION_LINK_MS, reusableConnectionUrl, type PendingAuthorization } from "./connector-oauth";

export function unlinked(row: ConnectorStatus): boolean {
  return row.connected === false && !row.accounts?.length && !row.pending
    && (row.status === undefined || row.status === "not_connected");
}

function confirmsActiveAccount(row: ConnectorStatus): boolean {
  return row.connected === true && !row.pending && !!row.accounts?.length && hasActiveConnection(row);
}

async function readLinkStatus(slugs: string[], signal?: AbortSignal): Promise<Services> {
  const result = await api("/api/connectors?services=" + slugs.map(encodeURIComponent).join(","), {
    cache: "no-store", timeoutMs: 15000, signal,
  });
  const verified: Services = {};
  if (result.configured !== true) return verified;
  for (const slug of slugs) {
    const row: ConnectorStatus | undefined = result.services?.[slug];
    if (row && (unlinked(row) || confirmsActiveAccount(row))) verified[slug] = row;
  }
  return verified;
}

export async function verifyUnlinked(slug: string): Promise<boolean> {
  const row = (await readLinkStatus([slug]))[slug];
  return !!row && unlinked(row);
}

export function withoutService<T>(current: Record<string, T>, slug: string) {
  if (!Object.hasOwn(current, slug)) return current;
  const next = { ...current };
  delete next[slug];
  return next;
}

type Links = Record<string, PendingAuthorization & { before?: ConnectorStatus }>;

export function useLinkExpiry(pendingUrls: Links, setPendingUrls: Dispatch<SetStateAction<Links>>) {
  useEffect(() => {
    const timers = Object.entries(pendingUrls).map(([slug, page]) => setTimeout(() => {
      setPendingUrls(current => current[slug] === page ? withoutService(current, slug) : current);
    }, Math.max(0, page.createdAt + AUTHORIZATION_LINK_MS - Date.now())));
    return () => timers.forEach(clearTimeout);
  }, [pendingUrls]);
}

type Services = Record<string, ConnectorStatus>;

export function useFirstLinkRecovery(
  enabled: boolean,
  inventory: Services,
  listedServices: RefObject<Services>,
  pages: Record<string, PendingAuthorization>,
  inventoryRequest: RefObject<number>,
  statusGenerations: RefObject<Map<string, number>>,
  setInventory: Dispatch<SetStateAction<Services>>,
) {
  const checked = useRef(new WeakMap<ConnectorStatus, number>());
  useEffect(() => {
    if (!enabled) return;
    const request = inventoryRequest.current;
    const generations = new Map(statusGenerations.current);
    const candidates = Object.keys(inventory).filter(slug => {
      const row = inventory[slug];
      if (!/^[a-z0-9_-]+$/i.test(slug) || pages[slug] || row.own || checked.current.get(row) === request) return false;
      if (hasActiveConnection(row)) return !Object.hasOwn(listedServices.current, slug);
      return row.connected === false
        && (row.pending || /^(initiated|initializing|pending|failed|expired|revoked)$/i.test(row.status ?? ""));
    });
    if (!candidates.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const reconcile = async () => {
      const verified: Services = {};
      for (let i = 0; i < candidates.length; i += 24) {
        const batch = candidates.slice(i, i + 24);
        const rows = await readLinkStatus(batch, signal).catch(() => ({}));
        if (signal.aborted || request !== inventoryRequest.current) return;
        Object.assign(verified, rows);
      }
      for (const slug of candidates) checked.current.set(inventory[slug], request);
      for (const row of Object.values(verified)) checked.current.set(row, request);
      if (!Object.keys(verified).length) return;
      setInventory(current => {
        const next = { ...current };
        for (const [slug, row] of Object.entries(verified)) {
          if (current[slug] !== inventory[slug] || statusGenerations.current.get(slug) !== generations.get(slug)) continue;
          next[slug] = row;
        }
        return next;
      });
    };
    void reconcile();
    return () => controller.abort();
  }, [enabled, inventory, listedServices, pages, inventoryRequest, statusGenerations, setInventory]);
}

export function displayLinks(inventory: Record<string, ConnectorStatus>, pages: Record<string, PendingAuthorization>, web: boolean) {
  let display = inventory;
  for (const [slug, page] of Object.entries(pages)) {
    if (!web && !page.verifiedFirst) continue;
    if (display === inventory) display = { ...inventory };
    display[slug] = { ...inventory[slug], connected: inventory[slug]?.connected ?? false, pending: true, status: "INITIATED" };
  }
  return display;
}

export function canResumeFirstLink(page?: PendingAuthorization): boolean {
  return page?.verifiedFirst === true && Boolean(reusableConnectionUrl(page));
}
