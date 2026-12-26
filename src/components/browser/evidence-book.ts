// Adapted for StartupBot from stablyai/orca @ d0ea8932dcc60124d16507afa9c7b3b31a541d27
// src/renderer/src/store/slices/browser/annotations/browser-page-annotation.ts
// Copyright (c) 2026 Lovecast Inc. MIT. See public/licenses/orca.txt.
import { useEffect, useMemo, useReducer } from "react";
import { POINT_LIMITS } from "../../../shared/app-frame/point";
import { t } from "@/lib/i18n";
import type { DraftText, Tray } from "./evidence-batch";

type Page = Tray & { tab: string; slot?: string; previous?: string | null; ready?: boolean; remember?: boolean };
const prefix = "startupbot.annotation.text.v1.";
const week = 7 * 24 * 60 * 60 * 1000;

export async function pageSlot(scope: string, url: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([scope, url]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return prefix + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}

function textOnly(items: unknown): DraftText[] {
  if (!Array.isArray(items)) return [];
  return items.slice(0, POINT_LIMITS.perMessage).flatMap(item => {
    if (!item || typeof item.comment !== "string" || !item.comment.trim()) return [];
    const intent = item.intent;
    return [{ comment: item.comment.slice(0, POINT_LIMITS.note), ...(intent === "change" || intent === "question" ? { intent } : {}) }];
  });
}

export function storePage(page: Page) {
  if (!page.slot || !page.ready) return;
  try {
    const drafts = textOnly([...(page.recovered ?? []), ...page.notes.filter(n => !n.accepted)]);
    const current = localStorage.getItem(page.slot);
    if (current !== page.previous) throw new Error();
    const value = page.remember && drafts.length ? JSON.stringify({ expires: Date.now() + week, drafts }) : null;
    if (value) localStorage.setItem(page.slot, value);
    else if (current) localStorage.removeItem(page.slot);
    page.previous = value;
    page.failedSave = false;
  } catch { page.failedSave = true; }
}

export function recoverableSlot(root: string, exact: string, singleTab: boolean) {
  if (!singleTab || localStorage.getItem(exact) !== null) return exact;
  const slots: string[] = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    try {
      const record = JSON.parse(localStorage.getItem(key) ?? "null");
      if (!record || !Number.isFinite(record.expires) || record.expires <= Date.now()) localStorage.removeItem(key);
      else if (key.startsWith(root + ".")) slots.push(key);
    } catch { continue; }
  }
  return slots.length === 1 ? slots[0]! : exact;
}

export function readPage(page: Page, slot: string) {
  try {
    const current = localStorage.getItem(slot);
    const value = current && current.length < 200_000 ? JSON.parse(current) : null;
    if (current && !(Number.isFinite(value?.expires) && value.expires > Date.now() && value.expires <= Date.now() + week)) {
      localStorage.removeItem(slot);
    } else if (current) {
      page.recovered = textOnly(value.drafts);
      page.remember = true;
    }
    page.slot = slot;
    page.previous = localStorage.getItem(slot);
    page.ready = true;
  } catch { page.failedSave = true; }
}

export function hasUnsentBrowserNotes(pages: Iterable<Page>, tab?: string) {
  return Array.from(pages).some(page => (tab === undefined || page.tab === tab) &&
    (!!page.recovered?.length || page.notes.some(n => !n.accepted)));
}

export function useEvidenceBook(scope: string, tab: string, url: string, busy: boolean, durable: boolean, singleTab: boolean) {
  const [, refresh] = useReducer(n => n + 1, 0);
  const pages = useMemo(() => new Map<string, Page>(), [scope]);
  const key = JSON.stringify([tab, url]);
  const page = useMemo<Page>(() => pages.get(key) ?? { tab, notes: [] }, [pages, key, tab]);
  useEffect(() => {
    if (!tab || !url) return;
    let active = true;
    pages.set(key, page);
    for (const [id, other] of pages) {
      if (pages.size <= 12) break;
      if (other !== page && !hasUnsentBrowserNotes([other])) pages.delete(id);
    }
    page.changed = () => { storePage(page); refresh(); };
    if (!page.ready && durable && /^https?:\/\//.test(url)) {
      void pageSlot(scope, url).then(async root => {
        const slot = root + "." + (await pageSlot(root, tab)).slice(prefix.length);
        if (!active) return;
        const slotToRead = recoverableSlot(root, slot, singleTab);
        readPage(page, [...pages.values()].some(p => p !== page && p.slot === slotToRead) ? slot : slotToRead);
        refresh();
      }).catch(() => { if (active) { page.failedSave = true; refresh(); } });
    }
    return () => { active = false; page.changed = () => storePage(page); };
  }, [scope, pages, page, key, tab, url, durable, singleTab]);
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (hasUnsentBrowserNotes(pages.values())) { event.preventDefault(); event.returnValue = true; }
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [pages]);
  useEffect(() => {
    if (!tab) return;
    if (busy && page.watching) page.busy = true;
    if (!busy && page.busy && page.watching) {
      page.busy = page.watching = false;
      page.review = page.notes.some(n => n.accepted && !!n.before.anchor);
      refresh();
    }
  }, [tab, page, busy, page.watching]);
  function closeTab(id: string) {
    if (hasUnsentBrowserNotes(pages.values(), id) && !window.confirm(t("room.kenNotes") + " · " + t("memory.discard") + "?")) return false;
    return true;
  }
  function forgetTab(id: string) {
    for (const [key, entry] of pages) {
      if (entry.tab !== id) continue;
      entry.notes = [];
      entry.recovered = [];
      storePage(entry);
      pages.delete(key);
    }
  }
  return { page, closeTab, forgetTab };
}
