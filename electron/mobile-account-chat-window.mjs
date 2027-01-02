import { accountIssuer, accountGateway } from "./account-sign-in.mjs";
import { humanCheck } from "./account-human-check.mjs";
import { readFileSync } from "node:fs";
import { inboxSkinCSS } from "../cloudflare/control-plane/inbox/skin-css.mjs";
import { DEFAULT_SKIN, isKnownSkin, skinChrome } from "./skin-overlay.cjs";
import nativeText from "./native-text.cjs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { nativeAccount, accountOrigin, MAX_MESSAGE_BYTES } from "./native-mobile-account.mjs";
import { app, BrowserWindow, dialog, safeStorage, session, shell } from "electron";
import { signPersonalApproval } from "./personal-approval.mjs";
import { companionAccountCleanupPending, storedAccount } from "./companion-account-documents.mjs";

const cookieName = "__Host-startupbot-mobile";

const localPage = new URL("./mobile-chat/index.html", import.meta.url);

function accountText(language) {
  const { t, intlTag } = nativeText.createNativeText({ saved: language });
  return {
    language: intlTag(),
    settingsLabel: t("native.menu.settings"),
    maxMessageBytes: MAX_MESSAGE_BYTES,
    toolLabels: {
      nextTime: t("mobileChat.nextTime"),
      unknownErase: t("mobileChat.aiState_unconfirmed"),
      privacy: t("settings.general.privacy"),
      eraseHistory: t("mobileChat.eraseHistory"),
      eraseHistoryConfirm: t("mobileChat.eraseHistoryConfirm"),
      tools: t("sidebar.tools"),
      history: t("personalInbox.conversations"),
      you: t("sidebar.profile.you"),
      openBrowser: t("native.accountChat.browserOpen"),
      search: t("sidebar.search"),
      noResults: t("chat.find.noResults"),
      rename: t("rail.rename"),
      pin: t("sidebar.bot.pin"),
      unpin: t("sidebar.bot.unpin"),
      archive: t("task.archive"),
      archived: t("task.archived"),
      unarchive: t("task.unarchive"),
      copy: t("chat.export.copyConversation"),
      copied: t("chat.copyMessageDone"),
      copyFailed: t("chat.copyMessageFailed"),
      model: t("model.simple.model"),
      save: t("native.picker.save"),
      close: t("native.accountChat.closeReport"),
      remove: t("native.role.delete"),
      edit: t("native.role.edit"),
      cancel: t("native.common.cancel"),
      stop: t("kenGoal.stop"),
      aiFirst: t("mobileChat.aiFirst"),
      aiExpiry: t("mobileChat.aiExpiry"),
      aiPriorConfirmed: t("mobileChat.aiPriorConfirmed"),
      aiRemaining: t("mobileChat.aiRemaining"),
      aiState_completed: t("mobileChat.aiState_completed"),
      aiState_dispatched: t("mobileChat.aiState_dispatched"),
      aiState_incomplete: t("mobileChat.aiState_incomplete"),
      aiState_planned: t("mobileChat.aiState_planned"),
      aiState_received: t("mobileChat.aiState_received"),
      aiState_reserved: t("mobileChat.aiState_reserved"),
      aiState_skipped: t("mobileChat.aiState_skipped"),
      aiState_unconfirmed: t("mobileChat.aiState_unconfirmed"),
      aiConsent: t("mobileChat.aiConsent"),
      aiPerRun: t("mobileChat.aiPerRun"),
      aiPrompt: t("mobileChat.aiPrompt"),
      aiReview: t("mobileChat.aiReview"),
      aiRuns: t("mobileChat.aiRuns"),
      aiSchedule: t("mobileChat.aiSchedule"),
      aiScheduleEnded: t("mobileChat.aiScheduleEnded"),
      aiTotal: t("mobileChat.aiTotal"),
      todayAndReminders: t("mobileChat.todayAndReminders"),
      todayEmpty: t("mobileChat.todayEmpty"),
      reminderNote: t("mobileChat.reminderNote"),
      reminderLabel: t("mobileChat.reminderLabel"),
      dailyAt: t("mobileChat.dailyAt"),
      addReminder: t("mobileChat.addReminder"),
      removalPending: t("mobileChat.removalPending"),
      undo: t("mobileChat.undo"),
      reminders_changed: t("mobileChat.reminders_changed"),
      reminders_full: t("mobileChat.reminders_full"),
      ai_routines_unavailable: t("mobileChat.ai_routines_unavailable"),
      confirm: t("mobileChat.confirm"),
    },
    labels: {
      reportTokens: t("native.accountChat.reportTokens"),
      reportInput: t("native.accountChat.reportInput"),
      reportOutput: t("native.accountChat.reportOutput"),
      reportModels: t("native.accountChat.reportModels"),
      reportPeriod: t("native.accountChat.reportPeriod"),
      reportLifetime: t("native.accountChat.reportLifetime"),
      reportToday: t("native.accountChat.reportToday"),
      closeReport: t("native.accountChat.closeReport"),
      reportTitle: t("native.accountChat.reportTitle"),
      reportAvailable: t("native.accountChat.reportAvailable"),
      reportExpires: t("native.accountChat.reportExpires"),
      reportSettled: t("native.accountChat.reportSettled"),
      reportPending: t("native.accountChat.reportPending"),
      reportOwn: t("native.accountChat.reportOwn"),
      reportPrior: t("native.accountChat.reportPrior"),
      reportMissing: t("native.accountChat.reportMissing"),
      accountSecurity: t("native.accountChat.accountSecurity"),
      methodChoice: t("mobileChat.code"),
      passwordLabel: t("native.accountChat.passwordLabel"),
      factorLabel: t("native.accountChat.factorLabel"),
      credentials: t("native.accountChat.credentials"),
      verification: t("native.accountChat.verification"),
      tryAgain: t("native.recovery.retry.button"),
      signInLimited: t("native.accountChat.signInLimited"),
      deliveryUnconfirmed: t("native.accountChat.deliveryUnconfirmed"),
      allowAndSend: t("native.accountChat.allowAndSend"),
      chatDisclosure: t("native.accountChat.chatDisclosure"),
      notNow: t("native.accountChat.notNow"),
      deviceLogin: t("native.accountChat.deviceLogin"),
      deviceMatch: t("native.accountChat.deviceMatch"),
      devicePending: t("native.accountChat.devicePending"),
      deviceExpired: t("native.accountChat.deviceExpired"),
      browserOpen: t("native.accountChat.browserOpen"),
      legacyCode: t("native.accountChat.legacyCode"),
      heading: t("native.accountChat.heading"),
      intro: t("native.accountChat.intro"),
      codeLabel: t("native.accountChat.codeLabel"),
      saving: t("native.accountChat.saving"),
      loginButton: t("native.accountChat.loginButton"),
      sign: t("native.accountChat.sign"),
      change: t("native.accountChat.change"),
      phoneOnly: t("native.accountChat.phoneOnly"),
      historyFull: t("native.accountChat.historyFull"),
      create: t("native.accountChat.create"),
      budget: t("native.accountChat.budget"),
      quota: t("native.accountChat.quota"),
      full: t("native.accountChat.full"),
      refresh: t("native.accountChat.refresh"),
      logout: t("native.accountChat.logout"),
      older: t("native.accountChat.older"),
      terms: t("native.accountChat.terms"),
      send: t("native.accountChat.send"),
      prompt: t("native.accountChat.prompt"),
      threads: t("native.accountChat.threads"),
      loading: t("native.accountChat.loading"),
      sending: t("native.accountChat.sending"),
      waiting: t("native.accountChat.waiting"),
      invalid: t("native.accountChat.invalid"),
      tooLong: t("native.accountChat.tooLong"),
      code: t("native.accountChat.code"),
      denied: t("native.accountChat.denied"),
      expired: t("native.accountChat.expired"),
      balance: t("native.accountChat.balance"),
      limit: t("native.accountChat.limit"),
      unavailable: t("native.accountChat.unavailable"),
      uncertain: t("native.accountChat.uncertain"),
      conflict: t("native.accountChat.conflict"),
      removed: t("native.accountChat.removed"),
      offline: t("native.accountChat.offline"),
      confirm: t("native.accountChat.confirm"),
      opening: t("native.accountChat.opening"),
      empty: t("native.accountChat.empty"),
      emailLabel: t("native.accountChat.emailLabel"),
    },
  };
}

export function configuredAccountChat(environment, unavailable, metadata) {
  const issuer = metadata ? metadata.startupbotAccountOrigin : environment.STARTUPBOT_PILOT_ACCOUNT_ORIGIN;
  return createMobileAccountChatWindow(environment, unavailable, metadata?.startupbotMobileOrigin, issuer);
}

export function createMobileAccountChatWindow(environment, unavailable, packagedOrigin, issuer) {
  const configured = packagedOrigin || environment.STARTUPBOT_ACCOUNT_CHAT_ORIGIN;
  if (!configured) return { sync() {} };
  const mode = packagedOrigin ? "email" : environment.STARTUPBOT_ACCOUNT_CHAT_SIGN_IN ?? "desktop";
  const native = mode === "email";
  if (!accountOrigin(configured) || (!native && (mode !== "desktop" || configured !== environment.OMB_CONTROL_PLANE_URL)))
    throw Error("Account chat requires the configured HTTPS account service");
  const url = new URL(configured);
  let current;
  let skin = DEFAULT_SKIN;
  function applySkin(next) {
    if (!native || !isKnownSkin(next)) return;
    skin = next;
    const win = current?.window;
    if (!win || win.isDestroyed()) return;
    win.setBackgroundColor(skinChrome(skin).color);
    win.webContents.send("account-update", { skin });
  }
  function stop(entry) {
    clearTimeout(entry.timer);
    if (!entry.window.isDestroyed()) entry.window.destroy();
    void entry.partition.clearStorageData().catch(() => {});
  }
  async function display(entry) {
    if (current !== entry || entry.window.isDestroyed() || entry.loaded) return;
    const page = new URL("/mobile", url);
    if (entry.language) page.searchParams.set("lang", entry.language);
    await entry.window.loadURL(page.href);
    if (current !== entry || entry.window.isDestroyed()) return;
    entry.loaded = true;
  }
  async function signIn(entry) {
    try {
      if (!entry.account) return await display(entry);
      const response = await fetch(url.origin + "/mobile/login", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
        headers: { origin: url.origin, authorization: "Bearer " + entry.account.accountToken, "content-type": "application/json" },
        body: JSON.stringify({ client: "desktop-account", account: entry.account.userId, email: entry.account.email }),
      });
      if (response.status === 401 || response.status === 403) return await display(entry);
      if (!response.ok) throw Error("Account service unavailable");
      const cookie = response.headers.getSetCookie().find(line => line.startsWith(cookieName + "="));
      const handle = cookie?.split(";", 1)[0].slice(cookieName.length + 1);
      if (!handle || !/^[A-Za-z0-9_-]{43}$/.test(handle)) throw Error("Account session unavailable");
      if (current !== entry || entry.window.isDestroyed()) return;
      await entry.partition.cookies.set({ url:url.origin, name:cookieName, value:handle, path:"/", secure:true, httpOnly:true, sameSite:"strict" });
      if (current !== entry || entry.window.isDestroyed()) return;
      await display(entry);
      if (current !== entry || entry.window.isDestroyed()) return;
      entry.timer = setTimeout(() => void signIn(entry), 7 * 3600_000);
    } catch {
      if (current === entry && !entry.window.isDestroyed()) {
        if (!entry.loaded) { current = undefined; stop(entry); unavailable(); return; }
        entry.timer = setTimeout(() => void signIn(entry), 20000);
      }
    }
  }
  function selected(credentials) {
    const stored = !companionAccountCleanupPending(credentials) && storedAccount(credentials);
    return stored?.accountToken ? stored : null;
  }
  function sync(credentials) {
    if (!current) return;
    const account = selected(credentials);
    if (account?.userId === current.account?.userId && account?.accountToken === current.account?.accountToken) return;
    const previous = current;
    current = undefined;
    stop(previous);
  }
  function open(credentials, language) {
    sync(credentials);
    if (current && !current.window.isDestroyed()) {
      current.window.show(); current.window.focus();
      return;
    }
    const account = selected(credentials);
    const partition = session.fromPartition("account-chat-" + randomUUID());
    partition.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    partition.setPermissionCheckHandler(() => false);
    const preload = native ? fileURLToPath(new URL("./mobile-chat/preload.cjs",import.meta.url)) : undefined;
    const window = new BrowserWindow({ width: 920, height: 760, show:false, title:"StartupBot",
      ...(native ? { backgroundColor: skinChrome(skin).color } : {}),
      webPreferences:{session:partition,preload,sandbox:true,contextIsolation:true,nodeIntegration:false} });
    const entry = { account, language, partition, window, timer:undefined, loaded:false };
    current = entry;
    window.webContents.setWindowOpenHandler(() => ({ action:"deny" }));
    const restrict = (event, target) => { if (native || new URL(target).origin !== url.origin) event.preventDefault(); };
    window.webContents.on("will-navigate", restrict);
    window.webContents.on("will-redirect", restrict);
    window.on("closed", () => { if (current === entry) current = undefined; clearTimeout(entry.timer); void partition.clearStorageData().catch(() => {}); });
    window.show();
    if (!native) return void signIn(entry);
    partition.on("will-download", event => event.preventDefault());
    const contents = window.webContents;
    const client = nativeAccount(configured, change => {
      if (current === entry && !window.isDestroyed()) contents.send("account-update",change);
    }, fetch, target => shell.openExternal(target), issuer, async () => {
      if (window.isDestroyed() || current !== entry) return false;
      const labels = accountText(language).toolLabels;
      const {response} = await dialog.showMessageBox(window, {
        type:"warning", message:labels.eraseHistory, detail:labels.eraseHistoryConfirm,
        buttons:[labels.cancel,labels.eraseHistory], defaultId:0, cancelId:0, noLink:true,
      });
      return response === 1 && !window.isDestroyed() && current === entry;
    }, async (confirmation, text) => {
      if (window.isDestroyed() || current !== entry) return false;
      const {response} = await dialog.showMessageBox(window, {
        type:"question", message:"Use your OpenAI key?",
        detail:"GPT-4o mini will receive this message and up to four recent exchanges. OpenAI bills your key, up to $0.020122 per send. StartupBot credits stay unchanged. Standard rate through Jan 11, 2027 UTC. Usage may remain pending.\n\n" + (text.length > 180 ? text.slice(0, 180) + "…" : text),
        buttons:[accountText(language).toolLabels.cancel,"Send with OpenAI"], defaultId:0, cancelId:0, noLink:true,
      });
      if (response !== 1 || window.isDestroyed() || current !== entry) return false;
      return signPersonalApproval(app.getPath("userData"), safeStorage, confirmation);
    }, issuer === accountIssuer || (issuer === undefined && configured === accountGateway)
      ? {language, check: signal => humanCheck(window, signal, accountText(language).labels.sign)}
      : undefined);
    window.once("closed", client.dispose);
    // A reload must not leave a signed-in main process behind a new login form.
    contents.once("did-finish-load", () => contents.once("did-start-navigation", () => {
      if (!window.isDestroyed()) window.destroy();
    }));
    contents.once("render-process-gone", () => { if (!window.isDestroyed()) window.destroy(); });
    contents.ipc.handle("account-request", (event, op, args) => {
      if (current !== entry || !event.senderFrame || event.senderFrame !== contents.mainFrame ||
          event.senderFrame.url !== localPage.href) return {error:"denied"};
      if (op === "info") {
        try {
          const styles = inboxSkinCSS(readFileSync(new URL("../src/styles.css", import.meta.url), "utf8"));
          return { ...accountText(language), host: url.host, skin, styles, inApp: client.inApp };
        } catch {
          current = undefined;
          stop(entry);
          unavailable();
          return { error: "unavailable" };
        }
      }
      return client.run(op,args);
    });
    void window.loadURL(localPage.href).catch(() => {
      if (current === entry) { current = undefined; stop(entry); unavailable(); }
    });
  }
  return { sync, open, applySkin, owns: window => current?.window === window };
}
