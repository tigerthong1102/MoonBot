import { usageScope, usePaidScope } from "@/lib/paid-usage-scope";
import { PHONE_USAGE_LAYOUT, useMediaQuery } from "@/lib/use-media-query";
import { useEffect, useState } from "react";
import { QuotaControl } from "./QuotaControl";
import { isLocalSelection, modelLimit, quotaExpiry, quotaText, quotaUsedText } from "@/lib/quota-display";
import { useAdvancedMode } from "@/lib/interface-mode";
import { isPlaceId } from "../../shared/place-ids";
import { ApiQuota } from "./ApiQuota";
import { DesktopTokens } from "./DesktopTokens";
export { isLocalSelection, modelLimit, quotaText } from "@/lib/quota-display";
import { formatResetDistance } from "@/lib/reset-distance";
import { nextPlanTickDelay } from "@/lib/plan-reset-duration";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { limitsCheckedAt, loadLimits, resetTime, useEngineLimits, usageTone, windowLabel, type EngineLimit } from "@/lib/limit-resets";
import { currentTaskBot } from "@/state/current-task-bot";
import { newChatBot, newChatThreadId } from "@/state/new-chat";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";

export function quotaReading(limit: EngineLimit, checked: number, now: number) {
  const { usedPercent: used, resetsAt: reset } = limit;
  const expires = quotaExpiry(limit, checked, now);
  if (expires === null) return null;
  const tone = usageTone(limit);
  const left = tone === "out" ? 0 : 100 - used!;
  const label = [
    limit.meter ? t("limits.meterName", { engine: limit.name, meter: limit.meter }) : limit.name,
    !limit.held && limit.window && windowLabel(limit.window),
    limit.held ? t("pause.badge") : tone === "out" ? t("limits.windowAtLimit") : t("planUsage.left", { remaining: quotaText(left) }),
    reset !== null && t("limits.resets", { time: resetTime(reset, now) }),
  ].filter(Boolean).join(" · ");
  return { left, tone, label, expires };
}

// An undated full window can make aggregate recovery unknown. Each row keeps its own clock.
export function quotaWindowRows(limit: EngineLimit, checked: number, now: number, overall = quotaReading(limit, checked, now)) {
  if (!overall) return [];
  if (limit.windows?.length) return limit.windows.flatMap(row => {
    const value = quotaReading({ ...limit, ...row, held: false, blocked: row.usedPercent >= 100 }, checked, now);
    return value ? [{ ...value, reset: row.resetsAt, window: row.window }] : [];
  });
  return limit.held ? [] : [{ ...overall, reset: limit.resetsAt, window: limit.window ?? "other" as const }];
}

export function AccountQuota() {
  // A collapsed desktop rail can survive a rotation into the phone layout.
  return useMediaQuery(PHONE_USAGE_LAYOUT) ? null : <SidebarQuota />;
}

function SidebarQuota() {
  const advanced = useAdvancedMode();
  const dispatch = useStoreDispatch();
  const bot = useStoreSelector(state => {
    if (!state.connected || state.config?.team || state.activeView !== "chat" ||
        state.groups.some(g => g.id === state.selectedId)) return;
    const bot = state.bots.find(b => b.id === state.selectedId) ?? (!state.selectedId ? state.bots[0] : undefined);
    if (!bot || bot.hidden || isPlaceId(bot.id)) return;
    return bot;
  });
  const scope = useStoreSelector(state => {
    if (!bot) return;
    return state.newChat?.botId === bot.id
      ? usageScope(bot.id, newChatThreadId(bot.id), state.newChat.session)
      : usageScope(bot.id, bot.switchingTo ?? bot.threadId);
  });
  const paid = usePaidScope(scope);
  const selection = useStoreSelector(state => {
    if (!bot) return;
    if (state.newChat?.botId === bot.id) return newChatBot(bot, state.newChat).modelSelection;
    return currentTaskBot(bot, bot.switchingTo ?? bot.threadId).modelSelection;
  });
  const engine = useStoreSelector(state => {
    const id = selection?.instanceId;
    if (!id) return;
    const instance = state.instances.find(item => item.instanceId === id);
    if (instance?.snapshot.state !== "available" || instance.snapshot.authenticated !== true ||
        isLocalSelection(instance, selection?.model)) return;
    return instance;
  });
  if (paid) return null;
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1") {
    return engine && selection?.model ? <ApiQuota key={JSON.stringify([engine.instanceId, selection.model])}
      advanced={advanced} onUsage={() => dispatch({ type: "toggleAppSettings", open: true, section: "usage" })}
      activity={bot?.activeLeafId} provider={engine.instanceId} model={selection.model} name={engine.displayName} /> : null;
  }
  const account = engine?.snapshot.account;
  const identity = [engine?.instanceId, account?.email, account?.organization, account?.method, account?.plan];
  return engine ? <ActiveQuota advanced={advanced} model={selection?.model} key={JSON.stringify(identity)} engine={engine.instanceId} name={engine.displayName} unavailable={engine.snapshot.chatgptPlan === true} /> : null;
}

function ActiveQuota({ advanced, engine, model, name, unavailable }: { advanced: boolean; engine: string; model?: string; name: string; unavailable: boolean }) {
  const limits = useEngineLimits("fresh");
  const limit = modelLimit(limits.find(item => item.engine === engine), model, unavailable);
  const dispatch = useStoreDispatch();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [, tick] = useState(0);
  const now = Date.now();
  const checked = limitsCheckedAt();
  const reading = limit && quotaReading(limit, checked, now);
  const rows = reading && limit ? quotaWindowRows(limit, checked, now, reading) : [];
  const resets = rows.flatMap(row => row.reset === null ? [] : [row.reset]);
  const delay = open ? nextPlanTickDelay(now, resets) : null;
  const deadline = Math.min(reading?.expires ?? Infinity, ...resets, delay === null ? Infinity : now + delay);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const refresh = () => tick(n => n + 1);
    const timer = setTimeout(refresh, Math.max(0, deadline - Date.now()));
    document.addEventListener("visibilitychange", refresh);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [deadline]);
  const label = reading?.label ?? [name, t("limits.unavailable")].join(" · ");
  return <QuotaControl open={open} setOpen={setOpen} label={label} reading={reading} held={limit?.held}
    heading={t("limits.title")}
    model={reading && !limit?.held ? [limit?.name ?? name, t("planUsage.left", { remaining: quotaText(reading.left) })].join(" · ") : undefined}
    actions={<>
        {!unavailable && <button type="button" disabled={checking} aria-busy={checking} onClick={() => {
          setChecking(true);
          void loadLimits(true).finally(() => setChecking(false));
        }}>{t("common.checkAgain")}</button>}
        <button type="button" onClick={() => {
          setOpen(false);
          dispatch({ type: "toggleAppSettings", open: true, section: "usage" });
        }}>{t("usage.title")}</button>
    </>}>
      <DesktopTokens refresh={checking} compact={!advanced} />
      <strong><bdi>{t("limits.cardTitle", { engine: limit?.name ?? name })}</bdi></strong>
      {reading && limit?.held && <span>{reading.label}</span>}
      {!reading && <span>{t(unavailable ? "limits.chatGptPlanUnavailable" : "limits.unavailable")}</span>}
      {rows.map((row, index) => <div key={index}>
        <div className="grid grid-cols-[minmax(0,1.618fr)_minmax(max-content,1fr)] items-baseline gap-2">
          <span>{windowLabel(row.window, limit?.meter)}</span>
          <strong className="text-end text-[15px] leading-5 [max-inline-size:9rem]">{row.tone === "out" ? t("limits.windowAtLimit") : t("planUsage.left", { remaining: quotaText(row.left) })}</strong>
        </div>
        <div className="my-1 h-1 overflow-hidden rounded-full bg-ink/10">
          <div className={cn("h-full rounded-full", row.tone === "fine" ? "bg-accent" : "bg-warning")} style={{ width: String(row.left) + "%" }} />
        </div>
        {!limit?.held && <span className="text-xs text-ink-secondary">{t("planUsage.used", { used: quotaUsedText(row.left) })}</span>}
        {row.reset !== null && <div className="text-[12px] text-ink-secondary">{t("planUsage.resetsIn", {
          when: formatResetDistance(new Date(row.reset).toISOString(), now) ?? resetTime(row.reset, now),
        })} · {resetTime(row.reset, now)}</div>}
      </div>)}
  </QuotaControl>;
}
