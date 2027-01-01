import { useRef, useId, useLayoutEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { updatesPlacement } from "@/lib/updates-placement";
import { usePopoverDismiss } from "@/hooks/use-popover-dismiss";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { UsageTone } from "@/lib/limit-resets";
import { quotaText } from "@/lib/quota-display";

export { quotaText, quotaUsedText } from "@/lib/quota-display";

export function QuotaControl({ open, setOpen, label, reading, held, heading, model, actions, children }: {
  open: boolean; setOpen: (value: boolean) => void; label: string;
  reading?: {left: number; tone: UsageTone} | null; held?: boolean;
  heading: string; model?: string; actions: ReactNode; children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const tabbing = useRef(false);
  usePopoverDismiss(open, root, () => {
    if (root.current?.contains(document.activeElement)) button.current?.focus();
    setOpen(false);
  });

  const display = !reading ? "–" : held ? "Ⅱ" : quotaText(reading.left) + "%";
  useLayoutEffect(() => {
    const anchor = button.current;
    const card = panel.current;
    if (!open || !anchor || !card) return;
    const sidebar = anchor.closest<HTMLElement>("[data-sidebar-root]");
    // Use the same top layer and sidebar gutters as What's New, also inside a transformed drawer.
    if (card.showPopover && !card.matches(":popover-open")) card.showPopover();
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const bounds = updatesPlacement(window.innerWidth, sidebar?.getBoundingClientRect(), rect, document.dir === "rtl");
      const below = rect.top < window.innerHeight / 2;
      const room = below ? window.innerHeight - rect.bottom : rect.top;
      card.style.width = bounds.width + "px";
      card.style.left = bounds.left + "px";
      card.style.top = below ? rect.bottom + 4 + "px" : "auto";
      card.style.bottom = below ? "auto" : window.innerHeight - rect.top + 4 + "px";
      card.style.maxHeight = Math.max(0, Math.min(456, room - 12)) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    if (sidebar) observer.observe(sidebar);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open]);
  // Safari may focus the sidebar between a pointerdown and the click on the ring.
  return <div ref={root} className="shrink-0"
    onKeyDownCapture={event => { tabbing.current = event.key === "Tab"; }}
    onPointerDownCapture={() => { tabbing.current = false; }}
    onBlur={event => {
      if (tabbing.current && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      tabbing.current = false;
    }}>
    <button type="button" ref={button} data-account-quota={reading?.tone ?? "unknown"} title={open ? undefined : label} aria-label={label}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}
      className={cn("relative grid size-10 touch:size-11 aria-expanded:bg-ink/[0.08] place-items-center rounded-full hover:bg-ink/[0.06] focus-visible:outline-2 focus-visible:outline-focus",
        reading?.tone === "out" ? "text-danger" : reading?.tone === "near" ? "text-warning" : "text-ink-secondary")}>
      <svg aria-hidden="true" width="36" height="36" viewBox="0 0 36 36" fill="none" stroke="currentColor" strokeWidth="2.5">
        <circle cx="18" cy="18" r="16" opacity={reading ? 0.16 : 0.55} strokeDasharray={reading ? undefined : "3 4"} />
        {reading && <circle cx="18" cy="18" r="16" pathLength="100" strokeDasharray="100 100"
          strokeDashoffset={100 - reading.left} transform="rotate(-90 18 18)"
          className="motion-safe:transition-[stroke-dashoffset] motion-safe:duration-500" />}
      </svg>
      <span aria-hidden="true" dir="ltr" className={cn("absolute font-semibold tabular-nums", display.length > 3 ? "text-[10px]" : "text-[11px]")}>{display}</span>
    </button>
    {open && <div ref={panel} id={id} role="group" popover="manual" aria-label={t("limits.title")} data-quota-panel=""
      className="popover-surface fixed inset-auto z-[90] m-0 box-border flex flex-col overflow-y-auto overscroll-contain rounded-xl border border-hairline p-0 text-[13px] tabular-nums text-ink [overflow-wrap:anywhere]">
      <div className="flex min-h-12 shrink-0 items-center gap-1 px-2">
        <h2 className="max-h-24 min-w-0 flex-1 overflow-y-auto py-1 ps-1 text-[15px] font-semibold leading-5">
          <bdi>{heading}</bdi>
          {model && <bdi className="block text-[13px] font-medium leading-4 text-ink-secondary">{model}</bdi>}
        </h2>
        <button type="button" className="grid size-10 touch:size-11 shrink-0 place-items-center rounded-full text-ink-secondary hover:bg-ink/[0.06] focus-visible:outline-2 focus-visible:outline-focus"
          title={t("common.close")} aria-label={t("common.close")} onClick={() => {
            button.current?.focus({ preventScroll: true });
            setOpen(false);
          }}><X size={16} aria-hidden="true" /></button>
      </div>
      <div className="flex min-h-12 flex-col gap-3 overflow-y-auto overscroll-contain px-3 pb-3 [&>*]:shrink-0 [&_strong]:font-semibold touch:[&_summary]:min-h-11 touch:[&_summary]:py-3">{children}</div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-t border-hairline px-3 text-accent-text [&>button]:min-h-10 touch:[&>button]:min-h-11">
        {actions}
      </div>
    </div>}
  </div>;
}
