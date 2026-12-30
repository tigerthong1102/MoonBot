import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { DEFAULT_BOT_NAME } from "../../shared/default-bot";
import { DEFAULT_WELCOME, parseWelcome, welcomeLines, type WelcomeFeed } from "../../shared/ken-welcome";
import { activeLocale } from "@/lib/i18n";
import { api } from "@/state/store";

const snapshots = new Map<string, WelcomeFeed>();
const requests = new Map<string, Promise<WelcomeFeed>>();
const storageKey = (id: string) => "startupbot:welcome:v1:" + id;

function snapshot(id: string): WelcomeFeed | undefined {
  const current = snapshots.get(id);
  if (current) return current;
  try {
    const saved = localStorage.getItem(storageKey(id));
    if (!saved) return;
    const value = parseWelcome(JSON.parse(saved), Number.MAX_SAFE_INTEGER);
    if (value) snapshots.set(id, value);
    return value;
  } catch {
    return;
  }
}

const listeners = new Set<() => void>();
let revision = 0;

function subscribe(refresh: () => void) {
  listeners.add(refresh);
  return () => { listeners.delete(refresh); };
}

function remember(id: string, feed: WelcomeFeed): WelcomeFeed {
  const existing = snapshot(id);
  if (!existing) {
    snapshots.set(id, feed);
    try { localStorage.setItem(storageKey(id), JSON.stringify(feed)); } catch {}
  }
  revision++;
  listeners.forEach(refresh => refresh());
  return existing ?? feed;
}

export function useWelcomePreviews() {
  useSyncExternalStore(subscribe, () => revision, () => 0);
}

function firstWelcome(id: string): Promise<WelcomeFeed> {
  const pending = requests.get(id);
  if (pending) return pending;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_200);
  const request = api<unknown>("/api/announcements?kenWelcome=1", { signal: controller.signal })
    .then((data) => parseWelcome(data) ?? DEFAULT_WELCOME, () => DEFAULT_WELCOME)
    .then((feed) => remember(id, feed))
    .finally(() => {
      clearTimeout(timer);
      requests.delete(id);
    });
  requests.set(id, request);
  return request;
}

export function welcomePreview(id: string, name: string): string {
  return welcomeLines(name.trim() || DEFAULT_BOT_NAME, activeLocale(), snapshot(id))[0];
}

export function useWelcomeLines(id: string | undefined, name: string, answered: boolean) {
  const read = () => id ? snapshot(id) : undefined;
  const feed = useSyncExternalStore(subscribe, read, read);
  useLayoutEffect(() => {
    if (id && !feed && answered) remember(id, DEFAULT_WELCOME);
  }, [id, feed, answered]);
  useEffect(() => {
    if (id && !feed && !answered) void firstWelcome(id);
  }, [id, feed, answered]);
  if (!id) return;
  if (!feed && !answered) return null;
  return welcomeLines(name.trim() || DEFAULT_BOT_NAME, activeLocale(), feed);
}
