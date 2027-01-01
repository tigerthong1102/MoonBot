// Modified for StartupBot.
import { openUserSignIn } from "@/lib/user-sign-in";
import { aiTwinAvailable } from "@/lib/ai-twin";
import { t } from "@/lib/i18n";
import { planBrowser } from "@/lib/plan-browser";
import { useWebPlan } from "@/lib/web-billing";
import { allPlacesEnabled, placesWorkTogetherEnabled } from "@/lib/feature-flags";
import { productName } from "@/lib/brand";
import { api } from "@/state/store";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { useState } from "react";
import { InertRow, useSwitchToComputer } from "../inert";
import { PlaceBadge, YouAvatar } from "../SettingsNav";
import { SignOutConfirm } from "../SignOutConfirm";
import { StartupBotPlanStatus, useStartupBotPlan } from "../../StartupBotPlanStatus";
import { planNames } from "../../paid-models";
import { DesktopPlanOptions } from "../DesktopPlanOptions";
import { CloudAccountSettings } from "../../CloudAccountSettings";
import { AccountAppearance } from "../../AccountAppearance";
import { BrowserTwin } from "../../BrowserTwin";
import { AiTwinSettings } from "../../AiTwinSettings";
import { useCloudUsageSettings } from "../../CloudUsageMeter";
import { OrganizationSettings } from "../../OrganizationSettings";
import { useSheetOffered } from "../../AccountMenu";
import { PlacesTogetherSwitch } from "../../PlacesTogetherSwitch";
import { SettingRow, SettingsGroup, SettingsLinkRow, SettingsRows } from "../../SettingsPrimitives";
import { UpdatesConsentRow } from "../../UpdatesConsent";
import { useAccountSummary, useYou } from "../account-summary";
import { useSettingsShell } from "../settings-shell";
import { SpentRow } from "../plan-parts";
import { profileLabel } from "@/lib/profile-name";

function AIPlanRow({ billing, planLabel, error, clearError }: {
  billing: NonNullable<ReturnType<typeof planBrowser>>;
  planLabel?: string | null;
  error: string | null;
  clearError: () => void;
}) {
  const { ctx: { desktop } } = useSettingsShell();
  const browserTitle = `${t("native.accountChat.browserOpen")} · ${billing.address}`;
  return (
    <SettingRow title={t("paidChat.plans")} subtitle={<bdi dir="ltr">{planLabel ?? billing.address}</bdi>}
      message={error && <span role="alert" className="text-danger">{error}</span>}>
      <div className="flex max-w-full flex-wrap justify-end gap-2">
        <a className="ui-button ui-button-pill" data-billing-browser=""
          href={billing.billingUrl.href} target="_blank" rel="noopener noreferrer"
          title={browserTitle}
          onClick={desktop || billing.hosted ? event => {
            event.preventDefault();
            clearError();
            billing.openBilling();
          } : undefined}>{t("paidChat.billing")}</a>
        <a className="ui-button ui-button-pill ui-button-primary" data-plan-browser=""
          href={billing.url.href} target="_blank" rel="noopener noreferrer"
          title={browserTitle}
          onClick={desktop || billing.hosted ? event => {
            event.preventDefault();
            clearError();
            billing.open();
          } : undefined}>{t("pro.seePlans")}</a>
      </div>
    </SettingRow>
  );
}

export function AccountPage() {
  const { ctx, place, go } = useSettingsShell();
  const linkRequest = useStoreSelector((state) => state.appSettingsCloudLink), dispatch = useStoreDispatch();
  const config = useStoreSelector(s => s.config);
  const { profile, session } = useYou();
  const summary = useAccountSummary();
  const computer = useSwitchToComputer();
  const [signingOut, setSigningOut] = useState(false);
  const personal = ctx.client ? undefined : window.ogb?.personalAccount;
  const bridge = ctx.client ? undefined : window.ogb?.cloudAccount;
  // A Cloud's page in the desktop window that isn't the app's home: the account lives on This computer until main
  // shares it (S2). The same `home` decides This app's rows, so the two never disagree.
  const elsewhere = ctx.desktop && !ctx.client && !ctx.here && !ctx.home && !bridge;
  const email = summary.email ?? (summary.plan ? profile?.email ?? null : null);
  const [billingError, setBillingError] = useState<string | null>(null);
  const billing = planBrowser(config, ctx.admin, setBillingError,
    session?.kind === "session" && !session.cloudGuest && !session.team ? session.id : undefined);
  const webPlan = useWebPlan(billing?.hosted === true, session);
  const aiPlan = useStartupBotPlan(!!billing && ctx.desktop && !ctx.client && !ctx.cloud && place.kind === "computer", billing?.native);
  const { snapshot } = aiPlan;
  const planLabel = snapshot?.plan ? `Startup AI ${planNames[snapshot.plan]}` : webPlan;
  const sheet = window.ogb?.accountSheet;
  // Main refuses the sheet on a page that isn't the person's own (a self-hosted VPS), and the click would do nothing.
  const sheetOffered = useSheetOffered(elsewhere);
  const computerBadge = <PlaceBadge place={{ kind: "computer", name: computer.name, color: null }} size={14} />;
  return <>
    <SettingsGroup block="you">
      <SettingsRows>
        {elsewhere && computer.open
          ? <SettingsLinkRow title={t(import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1"?"settings.bots.aboutYou":"settings.account.nameRow")} badge={computerBadge} value={t("settings.account.onPlace", { place: computer.name })} external onClick={computer.open} data={{ "data-account-name-row": "" }} />
          : <SettingsLinkRow title={t(import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1"?"settings.bots.aboutYou":"settings.account.nameRow")} badge={<PlaceBadge place={place} size={14} />} value={profileLabel(profile)} onClick={() => go("bots", "about-you")} data={{ "data-account-name-row": "" }} />}
      </SettingsRows>
    </SettingsGroup>
    {billing?.native ? <DesktopPlanOptions key={aiPlan.accountRevision} state={aiPlan}
      comparePlans={() => go("plan", "ai-billing")} openAccount={() => go("account", "mausbot-account")} /> : billing && (
      <SettingsGroup block="ai-billing"><SettingsRows>
        <AIPlanRow billing={billing} planLabel={planLabel} error={billingError} clearError={() => setBillingError(null)} />
      </SettingsRows></SettingsGroup>
    )}
    {import.meta.env.VITE_STARTUPBOT_AI_PILOT === "sandbox" && !ctx.client && !ctx.cloud && !config?.team && (
      <SettingsGroup block="ai-pilot"><SettingsRows><SettingRow title={t("pilot.wallet")}>
        <a className="ui-button" href="http://127.0.0.1:8537/" target="_blank" rel="noreferrer">{t("pilot.open")}</a>
      </SettingRow></SettingsRows></SettingsGroup>
    )}
    {import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1" ? <BrowserTwin/> : aiTwinAvailable(config, session) && <SettingsGroup block="ai-twin"><AiTwinSettings localWorkspace={!config?.cloudHome} /></SettingsGroup>}
    {((personal?.browser && summary.email) || (import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" &&
      session?.kind === "session" && session.email)) && <AccountAppearance />}
    {personal && <SettingsGroup label={t("settings.account.mausbot", { app: productName() })} block="mausbot-account">
      <SettingsRows><SettingRow title={summary.username ?? summary.email ?? t("cloudBuy.signIn.email")}
        subtitle={summary.username ? summary.email : undefined} leading={<YouAvatar size={32} />}>
        {summary.email
          ? <button className="settings-quiet" onClick={() => setSigningOut(true)}>{t("settings.account.signOutShort")}</button>
          : <button className="ui-button ui-button-primary" data-personal-account-login="" onClick={() => {
              void personal.open().catch(() => dispatch({ type: "error", message: t("settings.account.connectionFailed") }));
            }}>{t("settings.account.emailAccess")}</button>}
      </SettingRow>
        {summary.email && personal.browser && <SettingsLinkRow title={t("native.accountChat.accountSecurity")} external onClick={() => {
          void personal.browser?.open().catch(() => dispatch({ type: "error", message: t("settings.account.connectionFailed") }));
        }} />}
        {(summary.usernameRequired || summary.username) && <SettingsLinkRow title={t("personalInbox.twinUsernameChoose")} onClick={() => {
          void window.ogb?.openPersonalInbox?.().catch(() => dispatch({ type: "error", message: t("settings.account.connectionFailed") }));
        }} />}
        {summary.username && <SettingRow title="AI Council · AI Twin">
          <div className="grid gap-1 break-all" dir="ltr">
            <span className="select-all">@AICouncil.{summary.username}</span>
            <span className="select-all">@AITwin.{summary.username}</span>
          </div>
        </SettingRow>}</SettingsRows>
      {signingOut && <SignOutConfirm here={place.name} onConfirm={() => personal.signOut()} onClose={() => setSigningOut(false)} />}
    </SettingsGroup>}
    {!personal && bridge && <CloudAccountSettings part="account" advanced={ctx.advanced} linkRequest={linkRequest} avatar={<YouAvatar size={32} />}
      onSignIn={() => openUserSignIn(dispatch, "app_settings")} />}
    {elsewhere && (
      <SettingsGroup label={t("settings.account.mausbot", { app: productName() })} block="mausbot-account">
        <SettingsRows icons>
          {/* The same card as on This computer: who is signed in (live, it is the person's own), then the way to sign out
              or switch accounts, which happens on This computer, in Sign out's place. Refresh is This computer's only. */}
          <SettingRow title={email ?? t("settings.account.mausbot", { app: productName() })} leading={<YouAvatar size={32} />}
            subtitle={summary.signedIn === false ? t("settings.account.notSignedIn") : summary.signedIn ? t("settings.account.signedIn") : t("settings.account.onPlace", { place: computer.name })}>{null}</SettingRow>
          {sheet && sheetOffered && <SettingsLinkRow title={t("accounts.manage")} leading={<span aria-hidden="true" />} onClick={() => void sheet.open().catch(() => {})} data={{ "data-account-manage": "" }} />}
          {computer.open && <SettingsLinkRow title={t("settings.account.fromHere", { place: computer.name })} leading={<span aria-hidden="true" />} external onClick={computer.open} data={{ "data-account-elsewhere": "" }} />}
        </SettingsRows>
      </SettingsGroup>
    )}
    {!ctx.desktop && (
      <SettingsGroup block="mausbot-account">
        <SettingsRows>
          <SettingRow title={t("settings.account.signedInTo", { place: place.name })} subtitle={profile?.email}>{null}</SettingRow>
          {import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" && <>
            <SettingRow title={t("cloudSetup.engine.title")}><button type="button" className="settings-quiet" onClick={()=>go("ai","providers")}>{t("model.simple.manage")}</button></SettingRow>
            <SettingRow title="JSON"><a className="settings-quiet" href="/api/web/export" download>{t("sidebar.backup.export")}</a></SettingRow>
          </>}
          {session?.kind === "session" && (
            <SettingRow title={t("settings.account.signOutBrowser")}>
              <button type="button" data-danger="" className="settings-quiet cursor-pointer" onClick={() => setSigningOut(true)}>{t("settings.account.signOutShort")}</button>
            </SettingRow>
          )}
        </SettingsRows>
        {signingOut && <SignOutConfirm browser here={place.name} onConfirm={() => api("/api/auth/logout", { method: "POST" }).finally(() => location.reload())} onClose={() => setSigningOut(false)} />}
      </SettingsGroup>
    )}
    {ctx.organization ? (
      <SettingsGroup label={t("settings.section.organization")} block="organization">
        <OrganizationSettings />
      </SettingsGroup>
    ) : elsewhere && ctx.advanced && (
      // The organization sign-in is This computer's: it stays in place on a Cloud's page, inert, with the way there.
      <SettingsGroup label={t("settings.section.organization")} block="organization">
        <SettingsRows><InertRow title={t("settings.account.orgSignIn")} control={<button type="button" className="ui-button" tabIndex={-1}>{t("settings.account.signIn")}</button>} /></SettingsRows>
      </SettingsGroup>
    )}
    {ctx.desktop && !ctx.client && window.ogb?.updatesConsent && (
      <SettingsGroup label={t("settings.account.emails", { app: productName() })} block="emails">
        <SettingsRows><UpdatesConsentRow /></SettingsRows>
      </SettingsGroup>
    )}
  </>;
}

export function PlanPage() {
  const { ctx, place, go } = useSettingsShell();
  const linkRequest = useStoreSelector((state) => state.appSettingsCloudLink), teamHome = useStoreSelector((state) => state.config?.team), allPlaces = useStoreSelector((state) => allPlacesEnabled(state.config)), linking = useStoreSelector((state) => placesWorkTogetherEnabled(state.config)), dispatch = useStoreDispatch();
  const { usage, upgrade, dialog } = useCloudUsageSettings();
  const local = ctx.desktop && !ctx.client && !ctx.cloud && place.kind === "computer";
  const config = useStoreSelector(state => state.config);
  const [billingError, setBillingError] = useState<string | null>(null);
  const billing = local ? planBrowser(config, ctx.admin, setBillingError) : undefined;
  const aiPlan = useStartupBotPlan(local, billing?.native);
  if (!ctx.desktop) {
    return (
      <SettingsGroup block="plan">
        <SettingsRows>
          <SettingRow title={t("settings.plan.browserTitle")} subtitle={t("settings.plan.browserLine", { app: productName() })}>{null}</SettingRow>
        </SettingsRows>
      </SettingsGroup>
    );
  }
  return <>
    <StartupBotPlanStatus state={aiPlan} openAccount={() => go("account", "mausbot-account")} />
    {billing?.native ? <DesktopPlanOptions key={aiPlan.accountRevision} state={aiPlan}
      openAccount={() => go("account", "mausbot-account")} /> : billing && <SettingsGroup block="ai-billing">
      <SettingsRows>
        <AIPlanRow billing={billing} error={billingError} clearError={() => setBillingError(null)} />
        <SettingsLinkRow title={t("paidChat.buyCredit")} value={<bdi dir="ltr">{billing.address}</bdi>}
          external data={{ "data-credits-browser": "" }} onClick={() => {
            setBillingError(null);
            billing.openCredits();
          }} />
      </SettingsRows>
    </SettingsGroup>}
    <CloudAccountSettings hasAIPlan={!!billing || !!aiPlan.snapshot || aiPlan.requiresSignIn || aiPlan.failed || aiPlan.busy} part="plan" advanced={ctx.advanced} cloudHome={ctx.cloud} teamHome={teamHome} linkRequest={linkRequest}
      usage={usage} upgrade={upgrade}
      // A Cloud's own cost stays off its paid plan's card (§1.3: it must never read as a second bill).
      extra={!ctx.advanced && !ctx.client && !(ctx.team && !ctx.admin) && (place.kind === "computer" || place.kind === "server") ? <SpentRow place={place.name} /> : undefined}
      onAddCloud={() => dispatch({ type: "openCloudAdd", source: "app_settings" })}
      onSignIn={() => openUserSignIn(dispatch, "app_settings")} />
    <PlacesTogetherSwitch allPlaces={allPlaces} linking={linking} />
    {dialog}
  </>;
}
