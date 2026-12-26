// Adapted for StartupBot from stablyai/orca @ d0ea8932dcc60124d16507afa9c7b3b31a541d27
// src/renderer/src/components/bots/bot-pins.ts
// Copyright (c) 2026 Lovecast Inc. MIT. See public/licenses/orca.txt.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronDown, ChevronRight, GripVertical, Pin, PinOff } from "lucide-react";
import { t } from "@/lib/i18n";
import { arrangePins, botKey, EMPTY_PINS, folderKey, groupKey, moveBotPin, parsePins, type BotPins } from "@/lib/mixed-pins";
import { userSectionId, userSectionName } from "@/lib/sidebar-layout";
import type { WorkspaceReview } from "../../shared/workspace-review";
import type { useSidebarSections } from "./SidebarSections";
import { MENU_ITEM } from "./menu-recipe";

const change = "startupbot-mixed-pins";
const dragType = "application/x-startupbot-pin";
function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(change, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(change, listener);
  };
}
function read(key: string) {
  try { return key ? localStorage.getItem(key) : null; } catch { return null; }
}

type Row = { id: string; name: string };
type Notice = { error: boolean; text: string; undo?: () => void };
export function useMixedPins<B extends Row, G extends Row>(scope: string, bots: B[], groups: G[], folders: string[], notify: (notice: Notice) => void, searching = false) {
  const key = scope && "startupbot.pins.v1:" + scope;
  const raw = useSyncExternalStore(subscribe, () => read(key), () => null);
  const saved = parsePins(raw) ?? EMPTY_PINS;
  const { keys, listed, own, mixed } = arrangePins(saved, bots.map(b => b.id), groups.map(g => g.id), folders);
  const active = useRef(key);
  const edition = useRef(0);
  useEffect(() => {
    active.current = key;
    return () => { active.current = ""; edition.current++; };
  }, [key, raw]);
  const save = (next: BotPins, expected = raw) => {
    if (!key || active.current !== key) return false;
    try {
      if (localStorage.getItem(key) !== expected) throw new Error();
      if (expected && !parsePins(expected)) localStorage.setItem(key + ".invalid", expected);
      localStorage.setItem(key, JSON.stringify(next));
      window.dispatchEvent(new Event(change));
      return true;
    } catch {
      notify({ error: true, text: t("botLimit.paused.saveFailed") });
      return false;
    }
  };
  function menu(id: string, name: string, close: () => void) {
    if (!key) return null;
    const pinned = own.has(id);
    const Icon = pinned ? PinOff : Pin;
    return <button type="button" role="menuitem" className={MENU_ITEM} data-mixed-pin={id} onClick={() => {
      close();
      const rest = keys.filter(k => k !== id);
      const next = { ...saved, keys: pinned ? rest : [...rest, id], folded: pinned && saved.folded };
      if (!save(next) || !pinned) return;
      const mine = edition.current + 1;
      notify({ error: false, text: t("localApps.removed", { name }), undo: () => {
        if (mine === edition.current) save(saved, JSON.stringify(next));
      } });
    }}><Icon size={16} />{t(pinned ? "sidebar.bot.unpin" : "sidebar.bot.pin")}</button>;
  }
  const move = (from: string, to: number) => {
    const next = moveBotPin(keys, listed, from, to);
    if (next === keys || listed[to] === from) return;
    if (save({ ...saved, keys: next })) notify({ error: false, text: t("sidebar.section.moved", {
      name: nameOf(from), position: to + 1, count: listed.length,
    }) });
  };
  const names = new Map([...bots.map(b => [botKey(b.id), b.name] as const), ...groups.map(g => [groupKey(g.id), g.name] as const),
    ...folders.map(name => [folderKey(name), name] as const)]);
  const nameOf = (id: string) => names.get(id) ?? "";
  return {
    mixed,
    scope: key,
    review: {
      local: listed.map(id => ({ key: id, label: nameOf(id) })),
      folded: saved.folded,
      apply(review: WorkspaceReview) {
        const visible = review.pins.map(p => p.key).filter(id => names.has(id));
        if (!visible.length) return false;
        const hidden = keys.filter(id => !names.has(id));
        return save({ keys: [...visible, ...hidden], folded: review.folded, sharedOrder: true });
      },
    },
    folderPinned: (name: string) => own.has(folderKey(name)),
    revealFolder(name: string, sections: Pick<ReturnType<typeof useSidebarSections>, "collapsed" | "toggle" | "focusHeader">) {
      if (!folders.includes(name)) return;
      if (own.has(folderKey(name)) && saved.folded && !save({ ...saved, folded: false })) return;
      const id = userSectionId(name);
      if (sections.collapsed(id)) sections.toggle(id);
      sections.focusHeader(name);
    },
    forgetFolder(name: string) {
      if (own.has(folderKey(name))) save({ ...saved, keys: keys.filter(k => k !== folderKey(name)) });
    },
    groupPinned: (id: string) => own.has(groupKey(id)),
    roomMenu: (id: string, close: () => void) => groups.some(g => g.id === id) ? menu(groupKey(id), nameOf(groupKey(id)), close) : null,
    folderMenu: (name: string, close: () => void) => folders.includes(name) ? menu(folderKey(name), name, close) : null,
    rename(from: string, to: string) {
      if (own.has(folderKey(from))) save({ ...saved, keys: [...new Set(keys.map(k => k === folderKey(from) ? folderKey(to) : k))] });
    },
    render(ids: string[], bot: (b: B) => ReactNode, group: (g: G) => ReactNode, section: (id: string, index: number) => ReactNode) {
      if (!mixed) return ids.map(section);
      const rows = new Map<string, ReactNode>();
      for (const b of bots) rows.set(botKey(b.id), bot(b));
      for (const g of groups) if (own.has(groupKey(g.id))) rows.set(groupKey(g.id), group(g));
      for (const name of folders) if (own.has(folderKey(name))) rows.set(folderKey(name), section(userSectionId(name), 0));
      return <>
        <PinList key={key} {...{ rows, listed, move, nameOf, raw }} folded={!searching && saved.folded} toggle={searching ? undefined : () => save({ ...saved, folded: !saved.folded })} />
        {ids.filter(id => !own.has(folderKey(userSectionName(id) ?? ""))).map(section)}
      </>;
    },
  };
}

function PinList({ rows, listed, move, nameOf, raw, folded, toggle }: {
  rows: Map<string, ReactNode>; listed: string[]; move(id: string, to: number): void; nameOf(id: string): string;
  raw: string | null; folded: boolean; toggle: (() => void) | undefined;
}) {
  const [drag, setDrag] = useState<{ id: string; order: string } | null>(null);
  const [over, setOver] = useState("");
  const order = JSON.stringify([raw, listed]);
  const Icon = folded ? ChevronRight : ChevronDown;
  const reset = () => { setDrag(null); setOver(""); };
  return <section data-mixed-pins="" aria-label={t("sidebar.section.pinned")}>
    <button type="button" aria-expanded={!folded} disabled={!toggle} onClick={toggle}
      className="flex w-full items-center gap-1 rounded-md px-1 py-1.5 text-[12px] font-medium text-ink-secondary hover:bg-raised">
      <Icon size={14} />{t("sidebar.section.pinned")}
    </button>
    {!folded && listed.map((id, index) => <div key={id} data-pin-row={id}
      className={"flex min-w-0 items-start rounded-lg " + (over === id ? "bg-ink/[0.07]" : "")}
      onDragOver={event => {
        if (!drag || drag.order !== order || !event.dataTransfer.types.includes(dragType)) return;
        event.preventDefault(); event.stopPropagation(); setOver(id);
      }}
      onDrop={event => {
        if (!drag || drag.order !== order || event.dataTransfer.getData(dragType) !== drag.id) return;
        event.preventDefault(); event.stopPropagation(); reset(); move(drag.id, index);
      }}>
      <button type="button" draggable aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        aria-label={t("sidebar.section.dragToReorder") + " · " + nameOf(id)} title={t("sidebar.section.dragToReorder")}
        className="flex h-9 w-5 shrink-0 cursor-grab items-center text-ink-tertiary hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
        onDragStart={event => {
          event.stopPropagation(); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData(dragType, id);
          setDrag({ id, order });
        }} onDragEnd={reset} onKeyDown={event => {
          if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation(); move(id, index + (event.key === "ArrowUp" ? -1 : 1));
        }}><GripVertical size={14} /></button>
      <div className="min-w-0 flex-1">{rows.get(id)}</div>
      <div className="hidden [@media(pointer:coarse)]:flex">
        {[-1, 1].map(by => <button type="button" key={by} className="min-h-10 min-w-8 disabled:opacity-30"
          disabled={!listed[index + by]} onClick={() => move(id, index + by)}
          aria-label={t(by < 0 ? "team.moveUp" : "team.moveDown") + " · " + nameOf(id)}>{by < 0 ? "↑" : "↓"}</button>)}
      </div>
    </div>)}
  </section>;
}
