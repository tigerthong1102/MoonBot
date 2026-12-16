/** Offline browser fixtures. Native bridge callbacks never reach an account or provider. */
import { setupScene } from "./setup-scenes.jsx";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { loadLocale, t } from "@/lib/i18n";
import { CloudAddSheet } from "@/components/CloudAddDialog";
import { SettingsLook } from "@/components/SettingsPrimitives";
import { CloudCancelSheet } from "@/components/CloudCancelPlan";
import { CloudAccountSettings } from "@/components/CloudAccountSettings";
import { KeepPlanButton } from "@/components/settings/plan-parts";
import { CloudKeepHere } from "@/components/CloudKeepHere";
import { ChooseScreen } from "@/components/cloud-buy/ChooseScreen";
import { PayScreen } from "@/components/cloud-buy/PayScreen";

const now = Date.UTC(2026, 9, 8, 12);
const allowances = { cpus: 4, cpuKind: "shared", memoryMb: 4096, swapMb: 4096, diskGb: 10, maxDiskGb: 100,
  computers: 15, computerHours: 300, voiceCharacters: 60_000, snapshotDays: 14 };
const offer = { plans: [
  { tier: "starter", label: "Starter", amount: 1500, allowances, trialDays: 1 },
  { tier: "pro", label: "Pro", amount: 4900, allowances, trialDays: 7 },
  { tier: "max", label: "Max", amount: 9900, allowances },
], recommended: "pro", creditUsd: 5, reminderDays: 2, refundDays: 14 };
const email = "very.long.address.for.an.account@devices.example.invalid";
const noop = () => {};
const actions = { cancel: async () => ({ outcome: "cancelled", surveyed: true }), keep: async () => ({ outcome: "failed" }) };
const renewal = { trial: false, team: "Studio Global", renewsAt: now + 604800000, keptDays: 0.5 };
const move = { keepHere: async () => ({ shown: true, moved: true, on: false }), setKeepHere: noop, onNotice: () => noop };
const root = createRoot(document.getElementById("root"));
const settings = node => <SettingsLook.Provider value><div className="p-4" data-settings-look="simple">{node}</div></SettingsLook.Provider>;
const sheet = (kind, node) => <CloudAddSheet kind={kind} staging={false} onClose={noop}>{node}</CloudAddSheet>;
const waitFor = async selector => {
  for (let i = 0; i < 50; i++) {
    const el = document.querySelector(selector);
    if (el) return el;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw Error("Missing " + selector);
};
window.renderScene = async (code, view) => {
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  window.ogb = { cloudAccount: { state: async () => view === "code" ? {
    status: "connecting", enrollment: { userCode: "ABCDE-FGHJK", expiresAt: now }
  } : { status: "unavailable", message: "signout-storage-failed", reset: true }, onState: () => noop, resetSaved: noop } };
  const scenes = {
    choose: sheet("offer", <ChooseScreen offer={offer} now={now} botsHere signedOut />),
    pay: sheet("waiting", <PayScreen plan="pro" offer={offer} email={email} link browser="checkout" />),
    late: sheet("waiting", <PayScreen plan="starter" offer={offer} email={email} link late failed browser="checkout" />),
    cancel: <CloudCancelSheet renewal={renewal} actions={actions} onClose={noop} />,
    done: <CloudCancelSheet renewal={{ ...renewal, trial: true, keptDays: 0 }} actions={actions} onClose={noop} />,
    resume: settings(<KeepPlanButton actions={actions} />),
    reset: settings(<CloudAccountSettings part="account" />),
    code: settings(<CloudAccountSettings part="account" />),
    replace: settings(<CloudKeepHere bridge={move} />),
  };
  const scene = scenes[view] ?? setupScene(view);
  flushSync(() => root.render(scene));
  if (view.endsWith("Upgrade")) await waitFor('[role="alertdialog"]');
  if (view === "lent" || view === "files") await waitFor('[data-welcome-files="folders"]');
  if (view === "choose") {
    (await waitFor("button[aria-expanded]")).click();
    await waitFor("[data-plan-buy]");
  } else if (view === "done") {
    (await waitFor("[data-cloud-cancel-confirm]")).click();
    await waitFor('[data-cloud-cancel-sheet="done"]');
  } else if (view === "resume") {
    (await waitFor("[data-cloud-cancel]")).click();
    if ((await waitFor('[role="status"]')).textContent !== t("cloudCancel.failed")) throw Error("Wrong renewal warning");
  } else if (view === "replace") {
    (await waitFor('[role="switch"]')).click();
    await waitFor("[data-settings-dialog]");
  } else if (view === "reset") {
    await waitFor("[data-cloud-reset]");
    if (!document.body.textContent.includes(t("cloudAccount.storageFailed"))) throw Error("Wrong reset warning");
  } else if (view === "code") await waitFor("[data-cloud-code]");
  // Force style and font resolution for this language before measuring each box.
  document.body.getBoundingClientRect();
  for (const animation of document.getAnimations()) {
    if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
  }
  await document.fonts.ready;
  await Promise.all([...document.images].map(img => img.decode()));
};
