import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { updatesPlacement } from "@/lib/updates-placement";
import { UpdateChoices } from "./UpdateChoices";
import { UpdateFeedback } from "./UpdateFeedback";
import {
  trackGuide,
  activate,
  forgetUpdates,
  logSubject,
  updateChoices,
  type Choices,
  type Action,
} from "@/lib/discovery";
import {
  MoreHorizontal,
  SlidersHorizontal,
  ArrowLeft,
  ArrowUpRight,
  Pin,
  Check,
  MapPin,
  Newspaper,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { usePopoverDismiss } from "@/hooks/use-popover-dismiss";
import { CopyTwinTip, questionGuidance } from "./TwinSuggestions";
import { activeLocale, subscribeLocale, t } from "@/lib/i18n";
import {
  copyFor,
  editionName,
  feedEdition,
  publicationLabels,
  getBulletin,
  readRegion,
  rememberRegion,
  siteHome,
  type Bulletin,
  type Edition,
} from "@/lib/browser-whats-new";
import regions from "../../shared/browser-regions.json";

function panelCopy() {
  const lang = copyFor(activeLocale());
  if (lang !== "en" && t("personalUpdates.panel.title") === publicationLabels("en").title)
    return publicationLabels(lang);
  return {
    title: t("personalUpdates.panel.title"),
    country: t("personalUpdates.panel.country"),
    auto: t("personalUpdates.panel.auto"),
    world: t("personalUpdates.panel.world"),
  };
}

const icon = "ui-icon-button ui-button-ghost shrink-0 touch:size-11!";
const external = { target: "_blank", rel: "noopener noreferrer" };
const row =
  "flex min-h-10 touch:min-h-11 items-center gap-2 rounded-md px-2 text-start hover:bg-ink/[0.06] focus-visible:bg-ink/[0.06]";

function RegionList({
  lang,
  region,
  detected,
  choose,
}: {
  lang: Edition;
  region: string;
  detected: string | null;
  choose: (code: string) => void;
}) {
  const [query, setQuery] = useState("");
  const options = useMemo(() => {
    const names = new Intl.DisplayNames([lang], { type: "region" });
    const countries = regions
      .map((code) => ({ code, name: names.of(code) || code }))
      .sort((a, b) => a.name.localeCompare(b.name, lang));
    return [
      { code: "auto", name: panelCopy().auto + (detected ? " · " + names.of(detected) : "") },
      { code: "world", name: panelCopy().world },
      ...countries,
    ];
  }, [lang, detected]);
  const search = (text: string) => text.toLocaleLowerCase(lang).normalize("NFD").replace(/\p{M}/gu, "");
  const term = search(query.trim());
  const matches = options.filter(
    ({ code, name }) => !term || search(name).includes(term) || code.toLowerCase() === term,
  );
  return (
    <>
      <label className="mx-3 mb-1 flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-hairline px-2 focus-within:border-ink-secondary">
        <Search size={15} aria-hidden="true" className="text-ink-secondary" />
        <input
          type="search"
          className="min-w-0 flex-1 bg-transparent text-sm touch:text-base"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("settings.search")}
          aria-label={panelCopy().country}
        />
      </label>
      <div key={term} className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-2" data-region-list="">
        {matches.map(({ code, name }) => (
          <button
            key={code}
            type="button"
            data-region={code}
            aria-pressed={code === region}
            onClick={() => choose(code)}
            className={row + " w-full justify-between text-sm aria-pressed:bg-ink/[0.06]"}
          >
            <bdi>{name}</bdi>
            {region === code && <Check size={15} aria-hidden="true" />}
          </button>
        ))}
        {!matches.length && (
          <button type="button" className={row + " w-full text-sm"} onClick={() => setQuery("")}>
            <X size={14} aria-hidden="true" />
            {t("chat.find.noResults")}
          </button>
        )}
      </div>
    </>
  );
}

function Feed({
  busy,
  save,
  lang,
  data,
  retry,
}: {
  lang: Edition;
  data?: Bulletin;
  busy: boolean;
  save: (action: Action, choices?: Choices) => void;
  retry: () => void;
}) {
  return (
    <>
      {data?.tip && (
        <details className="mx-2 mt-1 rounded-lg px-2 py-1 text-sm">
          <summary className="min-h-8 cursor-pointer py-1 font-medium text-accent touch:min-h-11">
            {t("personalUpdates.tipForYou")}
          </summary>
          <p className="pb-1">{data.questionHint ? (questionGuidance(data.tipKind)?.tip ?? data.tip) : data.tip}</p>
          {data.profile?.settings.questions && data.questionHint && data.tipKind && (
            <CopyTwinTip key={data.tipKind} id={data.tipKind} />
          )}
        </details>
      )}
      <div className="px-2 py-1" aria-busy={!data} aria-live="polite" data-feed="news">
        {!data ? (
          <div className="space-y-4 px-1 py-3" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((n) => (
              <div key={n} className="h-3 w-11/12 rounded bg-ink/[0.06] even:w-3/4" />
            ))}
          </div>
        ) : data.stories.length ? (
          <ul className="divide-y divide-hairline">
            {data.stories.map((story) => (
              <li key={story.href} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center">
                <a
                  data-pinned={story.pinned || undefined}
                  className={
                    row + " min-w-0 py-1.5 text-sm leading-5 " + (story.pinned ? "font-semibold" : "font-normal")
                  }
                  href={story.href}
                  title={
                    story.reason === "activity"
                      ? t("personalUpdates.basedOnRecentActivity")
                      : story.reason === "follow"
                        ? t("personalUpdates.topicYouFollow")
                        : story.title
                  }
                  onClick={() => {
                    if (story.topic) logSubject(story.topic, "open");
                    if (story.guide) trackGuide(story.guide, lang);
                  }}
                  {...external}
                >
                  <span
                    dir="auto"
                    className={
                      story.pinned
                        ? "line-clamp-3 min-w-0 flex-1 text-balance [overflow-wrap:anywhere]"
                        : "line-clamp-2 min-w-0 flex-1 text-balance [overflow-wrap:anywhere]"
                    }
                  >
                    {story.title}
                  </span>
                  {story.pinned && (
                    <>
                      <Pin size={16} className="shrink-0 text-accent" fill="currentColor" aria-hidden="true" />
                      <span className="sr-only">{t("task.pinned")} </span>
                    </>
                  )}
                </a>
                {data.profile?.settings.enabled && (
                  <UpdateFeedback story={story} profile={data.profile} busy={busy} save={save} />
                )}
              </li>
            ))}
          </ul>
        ) : data.signIn ? (
          <button
            type="button"
            className={row + " w-full justify-center text-sm"}
            onClick={() => {
              void window.ogb?.personalAccount?.open();
            }}
          >
            {t("personalUpdates.signInToStartupbot")}
          </button>
        ) : data.profile?.settings.mute.length ? (
          <p className="py-4 text-sm">{t("personalUpdates.noMatchesAdjustYourTopics")}</p>
        ) : (
          <button type="button" onClick={retry} className={row + " w-full justify-center text-sm text-ink-secondary"}>
            <RefreshCw size={14} aria-hidden="true" />
            {t("settings.profile.retry")}
          </button>
        )}
      </div>
      <a
        className="flex min-h-9 shrink-0 flex-wrap items-center justify-center gap-1 border-t border-hairline px-2 text-[13px] font-medium text-ink-secondary hover:text-ink hover:underline touch:min-h-11"
        {...external}
        href={siteHome("news", lang)}
        dir="ltr"
      >
        news.startupbot.ai · <bdi>{editionName(lang)}</bdi>
        <ArrowUpRight size={14} aria-hidden="true" />
      </a>
    </>
  );
}

export function BrowserWhatsNew({ mobile = false }: { mobile?: boolean }) {
  const locale = useSyncExternalStore(subscribeLocale, activeLocale);
  const uiLang = copyFor(locale);
  const copy = panelCopy();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const tabbing = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [editing, edit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [region, setRegion] = useState(readRegion);
  const lang = feedEdition(region, uiLang);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; data: Bulletin }>();
  const key = [lang, region, revision].join("/");
  const data = result?.key === key ? result.data : undefined;
  const detected = result?.data.detected ?? null;
  const code = region === "auto" ? detected : region === "world" ? null : region;
  const country = useMemo(() => {
    if (region === "world") return copy.world;
    return code ? new Intl.DisplayNames([uiLang], { type: "region" }).of(code) || code : copy.auto;
  }, [region, uiLang, code, copy]);

  function cancel() {
    window.clearTimeout(timer.current);
  }
  function dismiss() {
    cancel();
    edit(false);
    setError(false);
    setResult(undefined);
    setOpen(false);
    setChoosing(false);
  }
  usePopoverDismiss(open, root, dismiss);
  useEffect(() => cancel, []);
  useEffect(() => {
    const reset = () => {
      forgetUpdates();
      dismiss();
    };
    const off = window.ogb?.personalAccount?.onChange?.(reset);
    window.addEventListener("pagehide", reset);
    return () => {
      off?.();
      forgetUpdates();
      window.removeEventListener("pagehide", reset);
    };
  }, []);
  async function save(action: Action, choices?: Choices) {
    if (!data?.profile || busy) return;
    setBusy(true);
    try {
      await updateChoices(data.profile, action, choices);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
      edit(false);
      setRevision((n) => n + 1);
    }
  }

  useEffect(() => {
    if (!open || !lang) return;
    const controller = new AbortController();
    getBulletin(lang, region, controller.signal, revision > 0)
      .then((value) => {
        if (!controller.signal.aborted) {
          activate(value.profile);
          setResult({ key, data: value });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          forgetUpdates();
          setResult({ key, data: { stories: [], detected: null } });
        }
      });
    return () => controller.abort();
  }, [open, key, lang, region, revision]);

  useLayoutEffect(() => {
    if (!open) return;
    const card = panel.current!,
      anchor = trigger.current!;
    const sidebar = anchor.closest<HTMLElement>("[data-sidebar-root]");
    // Keep tab order next to Download while escaping sidebar clipping and transforms.
    if (card.showPopover && !card.matches(":popover-open")) card.showPopover();
    function place() {
      const rect = anchor.getBoundingClientRect();
      if (!rect.width) {
        dismiss();
        return;
      }
      const position = updatesPlacement(innerWidth, sidebar?.getBoundingClientRect(), rect, document.dir === "rtl");
      card.style.width = position.width + "px";
      card.style.left = position.left + "px";
      const below = rect.top < innerHeight / 2;
      card.style.top = below ? rect.bottom + 4 + "px" : "auto";
      card.style.bottom = below ? "auto" : innerHeight - rect.top + 4 + "px";
      const room = below ? innerHeight - rect.bottom : rect.top;
      card.style.maxHeight = Math.max(0, Math.min(456, room - 12)) + "px";
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (editing) {
        edit(false);
      } else if (choosing) {
        setChoosing(false);
        picker.current?.focus({ preventScroll: true });
      } else {
        if (card.contains(document.activeElement)) anchor.focus({ preventScroll: true });
        dismiss();
      }
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    if (sidebar) observer.observe(sidebar);
    window.addEventListener("resize", place);
    window.addEventListener("keydown", escape, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open, lang, choosing, editing]);

  function changeRegion(next: string) {
    setRegion(next);
    rememberRegion(next);
    setChoosing(false);
    picker.current?.focus({ preventScroll: true });
  }
  // WebKit can focus the surrounding sidebar before a tap reaches its button.
  // Outside pointer events are already handled by usePopoverDismiss.
  return (
    <div
      ref={root}
      className="flex shrink-0 items-center"
      onPointerEnter={(event) => {
        cancel();
        if (!mobile && !open && event.pointerType === "mouse")
          timer.current = window.setTimeout(() => setOpen(true), 200);
      }}
      onPointerLeave={(event) => {
        cancel();
        if (!mobile && event.pointerType === "mouse" && !choosing && !editing)
          timer.current = window.setTimeout(() => {
            if (!root.current?.contains(document.activeElement)) dismiss();
          }, 240);
      }}
      onKeyDownCapture={(event) => {
        tabbing.current = event.key === "Tab";
      }}
      onPointerDownCapture={() => {
        tabbing.current = false;
      }}
      onBlur={(event) => {
        if (tabbing.current && !root.current?.contains(event.relatedTarget)) dismiss();
        tabbing.current = false;
      }}
    >
      <button
        type="button"
        ref={trigger}
        title={open ? undefined : copy.title}
        aria-label={copy.title}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-whats-new=""
        className={icon + " aria-expanded:bg-ink/[0.08] aria-expanded:text-ink" + (mobile ? " size-11!" : "")}
        onClick={() => {
          cancel();
          if (open) dismiss();
          else setOpen(true);
        }}
      >
        {mobile ? <MoreHorizontal size={20} aria-hidden="true" /> : <Newspaper size={17} aria-hidden="true" />}
      </button>
      {open && (
        <div
          ref={panel}
          id={id}
          popover="manual"
          role="region"
          aria-label={copy.title}
          data-whats-new-panel=""
          className={
            "popover-surface @container/updates fixed inset-auto z-50 m-0 flex box-border flex-col overflow-hidden rounded-xl border border-hairline p-0 text-ink [overflow-wrap:anywhere] " +
            (editing || choosing ? "h-[456px]" : "h-auto")
          }
        >
          <div className="flex min-h-12 shrink-0 items-center gap-1 px-2 @max-[18rem]/updates:[--spacing:4px] @max-[18rem]/updates:[&>button]:min-h-11!">
            <h2 className="min-w-0 flex-1 ps-2 text-[15px] font-semibold leading-5">
              {choosing ? copy.country : copy.title}
            </h2>
            {data?.profile && !choosing && (
              <button
                type="button"
                className={icon}
                aria-label={t("personalUpdates.personalize")}
                aria-expanded={editing}
                onClick={() => edit(!editing)}
              >
                <SlidersHorizontal size={16} />
              </button>
            )}
            {!editing && !choosing && !!data?.stories.length && (
              <button type="button" className="ui-icon-button size-11 shrink-0" disabled={busy}
                aria-label={t("organization.refresh")} title={t("organization.refresh")}
                onClick={() => setRevision(n => n + 1)}>
                <RefreshCw size={16} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              hidden={editing}
              ref={picker}
              data-market=""
              aria-expanded={choosing}
              aria-label={copy.country + " · " + country}
              title={choosing ? undefined : country}
              onClick={() => setChoosing(!choosing)}
              className="ui-button ui-button-ghost min-w-0 max-w-[46%] @max-[15rem]/updates:w-11 gap-1! px-2! text-ink-secondary touch:min-h-11!"
            >
              {choosing ? (
                <ArrowLeft className="rtl:rotate-180" size={15} aria-hidden="true" />
              ) : (
                <>
                  <MapPin size={14} className="shrink-0" aria-hidden="true" />
                  <span className="truncate @max-[15rem]/updates:sr-only">{country}</span>
                </>
              )}
            </button>
            <button
              type="button"
              className={icon}
              aria-label={t("common.close")}
              onClick={() => {
                trigger.current?.focus();
                dismiss();
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          {error && (
            <p className="px-3 text-sm text-danger" role="alert">
              {t("personalUpdates.couldNotSaveReviewYour")}
            </p>
          )}
          {editing && data?.profile ? (
            <UpdateChoices profile={data.profile} busy={busy} close={() => edit(false)} save={save} />
          ) : choosing ? (
            <RegionList lang={uiLang} region={region} detected={detected} choose={changeRegion} />
          ) : (
            <div key={key} className="min-h-0 flex-auto overflow-y-auto overscroll-contain">
              {data?.profile && !data.profile.settings.dismissed && (
                <div className="flex flex-wrap items-center justify-center @max-[18rem]/updates:[--spacing:4px]">
                  <button
                    type="button"
                    onClick={() => edit(true)}
                    className="ui-button ui-button-ghost h-auto! whitespace-normal! px-2! text-accent touch:min-h-11!"
                  >
                    {t("personalUpdates.chooseYourInterests")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => save("later")}
                    className="ui-button ui-button-ghost px-2! touch:min-h-11!"
                  >
                    {t("personalUpdates.notNow")}
                  </button>
                </div>
              )}
              {lang ? <Feed save={save} busy={busy} lang={lang} data={data} retry={() => setRevision((n) => n + 1)} /> :
                <p role="status" className="p-4 text-sm text-ink-secondary">{t("chat.find.noResults")}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
