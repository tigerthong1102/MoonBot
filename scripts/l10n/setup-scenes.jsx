import { useEffect } from "react";
import { EmailCodeForm } from "@/components/EmailCodeForm";
import { ProviderGrid } from "@/components/onboarding/ProviderGrid";
import { StoreContext } from "@/state/store";
import { t } from "@/lib/i18n";
import { CloudSetup } from "@/components/CloudSetup";
import { AddDevicePanel } from "@/components/devices/AddDevicePanel";
import { setPendingIntent } from "@/lib/cloud-intent";
import { ThisWeek } from "@/components/settings/plan-parts";
import { SettingsLook } from "@/components/SettingsPrimitives";
import { CloudIntent } from "@/components/CloudIntent";
import { CloudEngineSignIn } from "@/components/CloudEngineSignIn";
import { CloudWelcome } from "@/components/cloud-welcome/CloudWelcome";
import { CloudUsageCardView, CloudUsageSettingsView, useUpgrade } from "@/components/CloudUsageMeter";
import { CLOUD_WELCOME_SHOWN, welcomeStepHint } from "@/lib/cloud-setup";

const noop = () => {};
const usage = {
  tier: "starter", resetsAt: Date.UTC(2027, 0, 1),
  meters: [{ kind: "computerHours", used: 285, max: 300 }, { kind: "voice", used: 1200000, max: 6000000 }],
  upgrades: [{ tier: "pro", amount: 4900 }, { tier: "max", amount: 9900 }],
};

function Preview({ trial }) {
  const upgrade = useUpgrade({
    upgradePreview: async () => ({ outcome: "preview", preview: {
      plan: "pro", price: 4900, chargeNow: trial ? 0 : 2340, tax: trial ? 0 : 230, trial, nextBillingAt: Date.UTC(2032, 1, 29),
    } }),
  }, usage, "app_usage");
  useEffect(() => { upgrade.start(); }, []);
  return upgrade.dialog;
}

export function setupScene(view) {
  setPendingIntent(view === "pending" ? t("cloudIntent.idea.digestText") : null);
  const steps = view === "welcome" ? ["bring", "engine", "files"] : ["bring", "engine"];
  const state = {
    config: { onboarding: { hintsSeen: [CLOUD_WELCOME_SHOWN, ...steps.map(welcomeStepHint)] } },
    instances: [], bots: [{ id: "bot", name: "Studio International" }], groups: [], selectedId: "bot",
  };
  if (view === "checklist") {
    state.config.onboarding.hintsSeen = [];
    state.instances.push({ instanceId: "claude", snapshot: { state: "available", authenticated: false } });
    state.connected = true;
    state.routines = [];
    state.activeView = "chat";
  }
  if (view === "lent") window.ogb.cloudPlan = {};
  const upgrade = { busy: null, note: { tone: "bad", text: t("usageMeter.err.trialCharge") }, onUpgrade: noop };
  const addDevice = start => <div className="p-4" data-settings-look="simple">
    <AddDevicePanel here cloud={false} devices={[]} loaded network={null} networkAction={null} tailnetAddress={null}
      start={start} onBack={noop} onConnected={noop} phoneSteps={null} canConnectServer={false} onGetCloud={noop} />
  </div>;
  const views = {
    accountEntry: <div className="flex min-h-full flex-col items-center justify-center px-4 py-6 text-center">
      <div data-account-entry="" className="mt-5 w-[380px] max-w-full">
        <EmailCodeForm inlineSignup sendCode={noop} verifyCode={noop} complete={noop} />
        <p className="mt-3">{t("onboarding.meet.orConnect")}</p>
      </div>
      <ProviderGrid onChoose={noop} instances={[
        "codex", "claudeAgent", "geminiAgent", "openai-compat", "grokAgent", "deepseekAgent",
      ].map(driverKind => ({
        instanceId: driverKind === "openai-compat" ? "openrouter" : driverKind,
        driverKind, install: true, snapshot: { state: "missing" },
      }))} />
    </div>,
    devices: addDevice(null), addCloud: addDevice("cloud"),
    checklist: <CloudSetup viewer={{ hosted: false, canSave: true, cloudHome: true }} />,
    pending: <CloudIntent />, intent: <CloudIntent />, signin: <CloudEngineSignIn />,
    files: <CloudWelcome />, lent: <CloudWelcome />, welcome: <CloudWelcome />,
    limits: <SettingsLook.Provider value><div className="p-4" data-settings-look="simple"><ThisWeek usage={usage} upgrade={upgrade} /></div></SettingsLook.Provider>,
    usage: <div className="p-4"><CloudUsageSettingsView usage={usage} upgrade={upgrade} /></div>,
    usageCard: <div className="p-4"><CloudUsageCardView usage={usage} meters={usage.meters} band="near" upgrade={upgrade} onHide={noop} onSeeAll={noop} /></div>,
    paidUpgrade: <Preview trial={false} />, trialUpgrade: <Preview trial />,
  };
  if (!views[view]) throw Error("No scene " + view);
  return <StoreContext.Provider value={{ state, dispatch: noop, refreshInstances: noop }}>{views[view]}</StoreContext.Provider>;
}
