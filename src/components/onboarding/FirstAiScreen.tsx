import { useActiveLocale } from "@/lib/use-active-locale";
import { Globe } from "lucide-react";
import { InstanceProviderMark } from "@/components/ProviderIcons";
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
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { freeFallback } from "../../../shared/ai-ranking";
import { ConnectAiDialog } from "./ConnectAi";
import { EmailCodeForm } from "../EmailCodeForm";
import { SignInPill, useSignInPill } from "./SignInPill";
import { aiRuns, useWelcomeAi } from "./welcome-ai";

const MASCOT_SIZE = 72;

function useEmailSignup() {
  const account = window.ogb?.personalAccount;
  const [visible, setVisible] = useState<boolean | null>(null);
  const dispatch = useStoreDispatch();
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
  if (visible === null) return <div aria-hidden="true" className="mt-5 h-[92px] max-[479px]:h-[136px]" />;
  return (
    <div className="mt-5 w-[380px] max-w-full">
      <EmailCodeForm inlineSignup sendCode={account.sendCode} verifyCode={async (email, code) => {
        // The account change notification can unmount the form before verify resolves.
        const result = await account.verify(email, code);
        if (result === "ok") {
          void account.profile?.().then(profile => {
            if (profile?.usernameRequired) return window.ogb?.openPersonalInbox?.();
          }).catch(() => dispatch({ type: "error", message: t("settings.account.connectionFailed") }));
        }
        return result;
      }} complete={() => setVisible(false)} />
      <p className="mt-3 text-[12px] leading-4 text-ink-secondary">{t("onboarding.meet.orConnect")}</p>
    </div>
  );
}

const shortcuts = [
  { name: "Gemini", drivers: ["antigravityAgent", "geminiAgent"] },
  { name: "Grok", drivers: ["grokAgent", "grokBuild"] },
  { name: "DeepSeek", drivers: ["deepseekAgent"] },
  { name: "Mistral", drivers: ["mistral", "mistralVibeAgent"] },
  { name: "Qwen Code", drivers: ["qwenAgent"] },
  { name: "Kimi", drivers: ["kimiAgent"] },
  { name: "MiniMax", drivers: ["minimaxCodeAgent"] },
];

/** An AI the first run can land in the chat with: one that can run a bot, isn't OpenCode's free backup and hasn't failed
 * its test message. */
export const aiReadyForChat = (instance: InstanceInfo): boolean => aiRuns(instance) && !freeFallback(instance) && instance.aiTest !== "failed";

/** The first run's one screen, for a computer with no AI working yet: the sign-ins (Claude, ChatGPT and OpenCode), other
 * ways to connect, Set up later, and the usage-data box (none while the server's environment holds usage data off).
 * `onConnected` once an AI has answered its test message. */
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
  const available = state.instances.filter((entry) => entry.install && !entry.readOnly
    && (entry.access !== "custom" || entry.driverKind === "qwenAgent")
    && !entry.snapshot.authenticationUnavailableReason && !entry.snapshot.paidPlanRequired && !engineReady(entry)
    && !shown.some(({ instance }) => instance === entry));
  const providers = shortcuts.flatMap(({ name, drivers }) => {
    const instance = drivers.map((driver) => available.find((entry) => entry.driverKind === driver)).find(Boolean);
    return instance ? [{ name, instance }] : [];
  });

  const emailSignup = useEmailSignup();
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
        <h1 id="welcome-title" className="mt-6 max-w-[560px] text-[28px] font-normal leading-[34px] tracking-[-0.02em] text-ink">
          {t("onboarding.welcome.title", { app: productName() })}
        </h1>
        {emailSignup ?? (
          <p className="mt-2 max-w-[420px] text-[14px] leading-5 text-ink-secondary">{t("onboarding.welcome.connect")}</p>
        )}
        <div data-first-ais="" className="mt-3 flex w-[570px] max-w-full flex-wrap items-center justify-center gap-2">
          {shown.map(({ kind, instance }, index) => (
            <SignInPill key={kind} pill={pills[kind]} instance={instance} quiet={emailSignup !== null || index > 0} compact={first.length > 0}
              name={kind === "chatgpt" ? t("cloudSignIn.codex") : undefined}
              setUp={kind === "chatgpt" && instance?.snapshot.state !== "available"}
              waiting={(testing !== null && instance?.instanceId === waitsFor) || settling(instance)}
              onDialog={() => setDialog({ preferredId: instance?.instanceId })} onPick={instance && (() => setChosen(instance.instanceId))} />
          ))}
          {providers.map(({ name, instance }) => {
            const label = t("onboarding.meet.connectNamed", { name });
            return (
              <button key={name} type="button" title={label} aria-label={label} aria-haspopup="dialog"
                className="ui-button ui-button-pill"
                onClick={() => setDialog({ preferredId: instance.instanceId })}>
                {instance.driverKind !== "minimaxCodeAgent" && <InstanceProviderMark instance={instance} size={16} />}
                {name}
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-[13px] leading-[18px] text-ink-secondary">
          <button type="button" onClick={() => setDialog({})} className="rounded transition-colors hover:text-ink">{t("onboarding.meet.otherWays")}</button>
          <span aria-hidden="true"> · </span>
          <button type="button" data-welcome-later="" onClick={() => { step("later"); onLater(); }} className="rounded transition-colors hover:text-ink">{t("onboarding.meet.setupLater")}</button>
        </p>
        {failure && <p role="alert" className="mt-2 max-w-[420px] text-[13px] leading-[18px] text-danger">{failure}</p>}
        {usageData !== null && <label className="mt-8 flex max-w-[420px] cursor-pointer items-start gap-2 text-left text-[12px] leading-[18px] text-ink-secondary">
          <input type="checkbox" data-welcome-usage-data="" checked={usageData} onChange={(event) => onUsageData(event.target.checked)} className="mt-0.5 size-3.5 shrink-0 accent-accent" />
          <span>
            {t("onboarding.welcome.usageData")}{" · "}
            <a href={PRIVACY_DOCS_URL} target="_blank" rel="noopener noreferrer" className="text-accent-text hover:underline">{t("onboarding.welcome.usageDataLink")}</a>
          </span>
        </label>}
        {dialog && <ConnectAiDialog preferredId={dialog.preferredId} tested={tested} onChoose={setChosen} onClose={() => setDialog(null)} />}
      </div>
    </ConnectAiPlaceContext.Provider>
  );
}
