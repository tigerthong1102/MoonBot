import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, ListChecks } from "lucide-react";

import { approvalModeFor, type ApprovalMode } from "../../shared/approval-mode";
import { cn } from "@/lib/cn";
import { useMenuMotion } from "./MenuMotion";
import { useMenuPress } from "./menu-press";
import { MENU_ITEM_SEPARATOR, MENU_SHEET } from "./menu-recipe";
import { APPROVAL_LEVELS_URL, openExternalLink } from "@/lib/app-links";
import { t } from "@/lib/i18n";
import {
  approvalModeOptions,
  approvalModeOptionsFor,
  approvalModeSelectionRequiresLocalDesktop,
  shownApprovalMode,
} from "@/lib/approval-mode-options";

export {
  approvalModeOptions,
  approvalModeOptionsFor,
  approvalModeSelectionRequiresLocalDesktop,
  type ApprovalModeOption,
} from "@/lib/approval-mode-options";

export function ApprovalModeSelector({
  approvalMode,
  autoApprove,
  providerName,
  driverKind,
  onSelect,
  align = "left",
  menuDirection = "up",
  wide = false,
  busy = false,
  trustedModesAvailable = true,
  trustedModesNotice,
  onManageCommandAllowlist,
}: {
  approvalMode?: ApprovalMode;
  autoApprove?: boolean;
  providerName: string;
  driverKind: string;
  onSelect: (mode: ApprovalMode) => void;
  align?: "left" | "right";
  menuDirection?: "up" | "down";
  wide?: boolean;
  busy?: boolean;
  trustedModesAvailable?: boolean;
  trustedModesNotice?: string;
  onManageCommandAllowlist?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const motion = useMenuMotion(open);
  const press = useMenuPress(() => setOpen((value) => !value));
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mode = shownApprovalMode(driverKind, approvalModeFor({ approvalMode, autoApprove }));
  const allOptions = approvalModeOptions();
  const current = approvalModeOptionsFor(driverKind).find((option) => option.mode === mode)
    ?? allOptions.find((option) => option.mode === mode)
    ?? allOptions[0];
  const visibleOptions = approvalModeOptionsFor(driverKind, trustedModesAvailable);
  const requiresLocalDesktop = approvalModeSelectionRequiresLocalDesktop(
    mode,
    trustedModesAvailable,
  );

  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    const panel = menuRef.current;
    if (!open || !wrapper || !panel) return;
    panel.style.maxHeight = "0px";
    panel.style.top = "0px";
    panel.style.bottom = "auto";
    const fit = () => {
      const rect = wrapper.getBoundingClientRect();
      const width = Math.min(wide ? Math.max(rect.width, 340) : 340, document.documentElement.clientWidth - 32);
      panel.style.width = width + "px";
      const start = align === "right" ? rect.right - width : rect.left;
      const left = Math.max(16, Math.min(start, document.documentElement.clientWidth - width - 16));
      const above = rect.top - 24;
      const below = window.innerHeight - rect.bottom - 24;
      const preferred = menuDirection === "up" ? above : below;
      const up = preferred >= panel.scrollHeight ? menuDirection === "up" : above > below;
      Object.assign(panel.style, {
        left: `${left - rect.left}px`,
        top: up ? "auto" : "calc(100% + 8px)", bottom: up ? "calc(100% + 8px)" : "auto",
        maxHeight: `${Math.max(0, up ? above : below)}px`,
      });
    };
    fit();
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node && panel.contains(event.target))) fit();
    };
    window.addEventListener("resize", fit);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", fit);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, wide, menuDirection, align]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  const CurrentIcon = current.Icon;
  const modesDisabled = requiresLocalDesktop;
  const allowlistAction = onManageCommandAllowlist && (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        setOpen(false);
        triggerRef.current?.focus();
        onManageCommandAllowlist();
      }}
      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-start text-[14px] text-ink hover:bg-menu-hover"
    >
      <ListChecks size={16} className="shrink-0 text-ink-secondary" />
      {t("commandAllowlist.title")}
    </button>
  );
  return (
    <div data-approval-mode="" className={cn("relative flex items-center", wide && "w-full")} ref={wrapperRef}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("approvalMode.triggerAria", { mode: current.label, provider: providerName })}
        title={wide ? undefined : current.label}
        {...press.triggerProps}
        className={cn(
          wide
            ? "flex min-h-10 w-full items-center justify-between py-1.5 rounded-lg border border-hairline/40 bg-inset px-3.5 text-[13px] text-ink hover:bg-raised"
            : "flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-control hover:text-ink",
        )}
      >
        {wide ? (
          <span className="flex min-w-0 items-center gap-2">
            <CurrentIcon size={14} className="shrink-0 opacity-70" />
            <span className="min-w-0 text-start [overflow-wrap:anywhere]">{current.label}</span>
          </span>
        ) : (
          <CurrentIcon size={16} className="shrink-0 opacity-80" />
        )}
        {wide && <ChevronDown size={14} aria-hidden className="shrink-0 text-ink-secondary" />}
      </button>

      {motion.shown && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={t("approvalMode.menuAria", { provider: providerName })}
          {...motion.exitProps}
          className={cn(
            "absolute z-40 overflow-y-auto overscroll-contain [overflow-wrap:anywhere] [&>*]:shrink-0", MENU_SHEET,
            motion.className,
          )}
        >
          <div className="px-2 pb-1 pt-1.5">
            <div className="text-[14px] font-medium text-ink">
              {t("approvalMode.question", { provider: providerName })}
            </div>
            {busy && <p role="status" className="mt-1 text-[12px] leading-snug text-ink-secondary">{t("approvalMode.whileWorking")}</p>}
            <button
              type="button"
              onClick={() => void openExternalLink(APPROVAL_LEVELS_URL)}
              className="mt-1 text-[12px] text-ink-secondary underline underline-offset-2 hover:text-ink"
            >
              {t("approvalMode.learnMore")}
            </button>
          </div>
          <div role="separator" className={MENU_ITEM_SEPARATOR} />
          <div className="flex flex-col gap-1">
            {visibleOptions.map((option) => {
              const selected = option.mode === mode;
              const Icon = option.Icon;
              return (
                <Fragment key={option.mode}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    disabled={modesDisabled}
                    title={requiresLocalDesktop ? t("approvalMode.customLocalOnly") : undefined}
                    onClick={() => {
                      if (modesDisabled) return;
                      onSelect(option.mode);
                      setOpen(false);
                    }}
                    className={cn(
                      "flex items-start gap-2 rounded-md px-2 py-1.5 text-start hover:bg-menu-hover",
                      modesDisabled && "cursor-not-allowed opacity-45 hover:bg-transparent",
                    )}
                  >
                    <Icon size={16} className="mt-px shrink-0 text-ink-secondary" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-center justify-between gap-3 text-[14px] text-ink">
                        {option.label}
                        {selected && <Check size={14} className="shrink-0" />}
                      </span>
                      <span className="text-[13px] leading-snug text-ink-secondary">
                        {option.description}
                      </span>
                    </span>
                  </button>
                  {option.mode === "full" && allowlistAction}
                </Fragment>
              );
            })}
            {!visibleOptions.some((option) => option.mode === "full") && allowlistAction}
            {!trustedModesAvailable && (trustedModesNotice || driverKind === "codex" || requiresLocalDesktop) && (
              <div className="px-2 py-1.5 text-[12px] leading-snug text-ink-tertiary">
                {trustedModesNotice ?? t("approvalMode.customLocalOnlyDot")}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
