// Modified for StartupBot.
import { useActiveLocale } from "@/lib/use-active-locale";
import { Globe } from "lucide-react";
import { ProviderGrid, ProviderPills } from "./ProviderGrid";
import { LanguageSelect } from "@/components/LanguageSelect";
import { useEffect, useState } from "react";
import { BotAvatar, MausAvatar } from "@/components/Avatar";
import { engineReady } from "@/components/EngineLibrary";
import { brand, productName } from "@/lib/brand";
import { ConnectAiPlaceContext, useConnectAiSteps } from "@/lib/connect-ai-events";
import { DEFAULT_BOT_NAME, myDefaultBot, useViewerEmail } from "@/lib/default-bot";
import { PRIVACY_DOCS_URL } from "@/lib/app-links";
import { t } from "@/lib/i18n";
import { aiChoices, aiWorks, firstAis, type FirstAiKind } from "@/lib/onboarding";
import type { InstanceInfo } from "@/state/store";
import { sameFields, useStoreSelector } from "@/state/store-select";
import { freeFallback } from "../../../shared/ai-ranking";
import { ConnectAiDialog } from "./ConnectAi";
import { EmailCodeForm } from "../EmailCodeForm";
import { SignInPill, useSignInPill } from "./SignInPill";
import { aiRuns, useWelcomeAi } from "./welcome-ai";

const MASCOT_SIZE = 56;

function useEmailSignup(onVerified: () => void) {
  const account = window.ogb?.personalAccount;
  const [visible, setVisible] = useState<boolean | null>(null);
  const [verified, setVerified] = useState(false);
  useEffect(() => { if (verified) onVerified(); }, [verified, onVerified]);
  useEffect(() => {
    if (!account) return;
    let revision = 0;
    function refresh() {
      const current = ++revision;
      void account?.state().then((address) => {
        if (current === revision) setVisible(address === null);
      }).catch(() => {
        if (current === revision) setVisible(false);
      });
    }
    const unsubscribe = account.onChange(refresh);
    refresh();
    return () => { revision++; unsubscribe(); };
  }, [account]);
  if (!account || visible === false) return null;
  const browser = account.browser;
  if (visible === null) return <div aria-hidden="true" className="mt-5 h-[92px] max-[479px]:h-[136px]" />;
  return (
    <div data-account-entry="" className="mt-5 w-[380px] max-w-full">
      <EmailCodeForm direct={account.direct} inlineSignup browser={browser && {
        open: browser.open,
        device: async (email, code) => {
          const result = await browser.device(email, code);
          if (result === "ok") setVerified(true);
          return result;
        },
      }} sendCode={account.sendCode} verifyCode={async (email, code) => {
        const result = await account.verify(email, code);
        if (result === "ok") setVerified(true);
        return result;
      }} complete={() => { setVerified(true); setVisible(false); }} />
      <p className="mt-3 text-[12px] leading-4 text-ink-secondary">{t("onboarding.meet.orConnect")}</p>
    </div>
  );
}

/** An AI the first run can land in the chat with: one that can run a bot, isn't OpenCode's free backup and hasn't failed
 * its test message. */
export const aiReadyForChat = (instance: InstanceInfo): boolean => aiRuns(instance) && !freeFallback(instance) && instance.aiTest !== "failed";

export function FirstAiScreen({ onConnected, onLater, usageData, onUsageData }: {
  onConnected: () => void; onLater: () => void; usageData: boolean | null; onUsageData: (on: boolean) => void;
}) {
  useActiveLocale();
  const state = useStoreSelector((s) => ({ bots: s.bots, instances: s.instances }), sameFields);
  const maus = myDefaultBot(state.bots, useViewerEmail());
  // OpenCode's free model counts only once picked here.
  const [chosen, setChosen] = useState<string | null>(null);
  const tested = useWelcomeAi(state.instances, true, chosen, "meet");
  const ready = aiWorks(tested);
  const step = useConnectAiSteps("meet");
  useEffect(() => {
    if (!state.instances.length || tested?.state === "testing") return;
    step("opened", { aiReady: ready, ...(tested ? { driverKind: tested.instance.driverKind } : {}), ...(tested?.state === "failed" ? { reason: tested.reason ?? "other" } : {}) });
  }, [state.instances.length, ready, tested, step]);
  useEffect(() => {
    if (ready) onConnected();
  }, [ready, onConnected]);
  const works = (instance: InstanceInfo) => aiRuns(instance) && !freeFallback(instance);
  // Picked and installed, still listing its models: its pill waits until its test message.
  const settling = (instance: InstanceInfo | undefined) => Boolean(instance && instance.instanceId === chosen && engineReady(instance) && !aiRuns(instance));
  const first = firstAis(state.instances, works).filter(({ instance }) => !works(instance) && (instance.install || engineReady(instance)));
  const { recommended } = aiChoices(state.instances.filter((instance) => instance.install && !engineReady(instance)));
  const choice = (kind: FirstAiKind) => first.find((entry) => entry.kind === kind)?.instance;
  const lead = first.length ? undefined : recommended;
  const pills = {
    claude: useSignInPill(choice("claude") ?? lead, "meet"),
    chatgpt: useSignInPill(choice("chatgpt"), "meet"),
    opencode: useSignInPill(choice("opencode"), "meet"),
  };
  const shown = first.length ? first : [{ kind: "claude" as const, instance: lead }];
  const [dialog, setDialog] = useState<{ preferredId?: string } | null>(null);
  const emailSignup = useEmailSignup(onConnected);
  const logo = brand().logo;
  const testing = tested?.state === "testing" ? tested.instance.instanceId : null;
  const waitsFor = shown.some(({ instance }) => instance?.instanceId === testing) ? testing : shown[0]?.instance?.instanceId;
  const failure = shown.map(({ kind }) => pills[kind].error).find(Boolean)
    ?? (tested?.state === "failed" ? tested.error ?? t("onboarding.engines.noAnswer", { name: tested.instance.displayName }) : null);
  return (
    <ConnectAiPlaceContext.Provider value="meet">
      <div className="flex min-h-full w-full flex-col items-center justify-center px-4 py-6 text-center">
        {window.ogb?.desktopLanguage && <div className="mb-5 flex max-w-full items-center gap-2 text-ink-secondary">
          <Globe size={16} aria-hidden="true" />
          <LanguageSelect simple />
        </div>}
        <span className="flex shrink-0" style={{ width: MASCOT_SIZE, height: MASCOT_SIZE }}>
          {logo ? (
            <img src={logo} alt="" width={MASCOT_SIZE} height={MASCOT_SIZE} className="size-full object-contain" />
          ) : maus ? (
            <BotAvatar bot={maus} size={MASCOT_SIZE} />
          ) : (
            <MausAvatar color="chrome" size={MASCOT_SIZE} label={DEFAULT_BOT_NAME} />
          )}
        </span>
        <h1 id="welcome-title" className="mt-3 max-w-[560px] text-[20px] font-semibold leading-6 tracking-[-0.01em] text-ink">
          {productName()}
        </h1>
        <p className="mt-1 max-w-[420px] text-[15px] font-medium leading-5 text-ink">{brand().tagline || t("brand.slogan")}</p>
        {emailSignup ?? (
          <p className="mt-2 max-w-[420px] text-[14px] leading-5 text-ink-secondary">{t("onboarding.welcome.connect")}</p>
        )}
        <div data-first-ais="" className="mt-3 flex w-[570px] max-w-full flex-wrap items-center justify-center gap-2">
          {emailSignup ? <ProviderGrid instances={state.instances} onChoose={setDialog} /> : <>
            {shown.map(({ kind, instance }, index) => (
              <SignInPill key={kind} pill={pills[kind]} instance={instance} quiet={index > 0} compact={first.length > 0}
                name={kind === "chatgpt" ? t("cloudSignIn.codex") : undefined}
                setUp={kind === "chatgpt" && instance?.snapshot.state !== "available"}
                waiting={(testing !== null && instance?.instanceId === waitsFor) || settling(instance)}
                onDialog={() => setDialog({ preferredId: instance?.instanceId })} onPick={instance && (() => setChosen(instance.instanceId))} />
            ))}
            <ProviderPills instances={state.instances} exclude={shown.map(item => item.instance)} onChoose={setDialog} />
          </>}
        </div>
        <p className="mt-3 text-[13px] leading-[18px] text-ink-secondary">
          {!emailSignup && <button type="button" onClick={() => setDialog({})} className="rounded transition-colors hover:text-ink">{t("onboarding.meet.seeMore")}</button>}
          {!emailSignup && <span aria-hidden="true"> · </span>}
          <button type="button" data-welcome-later="" onClick={() => { step("later"); onLater(); }} className="rounded transition-colors hover:text-ink">{t("onboarding.meet.setupLater")}</button>
        </p>
        {failure && <p role="alert" className="mt-2 max-w-[420px] text-[13px] leading-[18px] text-danger">{failure}</p>}
        {usageData !== null && <label className="mt-8 flex max-w-[420px] cursor-pointer items-start gap-2 text-left text-[12px] leading-[18px] text-ink-secondary">
          <input type="checkbox" data-welcome-usage-data="" checked={usageData} onChange={(event) => onUsageData(event.target.checked)} className="mt-0.5 size-3.5 shrink-0 accent-accent" />
          <span>
            {t("onboarding.welcome.usageData")}<br />{t("settings.privacy.usageData.subtitle")}{" · "}
            <a href={PRIVACY_DOCS_URL} target="_blank" rel="noopener noreferrer" className="text-accent-text hover:underline">{t("onboarding.welcome.usageDataLink")}</a>
          </span>
        </label>}
        {dialog && <ConnectAiDialog preferredId={dialog.preferredId} tested={tested} onChoose={setChosen} onClose={() => setDialog(null)} />}
      </div>
    </ConnectAiPlaceContext.Provider>
  );
}
