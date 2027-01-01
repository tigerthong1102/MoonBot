import { useRef, useState } from "react";
import { ArrowUpRight, Check } from "lucide-react";
import catalog from "../../../cloudflare/billing-live/public-catalog.json";
import { activeLocale, intlLocale, t } from "@/lib/i18n";
import { planBrowserOpened } from "@/lib/plan-browser";
import { billingPage } from "@/lib/web-billing";
import { planNames } from "../paid-models";
import { SIMPLE_CARD, SettingRow, SettingsGroup, SettingsRows } from "../SettingsPrimitives";
import type { useStartupBotPlan } from "../StartupBotPlanStatus";

type Tier = keyof typeof planNames;
type Target = Tier | "credits" | "billing" | "service";
const offers = catalog.map(({ name, cents, relative }) => ({ id: name.toLowerCase() as Tier, name, cents, relative }))
  .sort((left, right) => left.cents - right.cents);

export function DesktopPlanOptions({ state, comparePlans, openAccount }: {
  state: ReturnType<typeof useStartupBotPlan>;
  comparePlans?: () => void;
  openAccount: () => void;
}) {
  const { snapshot, billingAccount, busy, failed, requiresSignIn } = state;
  const [pending, setPending] = useState<Target>();
  const [error, setError] = useState<"failed" | "sign-in">();
  const opening = useRef(false);
  const openBilling = window.ogb?.paidPlanChat?.openBilling;
  const unavailable = !openBilling || !billingAccount || busy || failed || requiresSignIn || !!pending;
  const current = offers.findIndex(offer => offer.id === snapshot?.plan);
  const resume = billingAccount?.resumePlan;
  const settled = snapshot?.ready && !snapshot.settling && !snapshot.reconciling && !snapshot.receiptReview;
  // The desktop bridge marks monthly grants with canPrepare=false. A one-time
  // Plus or Pro pass has no monthly grant, even when its renewal flag is false.
  const monthly = settled && snapshot.canPrepare === false;
  const renewing = monthly && snapshot.autoRenew === true;
  const pass = settled && !monthly && snapshot.autoRenew === false && (snapshot.plan === "plus" || snapshot.plan === "pro");
  const credit = monthly && typeof snapshot.autoRenew === "boolean" && !resume;
  // A cancellation awaiting confirmation can leave chat active and renewal unknown.
  // Its invoice handoff cannot authorize a fresh cancellation.
  const recovery = !!billingAccount && !failed && !resume && settled && snapshot.autoRenew === undefined;
  const service = (recovery || (failed && !billingAccount)) && !requiresSignIn && !window.ogb?.remoteClient?.active
    ? window.ogb?.openExternal : undefined;
  const disabled = (target: Target) => target === "service" || (target === "billing" && failed)
    ? !service || busy || !!pending : unavailable;
  const promoted = (target: Target) => resume ? target === resume
    : current >= 0 && offers.findIndex(offer => offer.id === target) > current;
  const locale = intlLocale();

  async function open(target: Target) {
    if (disabled(target) || opening.current) return;
    opening.current = true;
    setPending(target);
    setError(undefined);
    try {
      const lang = activeLocale() === "vi" ? "vi" : "en";
      if (target === "service" || (target === "billing" && failed)) {
        // The web app verifies its own login and offers only server-approved servicing.
        if (!service || !await service(`${billingPage}?lang=${lang}&view=invoices&entry=service`)) setError("failed");
        else window.dispatchEvent(new Event(planBrowserOpened));
        return;
      }
      if (unavailable) return;
      const result = await openBilling(target, lang, billingAccount.scope);
      if (result === "opened") window.dispatchEvent(new Event(planBrowserOpened));
      else if (result === "sign-in") {
        setError("sign-in");
        state.refresh();
      } else setError("failed");
    } catch {
      setError("failed");
    } finally {
      setPending(undefined);
      opening.current = false;
    }
  }

  const action = (target: Target, label: string, price?: string, shortLabel = label) =>
    <button type="button" className={"ui-button ui-button-pill min-w-0 max-w-full h-auto! py-[3px]! whitespace-normal touch:min-h-11!" +
        (promoted(target) ? " ui-button-primary" : "")}
      data-ai-purchase={target} disabled={disabled(target)} aria-busy={pending === target}
      aria-label={label} title={t("native.accountChat.browserOpen")} aria-describedby={price} onClick={() => void open(target)}>
      {shortLabel}
      <ArrowUpRight aria-hidden size={14} className="shrink-0" />
    </button>;
  const manage = recovery && service && action("service", t("cloudAccount.manage"));
  const noAccount = billingAccount === null || error === "sign-in";
  const message = error === "failed" || !openBilling
    ? <span role="alert" className="text-danger">{t("notice.openFailed")}</span>
    : noAccount ? <button type="button" className="settings-quiet" onClick={openAccount}>
        {t("settings.account.emailAccess")}
      </button>
    : busy && !billingAccount ? <span role="status">{t("paidChat.checking")}</span> : null;
  if (comparePlans) return <SettingsGroup block="ai-billing"><SettingsRows>
    <SettingRow title={t("paidChat.plans")} message={message}
      subtitle={snapshot?.plan && t("paidChat.planTitle", {plan: planNames[snapshot.plan]})}>
      <div className="flex max-w-full flex-wrap justify-end gap-2">
        {manage}
        {(billingAccount || service) && action("billing", t("paidChat.billing"))}
        <button type="button" className="ui-button ui-button-pill ui-button-primary" onClick={comparePlans}>
          {t("pro.seePlans")}
        </button>
      </div>
    </SettingRow>
  </SettingsRows></SettingsGroup>;

  return <SettingsGroup block="ai-billing" label={t("paidChat.plans")}
    description={!snapshot && billingAccount && <bdi className="block truncate">{billingAccount.email}</bdi>}>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,164px),1fr))] gap-2">
      {offers.map(({id, name, cents, relative}, index) => {
        const price = new Intl.NumberFormat(locale, { style: "currency", currency: "USD",
          currencyDisplay: activeLocale() === "vi" ? "code" : "symbol", minimumFractionDigits: 0 }).format(cents / 100);
        const selected = current === index;
        const upgrade = current >= 0 && index > current;
        const permitted = !snapshot?.allowedTiers || snapshot.allowedTiers.includes(id);
        const selectable = permitted &&
          (resume ? id === resume : !snapshot || renewing || (pass && upgrade));
        const choose = t(resume === id ? "cloudHome.continue" : upgrade ? "usageMeter.upgrade" : "widget.choose");
        const priceId = "ai-price-" + id;
        return <article key={id} data-ai-tier={id} aria-current={selected || undefined}
          title={t("cloudBuy.pay.planPaid", {plan: name, price})}
          className={SIMPLE_CARD + " flex min-w-0 flex-col gap-2 p-3 text-ink aria-current:ring-2 aria-current:ring-accent"}>
          <h4 className="text-[15px] font-semibold"><bdi>{name}</bdi></h4>
          <div id={priceId}>
            <p className="text-[13px] text-ink-secondary"><strong className="text-[17px] font-semibold tabular-nums text-ink">
              <bdi>{price}</bdi></strong>{t("cloudBuy.perMonth")}</p>
            <p className="text-[12px] leading-4 text-ink-secondary">{t("planUsage.weekly")} · <bdi>{relative}× Starter</bdi></p>
          </div>
          {selected ? <div className="mt-auto flex min-h-7 items-center gap-1 text-[13px] font-medium text-accent-text">
            <Check size={14} aria-hidden />
            {renewing && permitted
              ? action(id, t("cloudAccount.manage") + " · " + name, priceId, t("settings.simple.account.manage"))
              : t("cloudBuy.card.current")}
          </div> : selectable && <div className="mt-auto">
            {action(id, resume ? choose + " · " + name : upgrade ? t("usageMeter.upgradeToShort", {plan: name}) : choose + " " + name, priceId, choose)}
          </div>}
        </article>;
      })}
    </div>
    {message && !requiresSignIn && <div className="px-4 text-[13px] text-ink-secondary">{message}</div>}
    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
      {(credit || !billingAccount) && action("credits", t("paidChat.buyCredit"))}
      {manage}
      {action("billing", t("paidChat.billing"))}
    </div>
  </SettingsGroup>;
}
