import { leaveBusinessProfile } from "@/lib/leave-business-profile";
import {logSubject} from "@/lib/discovery";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { glassPopupFrameStyle, glassPopupTopInset, GLASS_POPUP_GUTTER } from "@/lib/glass-popup";
import { scrollWithin } from "@/lib/scroll-within";
import { useMediaQuery } from "@/lib/use-media-query";
import { setAdvancedMode } from "@/lib/interface-mode";
import { api, type ConfigStatus } from "@/state/store";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { useIsTopLayer } from "../Layer";
import { LicenseExpiryBanner } from "../LicenseExpiryBanner";
import { SeatLimitBanner } from "../LicenceCard";
import { shortcutLabel } from "../ShortcutHint";
import { SettingsLook } from "../SettingsPrimitives";
import { BrowserDesktopRows, desktopRows } from "../BrowserDesktopRows";
import { SettingsPageBody } from "./pages/SettingsPageBody";
import { useSwitchToComputer } from "./inert";
import { KEY_CATALOG, keyHidden, keyMatches, type KeyEntry } from "../keys/key-catalog";
import { openKeySettings } from "../keys/key-focus";
import { useSettingsContext, useSettingsPlace } from "./settings-context";
import { needsAdvanced, pageById, resolveSettingsTarget, searchSettings, visiblePages, type SearchHit, type SettingsPageId } from "./settings-index";
import { SettingsShellContext, type SettingsShell, type SettingsSub } from "./settings-shell";
import { SettingsNav, hitLabel, pageLabel } from "./SettingsNav";
import { SettingsPageHeader } from "./SettingsPageHeader";
import { SettingsSkeletonCard, SettingsUnreachable } from "./SettingsStates";

type Visit = { page: SettingsPageId; anchor: string | null; query: string; top: number };
const NARROW = "(max-width: 767.98px)";
const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
const OPENED = "omb-settings-opened";

function markOpened(): void {
  try { if (!localStorage.getItem(OPENED)) localStorage.setItem(OPENED, String(Date.now())); } catch { /* storage may be blocked */ }
}

/** Opening a found row: scroll the pane (only the pane) to it, focus its control and mark it for a moment. */
export function revealAnchor(scroller: HTMLElement | null, anchor: string | null): void {
  if (!scroller || !anchor) return;
  const block = scroller.querySelector<HTMLElement>(`[data-settings-block="${CSS.escape(anchor)}"]`);
  if (!block) return;
  // A row (a block drawn as `contents` has no box of its own) lands a third of the way down the pane, focused and lit.
  const target = getComputedStyle(block).display === "contents" ? block.firstElementChild as HTMLElement | null ?? block : block;
  const header = scroller.querySelector<HTMLElement>("[data-settings-header]");
  const isRow = target !== block || block.matches("[data-setting-row], [data-setting-row] *");
  if (isRow) {
    const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 3);
    target.querySelector<HTMLElement>("input, select, textarea, button")?.focus({ preventScroll: true });
  } else scrollWithin(scroller, block, "start", (header?.offsetHeight ?? 96) + 8);
  target.setAttribute("data-settings-highlight", "");
  window.setTimeout(() => target.removeAttribute("data-settings-highlight"), 1200);
}

export function SettingsWindow() {
  const isTop = useIsTopLayer();
  const section = useStoreSelector((state) => state.appSettingsSection), config = useStoreSelector((state) => state.config);
  const unreachable = useStoreSelector((state) => Boolean(state.error)), dispatch = useStoreDispatch();
  const ctx = useSettingsContext();
  const place = useSettingsPlace();
  const narrow = useMediaQuery(NARROW, false);
  const target = resolveSettingsTarget(section, ctx);
  const [anchor, setAnchor] = useState<string | null>(target.anchor ?? null);
  const [narrowPage, setNarrowPage] = useState(section !== "overview");
  const [query, setQuery] = useState("");
  const [sub, setSub] = useState<SettingsSub | null>(null);
  const [headerAction, setHeaderAction] = useState<ReactNode | null>(null);
  // Bumped when a page whose code was still loading arrives, so a link into it lands on its row then.
  const [arrived, setArrived] = useState(0);
  const pages = visiblePages(ctx);
  const page = pageById(target.page);
  useEffect(()=>{
    const topic=target.page==="usage"?"cost":target.page==="skills"?"skills":target.page==="ai"?"models":target.page==="bots"?"agents":null;
    if(!topic || narrow && !narrowPage)return;
    const timer=window.setTimeout(()=>logSubject(topic),2500);
    return ()=>window.clearTimeout(timer);
  },[target.page,narrow,narrowPage]);
  const dialogRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const restore = useRef<Visit | null>(null);
  const [trail,setTrail] = useState<Visit[]>([]);
  const previous = trail.at(-1);
  useEffect(() => { setAnchor(restore.current?.anchor ?? target.anchor ?? null); setNarrowPage((open) => open || section !== "overview"); }, [section, target.anchor]);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (restore.current?.page === target.page && scrollRef.current) {
        scrollRef.current.scrollTop = restore.current.top;
        restore.current = null;
      } else if (anchor) revealAnchor(scrollRef.current, anchor);
      else if (scrollRef.current) scrollRef.current.scrollTop = 0;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [anchor, target.page, arrived]);
  useEffect(() => window.ogb?.onOpenAppSettings?.(() => setQuery("")), []);
  useEffect(markOpened, []);

  const hits = useMemo(() => searchSettings(query, ctx, (entry) => hitLabel({ entry, elsewhere: false, score: 0 }, place, ctx.desktop),
    (candidate) => pageLabel(candidate, place, ctx.desktop),
    import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" ? desktopRows : undefined), [query, ctx, place]);

  const keyHits = useMemo(() => (import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1" || ctx.client || !query.trim() ? [] : KEY_CATALOG.filter((entry) => !keyHidden(entry.id, config) && keyMatches(entry, query.trim().toLowerCase(), config)).slice(0, 8)), [ctx.client, query, config]);
  const openKey = (entry: KeyEntry) => { setQuery(""); setNarrowPage(true); dispatch(entry.uses ? openKeySettings(entry.uses, entry.id) : openKeySettings(entry.id)); };
  const computer = useSwitchToComputer();
  const leave = (proceed: () => void) => leaveBusinessProfile(dialogRef.current, proceed);
  const dismiss = () => dispatch({ type: "toggleAppSettings", open: false });
  const close = () => leave(dismiss);
  const navigate = (next: SettingsPageId, nextAnchor?: string) => {
    if ((!narrow || narrowPage) && (query.trim() || next !== target.page || (nextAnchor ?? null) !== anchor)) {
      const visit = { page: target.page, anchor, query, top: scrollRef.current?.scrollTop ?? 0 };
      setTrail(stack => [...stack.slice(-39), visit]);
    }
    restore.current = null;
    setNarrowPage(true);
    if (next === target.page) setAnchor(nextAnchor ?? null);
    dispatch({ type: "toggleAppSettings", open: true, section: next });
    if (nextAnchor) window.setTimeout(() => setAnchor(nextAnchor), 0);
  };
  const go = (next: SettingsPageId, nextAnchor?: string) => leave(() => navigate(next, nextAnchor));
  const back = () => leave(() => {
    if (sub) { sub.onBack(); return; }
    if (previous) {
      setTrail(stack=>stack.slice(0,-1));
      setQuery(previous.query);
      restore.current=previous.page===target.page && previous.anchor===anchor ? null : previous;
      setAnchor(previous.anchor);
      dispatch({type:"toggleAppSettings",open:true,section:previous.page});
    } else if (narrow) {
      setNarrowPage(false);
    } else if (target.page!=="overview" || anchor || query) {
      setQuery("");
      setAnchor(null);
      dispatch({type:"toggleAppSettings",open:true,section:"overview"});
    } else dismiss();
  });
  const openHit = (hit: SearchHit) => leave(() => {
    const entry = hit.entry;
    if (entry.jump === "apps") { dismiss(); dispatch({ type: "togglePlugins", open: true }); return; }
    if (entry.jump === "automations") { dismiss(); dispatch({ type: "showRoutines", view: "list" }); return; }
    if (entry.jump === "shortcuts") { dismiss(); dispatch({ type: "toggleShortcuts", open: true }); return; }
    if (entry.jump === "bot") { dismiss(); return; }
    if (hit.elsewhere) { computer.open?.(); return; }
    navigate(entry.page, entry.anchor);
  });
  /** Clearing the search puts away an Advanced setting it showed in Simple. */
  const search = (next: string) => {
    setQuery(next);
    if (next.trim() || ctx.advanced) return;
    if (!page.when(ctx)) dispatch({ type: "toggleAppSettings", open: true, section: "overview" });
    else if (anchor && needsAdvanced({ page: target.page, anchor }, ctx)) setAnchor(null);
  };
  /** Turning Advanced off on a page Simple doesn't show lands on the place's Overview; anywhere else it stays put. */
  const setAdvanced = (on: boolean) => {
    if (!on) setTrail(stack=>stack.filter(v=>pageById(v.page).when({...ctx,advanced:false})));
    if (!on && !pageById(target.page).when({ ...ctx, advanced: false })) dispatch({ type: "toggleAppSettings", open: true, section: "overview" });
    setAdvancedMode(on);
  };

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const search = dialog?.querySelector<HTMLInputElement>("[data-settings-search]");
    if (search?.checkVisibility()) search.focus({ preventScroll: true });
    else dialog?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (!isTop() || !dialog) return;
      if (event.defaultPrevented || [...dialog.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].some((child) => child.getClientRects().length)) return;
      const field = dialog.querySelector<HTMLInputElement>("[data-settings-search]");
      const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement
        || (document.activeElement as HTMLElement | null)?.isContentEditable;
      if (field && ((event.key === "/" && !typing) || (event.key.toLowerCase() === "f" && (event.metaKey || event.ctrlKey)))) {
        event.preventDefault();
        field.focus();
        field.select();
        return;
      }
      if (event.key === "Escape") { event.preventDefault(); close(); return; }
      if (event.key !== "Tab") return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.checkVisibility());
      if (focusable.length === 0) { event.preventDefault(); dialog.focus(); return; }
      const first = focusable[0]!, last = focusable[focusable.length - 1]!;
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); previousFocus?.focus(); };
  }, [dispatch, isTop]);

  const shell: SettingsShell = { ctx, place, page: target.page, anchor, go, narrow, setSub, setHeaderAction };
  const missing = target.missing ? pageLabel(pageById(target.missing), place, ctx.desktop) : undefined;
  const showList = narrow && !narrowPage;
  // Narrow header: the back label and the centred page title share 48 px of height; when the pair can't fit (half the
  // width each side of the centre), the back button says only "Back", and keeps only its chevron when even that can't.
  const backFull = sub ? sub.back : previous ? pageLabel(pageById(previous.page), place, ctx.desktop) : t("settings.title");
  const headTitle = sub ? sub.short ?? sub.title : pageLabel(page, place, ctx.desktop);
  const phoneUsage = narrow && !showList && !sub && target.page === "usage";
  const backFits = (label: string) => typeof window === "undefined" || window.innerWidth / 2 - 16 - (30 + label.length * 7) >= (headTitle.length * 9) / 2;
  const backLabel = phoneUsage ? null : !narrow || backFits(backFull) ? backFull : backFits(t("rail.back")) ? t("rail.back") : null;
  const closeButton = (
    <button type="button" onClick={close} aria-label={t("settings.close")} title={`${t("settings.close")} (${shortcutLabel("close-panel")})`}
      className={cn("ui-icon-button z-20 shrink-0 cursor-pointer rounded-full text-ink-secondary hover:bg-menu-hover hover:text-ink", phoneUsage ? "size-11" : "size-8", !narrow && "absolute end-3 top-3")}>
      <X size={16} aria-hidden="true" />
    </button>
  );

  return (
    <SettingsLook.Provider value={true}>
      <SettingsShellContext.Provider value={shell}>
        <div className="glass-popup-frame" data-settings-sheet data-settings-look="simple" style={{ ...glassPopupFrameStyle(), ["--settings-narrow-top" as string]: `${glassPopupTopInset() === GLASS_POPUP_GUTTER ? 12 : glassPopupTopInset()}px` }} onMouseDown={(event) => event.target === event.currentTarget && close()}>
          <div aria-hidden="true" className="glass-scrim pointer-events-none absolute inset-0" />
          <div ref={dialogRef} role="dialog" data-look="settings" aria-modal="true" aria-labelledby="app-settings-title" tabIndex={-1} style={{ outline: "none" }}
            data-settings-page-open={target.page} data-settings-advanced={ctx.advanced ? "" : undefined}
            className="glass-surface glass-popup animate-pop-in relative flex flex-col overflow-hidden text-ink">
            <span id="app-settings-title" className="sr-only">{t("settings.title")}</span>
            {narrow && (
              <div className="flex shrink-0 flex-col">
                <span aria-hidden="true" className="mx-auto mt-2 h-1 w-8 rounded-full bg-ink/15" />
                <div className={cn("relative flex items-center justify-between gap-2 px-2", phoneUsage ? "min-h-12" : "h-12")}>
                  {showList ? <h2 className="flex-1 px-2 text-[16px] font-semibold leading-[22px] text-ink">{t("settings.title")}</h2> : (
                    <>
                      <button type="button" data-settings-back="" aria-label={backLabel === null ? sub?.back ?? t("rail.back") : undefined} title={backLabel === backFull ? undefined : backFull}
                        onClick={back}
                        className={cn("flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full text-[13px] font-medium leading-5 text-ink-secondary hover:bg-menu-hover hover:text-ink",
                          phoneUsage ? "h-11" : "h-10 touch:h-11", backLabel === null ? "w-11 justify-center" : "pl-1 pr-2")}>
                        <ChevronLeft size={16} aria-hidden="true" className="rtl:-scale-x-100" />{backLabel}
                      </button>
                      <h2 className={cn("pointer-events-none text-center text-[16px] font-semibold leading-[22px] text-ink",
                        phoneUsage ? "min-w-0 flex-1 py-0.5 [overflow-wrap:anywhere]" : cn(
                          "absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 truncate",
                          backLabel === null ? "max-w-[calc(100%-96px)]" : backLabel === backFull ? "max-w-[calc(100%-224px)]" : "max-w-[calc(100%-160px)]"
                        ))}>{headTitle}</h2>
                    </>
                  )}
                  {closeButton}
                </div>
              </div>
            )}
            <div className="flex min-h-0 flex-1">
              {(!narrow || showList) && (
                <SettingsNav ctx={ctx} place={place} pages={pages} current={narrow ? null : target.page} query={query} hits={hits} narrow={narrow}
                  onQuery={search} onOpen={(next) => go(next)} onHit={openHit} keyHits={keyHits} onKey={openKey} onClose={close} onAdvanced={setAdvanced} />
              )}
              {(!narrow || !showList) && (
                <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                  {!narrow && closeButton}
                  {!narrow && !sub && (
                    <button type="button" data-settings-back="" aria-label={t("rail.back")} title={t("rail.back")}
                      onClick={back}
                      className="ui-icon-button absolute start-2 top-2 z-20 size-10 touch:size-11 cursor-pointer rounded-full text-ink-secondary hover:bg-menu-hover hover:text-ink">
                      <ChevronLeft size={20} aria-hidden="true" className="rtl:-scale-x-100" />
                    </button>
                  )}
                  <div ref={scrollRef} data-settings-scroll data-settings-content=""
                    className={cn("settings-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]", narrow ? "pb-12" : "pb-12 ps-12 pe-16")}>
                    <div className={cn("flex max-w-[640px] flex-col", narrow && "max-w-none")}>
                      <SettingsPageHeader page={page} ctx={ctx} place={place} narrow={narrow} missing={missing} peek={!ctx.advanced && !page.when(ctx) && !anchor} sub={sub} action={headerAction} />
                      <div key={target.page} data-settings-page-body={target.page} className={cn("flex flex-col gap-6", narrow && "px-4")}>
                        <LicenseExpiryBanner config={config} />
                        <SeatLimitBanner enabled={import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1" && place.kind === "server" && ctx.admin && !ctx.client} />
                        {page.owner === "place" && config === null
                          ? unreachable ? <SettingsUnreachable place={place.name} onRetry={() => void api<ConfigStatus>("/api/config").then((config) => dispatch({ type: "configStatus", config })).catch(() => {})} />
                            : <><SettingsSkeletonCard place={place.name} /><SettingsSkeletonCard place={place.name} /></>
                          : <><SettingsPageBody page={target.page} onShown={() => setArrived((n) => n + 1)} />
                            {import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1" && !sub && <BrowserDesktopRows page={target.page}/>}</>}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </SettingsShellContext.Provider>
    </SettingsLook.Provider>
  );
}
