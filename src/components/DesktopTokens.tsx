import { quotaText, quotaUsedText } from "@/lib/quota-display";
import { useState, useEffect } from "react";
import { intlLocale, t } from "@/lib/i18n";
import { NEAR_LIMIT_PERCENT } from "../../shared/limit-reset";
import { api } from "@/state/store";
import type { UsageCapView } from "./UsageCaps";

type Daily = { total: {input: number; output: number; turns: number; unmeasuredTurns?: number; hasPartialTokens?: boolean}; caps?: UsageCapView };
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const format = (n: number) => n.toLocaleString(intlLocale());

export function DesktopTokens({ refresh, compact = false }: { refresh: boolean; compact?: boolean }) {
  const [data, setData] = useState<Daily>();
  const [showTokens, setShowTokens] = useState(false);
  useEffect(() => {
    if (refresh) { setData(undefined); return; }
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const load = (background = true) => {
      clearTimeout(timer);
      controller?.abort();
      if (document.visibilityState === "hidden") { setData(undefined); return; }
      controller = new AbortController();
      const { signal } = controller;
      const now = Date.now();
      const day = new Date(now).toISOString().slice(0, 10);
      void api<Daily>("/api/usage?groupBy=engine&from=" + day + "&to=" + day, { signal, background, timeoutMs: 15_000, cache: "no-store" })
        .then(result => {
          if (signal.aborted) return;
          const until = Math.min(60_000, 86_400_000 - now % 86_400_000,
            ...(result.caps?.caps ?? []).map(c => c.resetsAt - now).filter(ms => ms > 0));
          if (Date.now() < now + until) setData(result);
          timer = setTimeout(() => {
            // Preserve keyboard focus during a normal poll. Expired caps and UTC rollovers must clear first.
            if (day !== new Date().toISOString().slice(0, 10) ||
                result.caps?.caps.some(c => c.resetsAt > now && c.resetsAt <= Date.now())) setData(undefined);
            load();
          }, Math.max(0, now + until - Date.now()));
        }).catch(() => {
          if (signal.aborted) return;
          setData(undefined);
          timer = setTimeout(load, 60_000);
        });
    };
    const visibility = () => load();
    document.addEventListener("visibilitychange", visibility);
    load(false);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      controller?.abort();
      clearTimeout(timer);
    };
  }, [refresh]);
  const row = data?.total;
  const caps = currentTokenCaps(data?.caps);
  const lowerBound = row && (row.unmeasuredTurns == null ? row.turns > 1 : row.unmeasuredTurns > 0);
  const stops = data?.caps?.stops;
  const stopText = stops === "unattended" ? t("usage.caps.stopsUnattended")
    : stops === "everything" ? t("usage.caps.stopsEverything") : null;
  const nearCap = caps.some(c => c.used / c.limit * 100 >= NEAR_LIMIT_PERCENT);
  const measured = row && count(row.turns) && row.turns > 0 && count(row.input) && count(row.output) && count(row.input + row.output) &&
    (row.unmeasuredTurns == null ? row.input + row.output > 0 : count(row.unmeasuredTurns) &&
      row.unmeasuredTurns <= row.turns && (row.unmeasuredTurns < row.turns || row.hasPartialTokens || row.input + row.output > 0));
  if (refresh || (!measured && !caps.length)) return null;
  if (compact) return caps.length ? <div className="border-b border-ink/10 pb-2">
    <TokenLimits caps={caps} compact />
    {nearCap && stopText && <div role="status">{stopText}</div>}
  </div> : measured ? <div className="border-b border-ink/10 pb-2 tabular-nums">
    <strong>StartupBot · {t("usage.allBots")}</strong>
    <div>{t("chat.day.today")} · UTC · <bdi>{lowerBound && "≥ "}{t("chat.usage.tokens", { tokens: format(row.input + row.output) })}</bdi></div>
  </div> : null;
  return <div className="space-y-1 border-b border-ink/10 pb-2 tabular-nums">
    {caps.length > 0 && <TokenLimits caps={caps} />}
    {measured && <strong className="block pt-1">{!caps.length && "StartupBot · "}{t("usage.allBots")}</strong>}
    {measured && <details open={showTokens} onToggle={event => setShowTokens(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1 hover:text-accent-text">
        <span>{t("chat.day.today")} · UTC</span>
        <bdi className="ms-1 font-semibold">{lowerBound && "≥ "}{t("chat.usage.tokens", {tokens: format(row.input + row.output)})}</bdi>
      </summary>
      {lowerBound && <div>{t("chat.usage.captionEngine")}
        {row.unmeasuredTurns != null && <> · {row.turns - row.unmeasuredTurns} / {row.turns}</>}
      </div>}
      <div className="text-ink-secondary">{t("chat.usage.inputShort", {tokens: (lowerBound ? "≥ " : "") + format(row.input)})} · {t("chat.usage.output", {tokens: (lowerBound ? "≥ " : "") + format(row.output)})}</div>
    </details>}
    {caps.length > 0 && stopText && (nearCap
      ? <div role="status" className="pt-1 font-medium">{t("usage.caps.stops")} · {stopText}</div>
      : <details><summary className="cursor-pointer py-1">{t("usage.caps.stops")}</summary>{stopText}</details>)}
  </div>;
}


// These are owner-configured workspace limits, independent of paid entitlements and API windows.
function currentTokenCaps(view?: UsageCapView | null) {
  return view?.caps.filter(c => c.scope === "server" && c.unit === "tokens" && count(c.used) &&
    count(c.limit) && c.limit > 0 && (c.period === "day" || c.period === "month") &&
    count(c.resetsAt) && c.resetsAt <= 8.64e15 && c.resetsAt > Date.now()) ?? [];
}

function TokenLimits({ caps, compact }: { caps: UsageCapView["caps"]; compact?: boolean }) {
  return <section data-startupbot-limits="" className="tabular-nums [overflow-wrap:anywhere]">
    <strong>StartupBot · {t("usage.caps.title")}</strong>
    {caps.map(c => <div key={c.id} className="pt-1">
      {t(c.period === "day" ? "usage.caps.dailyTokens" : "usage.caps.monthlyTokens")}
      <div>{t("planUsage.used", {used: c.used > c.limit ? quotaText(100 * c.used / c.limit) : quotaUsedText(100 * (c.limit - c.used) / c.limit)})} · {t("planUsage.left", {remaining: quotaText(100 * Math.max(0, c.limit - c.used) / c.limit)})}</div>
      {!compact && <div className="font-medium">{t("mobileChat.commercialRemaining")} · <bdi>{format(Math.max(0, c.limit - c.used))} / {format(c.limit)}</bdi></div>}
      <time className="text-ink-secondary" dateTime={new Date(c.resetsAt).toISOString()}>
        {t("limits.resets", { time: new Date(c.resetsAt).toLocaleString(intlLocale(), { dateStyle: "medium", timeStyle: "short" }) })}
      </time>
    </div>)}
  </section>;
}

export function WorkspaceLimits({ view }: { view?: UsageCapView | null }) {
  const caps = currentTokenCaps(view);
  if (!caps.length) return null;
  return <div className="rounded-2xl border border-hairline bg-card px-4 py-3 text-sm">
    <TokenLimits caps={caps} />
  </div>;
}
