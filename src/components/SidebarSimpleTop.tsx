import { createLucideIcon, LoaderCircle, Search, X } from "lucide-react";
import { useState, type Ref } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useStoreDispatch } from "@/state/store-select";
import { ELEVATED_CONTROL } from "./elevated";

/** Keyboard focus on a Simple row or tile: the focus ring drawn inside its edge. */
export const SIMPLE_ROW_FOCUS = "focus-visible:outline-2 focus-visible:-outline-offset-2! focus-visible:outline-focus";

const SIMPLE_TOP = "relative flex size-9 shrink-0 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-ink/[0.06] hover:text-ink active:bg-ink/[0.08] motion-reduce:transition-none";
const SIMPLE_TOP_FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";
/** Simple's sidebar icons, top and foot alike: a plain grey icon with a round hover. */
export const SIMPLE_TOP_BUTTON = `${SIMPLE_TOP} aria-expanded:bg-ink/[0.06] aria-expanded:text-ink ${SIMPLE_TOP_FOCUS}`;
/** The same icon for the button of the window's rail, which is shown most of the time: its aria-expanded never wears the
 * tint of an open menu. */
export const SIMPLE_TOP_TOGGLE = `${SIMPLE_TOP} ${SIMPLE_TOP_FOCUS}`;

/** Whether Simple's sidebar opens on its framed window's corner (the rail's button, Inbox, Search and New) instead of a top
 * row: not on the phone's list, nor while the sidebar shows only avatars. */
export function sidebarCorner({ framed, advanced, phone, icons }: { framed: boolean; advanced: boolean; phone: boolean; icons: boolean }): boolean {
  return framed && !advanced && !phone && !icons;
}

/** The rail's button, Inbox, Search and New in the top corner of Simple's sidebar in a framed window: plain icons, each its
 * own button. */
export const SIMPLE_CORNER_BUTTON = `flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-ink/[0.06] hover:text-ink active:bg-ink/[0.08] motion-reduce:transition-none aria-expanded:bg-ink/[0.06] aria-expanded:text-ink ${SIMPLE_TOP_FOCUS}`;

/** The round control at either end of the phone bot list's top row. */
export const PHONE_TOP_BUTTON = "flex size-10 shrink-0 items-center justify-center rounded-full border border-hairline bg-card text-ink hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

export const SIMPLE_RAIL_BUTTON = "flex size-9 shrink-0 items-center justify-center rounded-xl text-ink-secondary hover:bg-raised/60 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const ICONS_BUTTON = "flex size-[46px] shrink-0 items-center justify-center rounded-xl text-ink-secondary hover:bg-raised hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const MessagesCrest = createLucideIcon("messages-crest", [
  ["path", { d: "M1.92 12.48C1.92 7.2 6.48 3.84 12.48 1.2C13.2 0.96 13.2 1.44 12.96 1.92C12.24 2.88 12 3.6 12 4.32C17.04 2.88 22.32 6.24 22.32 11.52C22.32 16.56 18.72 19.68 12.48 19.68H11.04L5.52 22.32Q4.8 22.56 5.04 21.6L5.52 18.72C3.12 17.52 1.92 15.36 1.92 12.48Z", key: "bubble" }],
  ["path", {
    d: "M7.88 9.97C7.09 10.06 6.53 10.78 6.63 11.57L6.89 13.72C6.99 14.5 7.71 15.07 8.5 14.97C9.29 14.87 9.85 14.15 9.75 13.36L9.49 11.22C9.39 10.43 8.67 9.87 7.88 9.97Z" +
       "M12.5 12.31C12.27 13.24 12.84 13.62 13.48 12.99C14.76 11.71 15.87 11.58 17.4 12.4C18.14 12.81 18.78 12.34 18.5 11.36C18.11 9.97 16.91 9.21 15.49 9.39C14.02 9.57 12.84 10.78 12.5 12.31Z",
    fill: "currentColor", stroke: "none", key: "eyes",
  }],
]);

export function SidebarMessagesButton({ corner = false, icons = false }: { corner?: boolean; icons?: boolean }) {
  const dispatch = useStoreDispatch();
  const [opening, setOpening] = useState(false);
  const open = window.ogb?.openPersonalInbox;
  if (!open) return null;
  const label = t("native.menu.personalInbox");
  const Icon = opening ? LoaderCircle : MessagesCrest;
  const show = async () => {
    setOpening(true);
    try { await open(); }
    catch { dispatch({ type: "error", message: t("settings.account.connectionFailed") }); }
    finally { setOpening(false); }
  };
  return (
    <button type="button" title={label} aria-label={label} data-sidebar-messages
      onClick={show} disabled={opening} aria-busy={opening}
      className={icons ? ICONS_BUTTON : corner ? SIMPLE_CORNER_BUTTON : SIMPLE_TOP_BUTTON}>
      <Icon className={opening ? "motion-safe:animate-spin" : undefined} size={icons ? 20 : corner ? 18 : 16} aria-hidden="true" />
    </button>
  );
}

export function SidebarSearchToggle({ open, onToggle, corner = false, ref }: { open: boolean; onToggle: () => void; corner?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={ref}
      type="button"
      data-sidebar-search-toggle
      onClick={onToggle}
      aria-label={t("sidebar.searchAria")}
      aria-expanded={open}
      title={t("sidebar.searchAria")}
      className={corner ? SIMPLE_CORNER_BUTTON : SIMPLE_TOP_BUTTON}
    >
      <Search size={corner ? 18 : 16} aria-hidden="true" />
    </button>
  );
}

/** Search in the top row of the sidebar that shows only avatars: it opens the command palette. */
export function SidebarIconsSearch({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={t("sidebar.searchAria")} title={t("sidebar.searchAria")}
      className={ICONS_BUTTON}>
      <Search size={20} />
    </button>
  );
}

export function SidebarAdvancedSearch({ query, onQuery }: { query: string; onQuery: (query: string) => void }) {
  return (
    <div className="flex items-center gap-1 px-3 pt-1 pb-3">
      <SidebarMessagesButton corner />
      <div className={cn("flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full px-3 focus-within:ring-focus", ELEVATED_CONTROL)}>
        <Search size={15} className="shrink-0 text-ink-secondary" />
        <input
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && onQuery("")}
          placeholder={t("sidebar.search")}
          aria-label={t("sidebar.searchAria")}
          className="w-full bg-transparent text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none"
        />
      </div>
    </div>
  );
}

export function SidebarSearchPill({ query, onQuery, onClose }: { query: string; onQuery: (query: string) => void; onClose: () => void }) {
  return (
    <div data-sidebar-search-pill className="px-3 pb-2 pt-0.5">
      <div className={cn("flex h-[34px] items-center gap-2 rounded-full pl-3 pr-1.5 text-ink-secondary focus-within:ring-focus", ELEVATED_CONTROL)}>
        <Search size={15} aria-hidden="true" className="shrink-0" />
        <input
          autoFocus
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            onClose();
          }}
          placeholder={t("sidebar.searchAria")}
          aria-label={t("sidebar.searchAria")}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label={t("sidebar.searchClose")}
          title={t("sidebar.searchClose")}
          className="flex size-6 shrink-0 items-center justify-center rounded-full text-ink-tertiary hover:bg-raised hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
