import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
  BookOpenText,
  Check,
  Globe2,
  Newspaper,
  Radio,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { usePopoverDismiss } from "@/hooks/use-popover-dismiss";
import { CopyTwinTip } from "./TwinSuggestions";
import { activeLocale, subscribeLocale, t } from "@/lib/i18n";
import {
  copyFor,
  getBulletin,
  readRegion,
  rememberRegion,
  siteHome,
  type Bulletin,
  type Edition,
} from "@/lib/browser-whats-new";
import labels from "../../shared/browser-whats-new.json";
import regions from "../../shared/browser-regions.json";

const icon = "ui-icon-button ui-button-ghost shrink-0 touch:size-11!";
const external = { target: "_blank", rel: "noopener noreferrer" };
const row =
  "flex min-h-10 touch:min-h-11 items-center gap-2 rounded-lg px-2 text-start hover:bg-ink/[0.06] focus-visible:bg-ink/[0.06]";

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
      { code: "auto", name: labels[lang].auto + (detected ? " · " + names.of(detected) : "") },
      { code: "world", name: labels[lang].world },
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
          aria-label={labels[lang].country}
        />
      </label>
      <div key={term} className="min-h-0 overflow-y-auto overscroll-contain px-1.5 pb-2" data-region-list="">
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

type Site = "blog" | "news";

function Feed({
  busy,
  save,
  lang,
  data,
  retry,
  site,
  select,
}: {
  lang: Edition;
  data?: Bulletin;
  busy: boolean;
  save: (action: Action, choices?: Choices) => void;
  retry: () => void;
  site: Site;
  select: (site: Site) => void;
}) {
  const id = useId();
  const tabs = useRef<HTMLDivElement>(null);
  const copy = labels[lang];
  return (
    <>
      <div
        ref={tabs}
        role="tablist"
        aria-label={copy.title}
        className="mx-3 flex shrink-0 items-stretch gap-1 rounded-lg bg-ink/[0.05] p-1"
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "blog" : event.key === "End" ? "news" : site === "blog" ? "news" : "blog";
          select(next);
          tabs.current?.querySelector<HTMLButtonElement>('[data-site="' + next + '"]')?.focus();
        }}
      >
        {(["blog", "news"] as const).map((key) => {
          const Icon = key === "blog" ? BookOpenText : Radio;
          return (
            <button
              type="button"
              role="tab"
              data-site={key}
              key={key}
              id={id + key}
              aria-selected={key === site}
              aria-controls={id + key + "-stories"}
              tabIndex={key === site ? 0 : -1}
              onClick={() => select(key)}
              className="flex min-h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-1 py-1 text-[13px] font-medium leading-4 text-ink-secondary hover:text-ink aria-selected:bg-app aria-selected:text-ink touch:min-h-11"
            >
              <Icon size={15} className={key === site ? "shrink-0 text-accent" : "shrink-0"} aria-hidden="true" />
              <span className="[overflow-wrap:anywhere]">{copy[key]}</span>
            </button>
          );
        })}
      </div>
      {site === "blog" && data?.tip && (
        <details className="mx-3 mt-1 max-h-[40%] shrink-0 overflow-auto rounded-lg px-2 py-1 text-sm">
          <summary className="cursor-pointer py-1 font-medium text-accent">
            {lang === "vi" ? "Mẹo cho bạn" : "Tip for you"}
          </summary>
          <p className="pb-1">{data.tip}</p>
          {data.profile?.settings.questions && data.questionHint && data.tipKind && (
            <CopyTwinTip key={data.tipKind} id={data.tipKind} vi={lang === "vi"} />
          )}
        </details>
      )}
      {(["blog", "news"] as const).map((key) => (
        <div
          hidden={key !== site}
          key={key}
          role="tabpanel"
          aria-labelledby={id + key}
          id={id + key + "-stories"}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-1"
          aria-busy={!data}
          aria-live="polite"
          data-feed={key}
        >
          {key !== site ? null : !data ? (
            <div className="space-y-4 px-1 py-3" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((n) => (
                <div key={n} className="h-3 w-11/12 rounded bg-ink/[0.06] even:w-3/4" />
              ))}
            </div>
          ) : data[key].length ? (
            <ul className="divide-y divide-hairline">
              {data[key].map((story) => (
                <li key={story.href} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center">
                  <a
                    className={row + " -mx-1 py-1.5 text-sm font-medium leading-5"}
                    href={story.href}
                    title={
                      story.reason === "activity"
                        ? lang === "vi"
                          ? "Theo hoạt động gần đây"
                          : "Based on recent activity"
                        : story.reason === "follow"
                          ? lang === "vi"
                            ? "Chủ đề bạn theo dõi"
                            : "Topic you follow"
                          : story.title
                    }
                    onClick={() => {
                      if (story.topic) logSubject(story.topic, "open");
                      if (story.guide) trackGuide(story.guide, lang);
                    }}
                    {...external}
                  >
                    <span dir="auto" className="line-clamp-2 [overflow-wrap:anywhere]">
                      {story.title}
                    </span>
                  </a>
                  {data.profile?.settings.enabled && (
                    <UpdateFeedback story={story} profile={data.profile} vi={lang === "vi"} busy={busy} save={save} />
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
              {lang === "vi" ? "Đăng nhập StartupBot" : "Sign in to StartupBot"}
            </button>
          ) : data.profile?.settings.mute.length ? (
            <p className="py-4 text-sm">
              {lang === "vi" ? "Không có bài phù hợp. Hãy chỉnh chủ đề." : "No matches. Adjust your topics."}
            </p>
          ) : (
            <button type="button" onClick={retry} className={row + " w-full justify-center text-sm text-ink-secondary"}>
              <RefreshCw size={14} aria-hidden="true" />
              {t("settings.profile.retry")}
            </button>
          )}
        </div>
      ))}
      <a
        className="flex min-h-9 shrink-0 items-center justify-center gap-1 border-t border-hairline text-[13px] font-medium text-ink-secondary hover:text-ink hover:underline touch:min-h-11"
        {...external}
        href={siteHome(site, lang)}
        dir="ltr"
      >
        {site}.startupbot.ai
        <ArrowUpRight size={14} aria-hidden="true" />
      </a>
    </>
  );
}

export function BrowserWhatsNew({ mobile = false }: { mobile?: boolean }) {
  const locale = useSyncExternalStore(subscribeLocale, activeLocale);
  const lang = copyFor(locale);
  const copy = labels[lang];
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const tabbing = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [site, setSite] = useState<Site>("blog");
  const [editing, edit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [region, setRegion] = useState(readRegion);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; data: Bulletin }>();
  const key = [lang, region, revision].join("/");
  const data = result?.key === key ? result.data : undefined;
  const detected = result?.data.detected ?? null;
  const code = region === "auto" ? detected : region === "world" ? null : region;
  const country = useMemo(() => {
    if (region === "world") return copy.world;
    return code ? new Intl.DisplayNames([lang], { type: "region" }).of(code) || code : copy.auto;
  }, [region, lang, code, copy]);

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
    if (!open) return;
    const controller = new AbortController();
    getBulletin(lang, region, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          activate(value.profile);
          setResult({ key, data: value });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          forgetUpdates();
          setResult({ key, data: { blog: [], news: [], detected: null } });
        }
      });
    return () => controller.abort();
  }, [open, key, lang, region]);

  useLayoutEffect(() => {
    if (!open) return;
    const card = panel.current!,
      anchor = trigger.current!;
    // Keep tab order next to Download while escaping sidebar clipping and transforms.
    if (card.showPopover && !card.matches(":popover-open")) card.showPopover();
    function place() {
      const rect = anchor.getBoundingClientRect();
      if (!rect.width) {
        dismiss();
        return;
      }
      const edge = document.dir === "rtl" ? rect.right - card.offsetWidth : rect.left;
      card.style.left = Math.max(10, Math.min(edge, innerWidth - card.offsetWidth - 10)) + "px";
      const below = rect.top < innerHeight / 2;
      card.style.top = below ? rect.bottom + 4 + "px" : "auto";
      card.style.bottom = below ? "auto" : innerHeight - rect.top + 4 + "px";
      const room = below ? innerHeight - rect.bottom : rect.top;
      card.style.maxHeight = Math.max(0, Math.min(420, room - 14)) + "px";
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
          className="popover-surface fixed inset-auto z-50 m-0 flex h-[406px] w-[min(348px,calc(100vw-20px))] touch:h-[420px] flex-col overflow-hidden rounded-xl border border-hairline p-0 text-ink"
        >
          <div className="flex min-h-12 shrink-0 items-center gap-1 px-2">
            <h2 className="min-w-0 flex-1 ps-2 text-[15px] font-semibold leading-5">
              {choosing ? copy.country : copy.title}
            </h2>
            {data?.profile && !choosing && (
              <button
                type="button"
                className={icon}
                aria-label={lang === "vi" ? "Cá nhân hóa" : "Personalize"}
                aria-expanded={editing}
                onClick={() => edit(!editing)}
              >
                <SlidersHorizontal size={16} />
              </button>
            )}
            <button
              type="button"
              hidden={editing}
              ref={picker}
              data-market=""
              aria-expanded={choosing}
              aria-label={copy.country + " · " + country}
              onClick={() => setChoosing(!choosing)}
              className="ui-button ui-button-ghost max-w-[46%] gap-1! px-2! text-ink-secondary touch:min-h-11!"
            >
              {choosing ? (
                <ArrowLeft className="rtl:rotate-180" size={15} aria-hidden="true" />
              ) : (
                <>
                  <Globe2 size={14} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{country}</span>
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
              {lang === "vi" ? "Chưa lưu được. Kiểm tra lại tùy chọn." : "Could not save. Review your choices."}
            </p>
          )}
          {!editing && !choosing && data?.profile && !data.profile.settings.dismissed && (
            <div className="flex flex-wrap items-center justify-center">
              <button type="button" onClick={() => edit(true)} className="ui-button ui-button-ghost mx-2 text-accent">
                {lang === "vi" ? "Chọn chủ đề bạn quan tâm" : "Choose your interests"}
              </button>
              <button type="button" disabled={busy} onClick={() => save("later")} className="ui-button ui-button-ghost">
                {lang === "vi" ? "Để sau" : "Not now"}
              </button>
            </div>
          )}
          {editing && data?.profile ? (
            <UpdateChoices
              vi={lang === "vi"}
              profile={data.profile}
              busy={busy}
              close={() => edit(false)}
              save={save}
            />
          ) : choosing ? (
            <RegionList lang={lang} region={region} detected={detected} choose={changeRegion} />
          ) : (
            <Feed
              save={save}
              busy={busy}
              site={site}
              select={setSite}
              lang={lang}
              data={data}
              retry={() => setRevision((n) => n + 1)}
            />
          )}
        </div>
      )}
    </div>
  );
}
