import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { activeLocale, subscribeLocale, t } from "@/lib/i18n";
import { copyFor, isArticle, siteHome, type Story } from "@/lib/browser-whats-new";
import { accountActivityAllowed, onUsageDataChange } from "@/lib/usage-data";
import { discoveryRequest, syncActivity, forgetUpdates, type Profile } from "@/lib/discovery";

// Keep delivery separate from the popover. Collapsing the rail must not change a subscription.
export function ArticleAlerts() {
  const lang = copyFor(useSyncExternalStore(subscribeLocale, activeLocale));
  const [alert, setAlert] = useState<Story>();
  useEffect(() => {
    if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1" && !window.ogb?.personalAccount?.discovery) return;
    let timer: number,
      hide: number,
      last = 0;
    let pending: AbortController | undefined;
    let notification: Notification | undefined;
    function cancel() {
      pending?.abort();
      pending = undefined;
      window.clearTimeout(timer);
      window.clearTimeout(hide);
      if (notification) {
        notification.onerror = null;
        notification.onclick = null;
        notification.close();
        notification = undefined;
      }
      setAlert(undefined);
    }
    function show(story: Story) {
      if (
        !story.title ||
        !["news", "blog"].some((site) => isArticle(story.href, siteHome(site as "news" | "blog", lang) + site + "/"))
      )
        return;
      const fallback = () => {
        setAlert(story);
        window.clearTimeout(hide);
        hide = window.setTimeout(() => setAlert(undefined), 12000);
      };
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          notification = new Notification("StartupBot", { body: story.title, tag: "startupbot-updates", silent: true });
          notification.onclick = () => window.open(story.href, "_blank", "noopener,noreferrer");
          notification.onerror = fallback;
          return;
        } catch {
          /* Mobile browsers may require a service worker. */
        }
      }
      fallback();
    }
    async function poll() {
      if (!accountActivityAllowed() || document.visibilityState !== "visible" || !document.hasFocus() || pending)
        return;
      window.clearTimeout(timer);
      const wait = last + 60000 - Date.now();
      if (wait > 0) {
        timer = window.setTimeout(poll, wait);
        return;
      }
      last = Date.now();
      const request = new AbortController();
      pending = request;
      let delay = 60000;
      try {
        const result = (await discoveryRequest({ action: "next", lang }, request.signal)) as {
          subscribed: boolean;
          profile?: Profile;
          story?: Story;
        } | null;
        if (!request.signal.aborted) syncActivity(result?.profile);
        if (!request.signal.aborted && result?.story) show(result.story);
        if (!result?.subscribed) delay = 180000;
      } catch {
        if (!request.signal.aborted) forgetUpdates();
        /* A failed check must not interrupt chat or trigger a login prompt. */
      } finally {
        if (!request.signal.aborted) {
          pending = undefined;
          timer = window.setTimeout(poll, delay);
        }
      }
    }
    function restart() {
      forgetUpdates();
      cancel();
      last = 0;
      void poll();
    }
    function visibility() {
      if (document.hidden) {
        forgetUpdates();
        last = 0;
        cancel();
      } else void poll();
    }
    // The issuer counts active days on "next" even without an alert subscription.
    let allowed = accountActivityAllowed();
    const unsubscribePrivacy = onUsageDataChange(() => {
      if (allowed === accountActivityAllowed()) return;
      allowed = accountActivityAllowed();
      restart();
    });
    const off = window.ogb?.personalAccount?.onChange?.(restart);
    window.addEventListener("startupbot:updates-changed", restart);
    window.addEventListener("focus", poll);
    window.addEventListener("pagehide", cancel);
    document.addEventListener("visibilitychange", visibility);
    timer = window.setTimeout(poll, 3500);
    return () => {
      forgetUpdates();
      unsubscribePrivacy();
      off?.();
      cancel();
      window.removeEventListener("startupbot:updates-changed", restart);
      window.removeEventListener("focus", poll);
      window.removeEventListener("pagehide", cancel);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [lang]);
  if (!alert) return null;
  return createPortal(
    <div
      role="status"
      className="fixed z-50 top-[max(env(safe-area-inset-top),12px)] end-3 flex w-[min(360px,calc(100vw-24px))] items-center rounded-xl border border-hairline bg-app p-2 text-ink shadow-lg"
    >
      <a
        href={alert.href}
        className="min-w-0 flex-1 px-2 py-1 text-sm font-medium"
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => setAlert(undefined)}
      >
        <bdi className="line-clamp-2">{alert.title}</bdi>
      </a>
      <button className="ui-icon-button size-11!" aria-label={t("common.close")} onClick={() => setAlert(undefined)}>
        <X size={16} />
      </button>
    </div>,
    document.body,
  );
}
