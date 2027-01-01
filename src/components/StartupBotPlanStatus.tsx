import { planEndLabel, planNames, planRemaining, popularModels } from "./paid-models";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Sparkles, RefreshCw } from "lucide-react";
import { intlLocale, t } from "@/lib/i18n";
import { planBrowserOpened } from "@/lib/plan-browser";

type PaidBridge = NonNullable<NonNullable<Window["ogb"]>["paidPlanChat"]>;
type Snapshot = Awaited<ReturnType<PaidBridge["status"]>> & { checkedAt?:number };
const activationDelays = [5000, 15000, 40000, 60000];
const balancePending = (plan?: Snapshot) => plan?.settling === true || plan?.reconciling === true || plan?.receiptReview === true;
let lastReply: {membership:string; model:string} | undefined;
const listeners = new Set<() => void>();
const subscribe = (changed:() => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; };
export function rememberPlanModel(membership:string, model:string) {
  lastReply = {membership, model};
  for (const changed of listeners) changed();
}

export function useStartupBotPlan(local = true, billing = false) {
  const bridge = local && !window.ogb?.remoteClient?.active ? window.ogb?.paidPlanChat : undefined;
  const personal = bridge ? window.ogb?.personalAccount : undefined;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [billingAccount, setBillingAccount] = useState<{scope: string; email: string; resumePlan?: keyof typeof planNames} | null>();
  const [requiresSignIn, setRequiresSignIn] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [accountRevision, setAccountRevision] = useState(0);
  const revision = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [billingFrom, setBillingFrom] = useState<string>();
  const refresh = useCallback(() => {
    if (!bridge) return;
    const request = ++revision.current;
    setBusy(true);
    void bridge.status(billing).then(value => {
      if (request !== revision.current) return;
      if (billing) setBillingAccount(value.billingScope && value.email && !value.requiresSignIn
        ? {scope: value.billingScope, email: value.email, resumePlan: value.resumePlan} : null);
      setRequiresSignIn("requiresSignIn" in value && value.requiresSignIn === true);
      setFailed(false);
      setSnapshot(value.ready && value.accountId && value.sessionScope && value.plan && value.ends && value.ends > Date.now()
        ? {...value, checkedAt:Date.now()} : undefined);
    }).catch(() => {
      if (request === revision.current) { setSnapshot(undefined); setBillingAccount(undefined); setFailed(true); }
    }).finally(() => { if (request === revision.current) setBusy(false); });
  }, [bridge, billing]);
  useEffect(() => {
    setSnapshot(undefined);
    setBillingAccount(undefined);
    setRequiresSignIn(false);
    setFailed(false);
    setBusy(false);
    setBillingFrom(undefined);
    if (!bridge) return;
    let focused = true;
    const pause = () => { focused = false; setAttempt(-1); };
    const verify = () => {
      if (document.hidden) return;
      focused = true;
      setSnapshot(undefined);
      setBillingAccount(undefined);
      setAttempt(0);
      refresh();
    };
    const visibility = () => document.hidden ? pause() : verify();
    const off = personal?.onChange?.(() => {
      ++revision.current;
      setAccountRevision(previous => previous + 1);
      setBillingAccount(undefined);
      setSnapshot(undefined);
      setRequiresSignIn(false);
      setFailed(false);
      setBusy(false);
      setBillingFrom(undefined);
      if (focused) verify();
    });
    visibility();
    window.addEventListener("focus", verify);
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      ++revision.current;
      off?.();
      window.removeEventListener("focus", verify);
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [bridge, personal, refresh]);
  // A receipt can arrive after the final text. Never resend a prompt to reconcile it.
  const pending = balancePending(snapshot);
  const foreground = attempt >= 0;
  useEffect(() => {
    if (!pending || !bridge || !foreground) return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      if (++attempts >= 12) window.clearInterval(timer);
      if (!document.hidden) refresh();
    }, snapshot?.receiptReview ? 60000 : 5000);
    return () => window.clearInterval(timer);
  }, [bridge, refresh, pending, snapshot?.receiptReview, snapshot?.accountId, foreground]);
  const expires = snapshot?.ends;
  useEffect(() => {
    if (!expires) return;
    const now = Date.now();
    const reset = snapshot?.next;
    const boundary = reset && reset > now ? Math.min(reset, expires) : expires;
    const timer = window.setTimeout(() => {
      if (expires <= Date.now()) setSnapshot(undefined);
      if (foreground && !document.hidden) refresh();
    }, Math.max(0, Math.min(2147483647, boundary - now)));
    return () => window.clearTimeout(timer);
  }, [expires, refresh, snapshot, foreground]);
  const verified = bridge && (!expires || expires > Date.now()) ? snapshot : undefined;
  const membership = verified?.accountId && JSON.stringify([verified.accountId, verified.sessionScope, verified.plan, verified.ends]);
  useEffect(() => {
    if (!bridge) return;
    const opened = () => {
      setBillingFrom(membership);
      setAttempt(previous => previous < 0 ? previous : 0);
    };
    window.addEventListener(planBrowserOpened, opened);
    return () => window.removeEventListener(planBrowserOpened, opened);
  }, [bridge, membership]);
  useEffect(() => {
    if (!bridge || busy || attempt < 0 || document.hidden) return;
    const delay = activationDelays[attempt];
    if (!delay || requiresSignIn || pending || (membership && membership !== billingFrom)) {
      setBillingFrom(undefined);
      return;
    }
    const timer = window.setTimeout(() => {
      if (document.hidden) return;
      setAttempt(previous => previous + 1);
      refresh();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [attempt, billingFrom, bridge, busy, membership, pending, refresh, requiresSignIn]);
  return { ...(bridge && billing && { billingAccount }), requiresSignIn: !!bridge && requiresSignIn && !failed, snapshot: verified, membership, failed: !!bridge && failed, busy, refresh, accountRevision };
}

export function PlanSignInAgain({ openAccount }: { openAccount(): void }) {
  return <div role="status" className="flex flex-wrap items-center gap-x-2 text-sm text-ink-secondary">
    <span>{t("settings.account.signOutShort")} → {t("planUsage.signInAgain", { provider: "StartupBot" })}</span>
    <button type="button" data-paid-account="" className="ui-button ui-button-sm ui-button-ghost touch:min-h-11!"
      onClick={openAccount}>{t("settings.page.account")}</button>
  </div>;
}

export function StartupBotPlanStatus({ state, openAccount }: {state: ReturnType<typeof useStartupBotPlan>; openAccount(): void}) {
  const {snapshot: plan, busy, failed, refresh} = state;
  const last = useSyncExternalStore(subscribe, () => lastReply, () => undefined);
  if (!plan && !failed && !state.requiresSignIn) return null;
  const time = (date: number) => new Intl.DateTimeFormat(intlLocale(), {dateStyle: "medium", timeStyle: "short"}).format(date);
  const left = plan?.remaining;
  const title = plan ? `Startup AI ${planNames[plan.plan ?? "plus"]}` : "Startup AI Plan";
  return <section aria-label={title} data-startupbot-plan="" className="rounded-2xl border border-hairline bg-card p-4 text-ink">
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent-text"><Sparkles aria-hidden size={18}/></span>
        <div className="min-w-0"><h3 className="text-[15px] font-semibold">{title}</h3>
          {plan?.email && <bdi className="block truncate text-[13px] text-ink-secondary">{plan.email}</bdi>}
        </div>
      </div>
      <button type="button" aria-label={t("planUsage.refresh")} title={t("planUsage.refresh")} disabled={busy}
        className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-ink/5 disabled:opacity-50" onClick={refresh}>
        <RefreshCw aria-hidden size={16} className={busy ? "motion-safe:animate-spin" : ""}/>
      </button>
    </div>
    {last && last.membership === state.membership && <p className="mt-3 text-sm text-ink-secondary">
      {t("decider.model.label")} · <bdi>{popularModels.get(last.model) ?? last.model}</bdi>
    </p>}
    {state.requiresSignIn && <div className="mt-3"><PlanSignInAgain openAccount={openAccount} /></div>}
    {failed && <p role="status" className="mt-3 text-sm text-ink-secondary">{t("planUsage.fetchError")}</p>}
    {balancePending(plan) ? <p role="status" className="mt-3 text-sm text-ink-secondary">{plan?.receiptReview ? t("paidChat.usageReview") : t("planUsage.loading")}</p>
      : typeof left === "number" && <div className="mt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px]">
        <span>{t("settings.plan.thisWeek")}</span>
        <strong>{planRemaining(left, intlLocale(), "left")}</strong>
      </div>
      <progress className="mt-2 block h-2 w-full overflow-hidden rounded-full accent-accent" aria-label={t("planUsage.weekly")} max={100} value={left}/>
    </div>}
    {plan?.next && plan.ends && plan.next < plan.ends && <p className="mt-2 text-xs text-ink-secondary">{t("paidChat.resets")} · {time(plan.next)}</p>}
    {plan?.ends && <p className="mt-1 text-xs text-ink-secondary">{t(planEndLabel(plan.autoRenew))} · {time(plan.ends)}</p>}
  </section>;
}
