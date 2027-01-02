import { createHash } from "node:crypto";
import {stationMemory} from "./business-api/station-memory.mjs";
import {businessCounter} from "./business-api/counter.mjs";
import { resumeInboxTransfers } from "./inbox-transfer-recovery.mjs";
import { humanCheck } from "./account-human-check.mjs";
import { sharedAccount, sharedIssuer } from "./shared-account.mjs";
import { installPaidPlanChat } from "./paid-plan-chat.mjs";
import { registerPrivateTwin } from "./inbox-private-twin.mjs";
import { showInboxReview } from "./twin-inbox-review-window.mjs";
import { confirmInboxPages } from "./twin-inbox-review.mjs";
import { generatedStatus, recoverGenerated } from "./twin-online-generated.mjs";
import { readExactStatus,recoverExact } from "./twin-online-exact.mjs";
import { exactReplyJournal } from "./twin-exact-journal.mjs";
import { createRoutineQuestionBridge } from "./twin-routine-question.mjs";
import { createTwinInboxPairing } from "./twin-inbox-pairing.mjs";
import { personalAccountUpdates } from "./personal-account-updates.mjs";
import { watchInboxIdentities } from "./personal-inbox-identity-watch.mjs";
import { cleanEmail } from "./cloud-signin.mjs";
import { personalInboxBots } from "./personal-inbox-bots.mjs";
import path from "node:path";
import { createRequire } from "node:module";
import { configuredInboxOrigin } from "./startupbot-identity.mjs";
import { jsonFile } from "./desktop-prefs.mjs";
import { watchMessageAlerts } from "./inbox-notifications.mjs";
import { app, BrowserWindow, dialog, Notification, session, shell, systemPreferences, WebContentsView } from "electron";
import { fileURLToPath } from "node:url";
import { registerInboxFiles } from "./personal-inbox-files.mjs";
import { installInboxVoice, registerInboxVoice } from "./personal-inbox-voice.mjs";
import { speechBusy } from "./speech.mjs";
import { askForMicrophone } from "./privacy-settings.mjs";

const panels = new WeakMap();
const skins = new WeakMap();
const reading = new WeakMap();

function applyReading(page, settings) {
  void page.executeJavaScript("Object.assign(document.documentElement.dataset, " + settings + ");void 0")
    .catch(() => { if (reading.get(page) === settings) reading.delete(page); });
}

function syncReading(page, bounds) {
  const text = ["small", "large", "xl", "xxl"].includes(bounds.text) ? bounds.text : "";
  const column = ["wide", "full"].includes(bounds.column) ? bounds.column : "";
  const paper = bounds.paper === true ? "on" : "";
  const settings = JSON.stringify({ readingSize: text, readingWidth: column, readingPaper: paper });
  if (reading.get(page) === settings) return;
  reading.set(page, settings);
  if (page.getURL() && !page.isLoadingMainFrame()) applyReading(page, settings);
}

const partition = "persist:startupbot-personal-inbox";
const requestMicrophone = () => process.platform !== "darwin" || askForMicrophone({ available: true, systemPreferences });

async function waitForWorkspace(win) {
  const page = win.webContents;
  if (page.getURL() && !page.isLoadingMainFrame()) return;
  await new Promise((resolve, reject) => {
    const done = () => finish(resolve);
    const stopped = () => finish(() => reject(Error("StartupBot workspace is unavailable")));
    const timer = setTimeout(stopped, 20000);
    function finish(callback) {
      clearTimeout(timer);
      page.off("did-stop-loading", done);
      win.off("closed", stopped);
      callback();
    }
    page.once("did-stop-loading", done);
    win.once("closed", stopped);
  });
}

async function personalAccountProfile(origin) {
  if (!origin) throw new Error("StartupBot account service is unavailable");
  const account = session.fromPartition(partition);
  if (!(await account.cookies.get({ url: origin })).length) return null;
  const response = await account.fetch(origin + "/api/me", {
    credentials: "include", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("StartupBot account service is unavailable");
  const { email, username, twinHandle, usernameRequired } = await response.json();
  if (typeof email !== "string" || !email) throw new Error("Invalid StartupBot account");
  const owner = usernameRequired === true ? null : username ?? twinHandle;
  return { email, usernameRequired: usernameRequired === true, username: typeof owner === "string" && /^[a-z][a-z0-9_-]{2,29}$/.test(owner) ? owner : null };
}

export async function personalAccountEmail(origin) {
  return (await personalAccountProfile(origin))?.email ?? null;
}

export async function signOutPersonalAccount(origin) {
  if (!origin) throw new Error("StartupBot account service is unavailable");
  const response = await session.fromPartition(partition).fetch(origin + "/api/auth/sign-out", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
    credentials: "include", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("StartupBot sign-out failed");
}

export async function showPersonalInbox(window, origin, language, requestSignIn, { localWorkspace, room, shareSkill, localRequest, safeStorage, translate, inboxProof, localRuntime }) {
  if (!window || window.isDestroyed() || !origin) return;
  const target = room ? "room=" + encodeURIComponent(room) : shareSkill ? "shareSkill=" + shareSkill : "";
  const existing = panels.get(window)?.view;
  if (existing) {
    if (target) await existing.webContents.executeJavaScript(
      "if (location.origin === " + JSON.stringify(origin) + ") location.hash = " + JSON.stringify(target),
    );
    existing.webContents.focus();
    return;
  }
  const view = new WebContentsView({ webPreferences: {
    partition, preload: fileURLToPath(new URL("./personal-inbox-preload.cjs", import.meta.url)),
    additionalArguments: ["--startupbot-inbox-origin=" + origin],
    nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false,
  } });
  const page = view.webContents;
  const workspace = window.webContents;
  registerInboxFiles(page, origin, window);
  if (localWorkspace() && inboxProof && localRuntime) registerPrivateTwin({
    page,origin,localRequest,inboxProof,localRuntime,translate,
    active:()=>panels.get(window)?.view===view && !page.isDestroyed() && localWorkspace(),
    account:async()=>{
      const response=await page.session.fetch(origin+"/api/me",{
        credentials:"include",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000),
      });
      return response.ok ? (await response.json()).id : null;
    },
    show:options=>showInboxReview(window,options,skins.get(window)),
  });
  if (localWorkspace()) {
    view.setBackgroundColor("#00000000");
    page.on("did-finish-load", () => {
      const settings = reading.get(page);
      if (settings && new URL(page.getURL()).origin === origin) applyReading(page, settings);
      if (!workspace.isDestroyed()) page.setZoomFactor(workspace.getZoomFactor());
    });
  }
  const bots = personalInboxBots(window, page, origin, localRequest, language, { safeStorage, translate });
  const disposeVoice = registerInboxVoice({ page, workspace, origin, localWorkspace, requestMicrophone, canStartDictation: () => !speechBusy() });
  const invitePath = origin + "/desktop/invite-bot/";
  page.setWindowOpenHandler(({ url }) => {
    if (bots && url.startsWith(invitePath)) bots.invite(url.slice(invitePath.length));
    return { action: "deny" };
  });
  const fit = () => {
    if (localWorkspace()) return;
    const [width, height] = window.getContentSize();
    view.setBounds({ x: 0, y: 40, width, height: Math.max(1, height - 40) });
  };
  const close = () => {
    if (panels.get(window)?.view !== view) return;
    panels.delete(window);
    disposeVoice.close();
    window.off("resize", fit);
    window.off("closed", close);
    workspace.off("did-navigate", close);
    if (!window.isDestroyed()) {
      window.contentView.removeChildView(view);
      workspace.focus();
      workspace.send("personal-inbox:visibility", false);
      workspace.send("personal-account:changed");
    }
    if (!page.isDestroyed()) page.close();
  };
  const navigate = (event, target) => {
    if (bots && target.startsWith(invitePath)) {
      event.preventDefault();
      bots.invite(target.slice(invitePath.length));
    } else if (target === origin + "/desktop/sign-in") {
      event.preventDefault();
      close();
      void requestSignIn().catch(() => {});
    } else if (target === origin + "/desktop/back") {
      event.preventDefault();
      close();
    } else if (!URL.canParse(target) || new URL(target).origin !== origin) {
      event.preventDefault();
    }
  };
  page.on("will-navigate", navigate);
  page.on("will-redirect", navigate);
  page.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "ArrowLeft" && input.alt) {
      event.preventDefault();
      close();
    }
  });
  page.once("render-process-gone", close);
  page.on("did-navigate", disposeVoice.reset);
  panels.set(window, { view, close });
  view.setVisible(false);
  window.contentView.addChildView(view);
  window.on("resize", fit);
  window.once("closed", close);
  workspace.once("did-navigate", close);
  fit();
  let timer;
  try {
    const params = new URLSearchParams({ desktop: "1", hostAuth: "1", lang: language });
    if (skins.has(window)) params.set("skin", skins.get(window));
    if (bots) params.set("bots", "1");
    const load = async () => {
      await new Promise((resolve, reject) => {
        page.once("dom-ready", resolve);
        page.loadURL(origin + "/?" + params + (target ? "#" + target : "")).catch(reject);
      });
      if (page.isDestroyed() || new URL(page.getURL()).origin !== origin) throw Error("Inbox unavailable");
      return page.mainFrame.executeJavaScript(`new Promise(resolve => {
        const panels = document.querySelectorAll("#inbox, #signin, #twin-username-setup, #startup-retry");
        if (!panels.length) return resolve(false);
        const check = () => {
          if (Array.from(panels).some(panel => !panel.hidden)) {
            observer.disconnect();
            resolve(true);
          }
        };
        const observer = new MutationObserver(check);
        for (const panel of panels) observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
        check();
      })`);
    };
    const ready = await Promise.race([load(), new Promise(resolve => { timer = setTimeout(() => resolve(false), 18000); })]);
    if (panels.get(window)?.view !== view) return;
    if (!ready || page.isDestroyed() || new URL(page.getURL()).origin !== origin) throw Error("Inbox unavailable");
    if (localWorkspace()) workspace.send("personal-inbox:visibility", true);
    else view.setVisible(true);
    page.focus();
  } catch (error) {
    if (panels.get(window)?.view !== view) return;
    close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function createPersonalInbox({ window, locale, isLocal, showLocal, previousChoice, localRequest, inboxProof, localRuntime, translate, safeStorage, planCredentials }) {
  const metadata = createRequire(import.meta.url)("../package.json");
  const issuer = sharedIssuer(metadata.startupbotAccountOrigin || (!app.isPackaged && process.env.STARTUPBOT_PILOT_ACCOUNT_ORIGIN));
  const shared = issuer && sharedAccount(issuer, () => session.fromPartition("persist:startupbot-account-" + encodeURIComponent(issuer)), planCredentials);
  function installPlanChat(ipcMain, guard) {
    installPaidPlanChat({ ipcMain, guard, session: shared?.planSession, openExternal: url => shell.openExternal(url) });
  }
  function origin() {
    if (shared) return null;
    return configuredInboxOrigin(process.env.STARTUPBOT_INBOX_ORIGIN, metadata.startupbotInboxOrigin,
      jsonFile(path.join(app.getPath("userData"), "inbox-service.json")).read);
  }
  function watchIdentities(win) {
    if (origin() && Notification.isSupported()) watchMessageAlerts({
      win, origin: origin(), session: session.fromPartition(partition), isLocal,
      panelVisible: () => !!panels.get(win)?.view,
      open: id => { win.show(); win.focus(); void open(false, id).catch(() => {}); },
      show(invite, click) {
        const notification = new Notification({ title: "StartupBot", body: translate(invite ? "personalInbox.invitation" : "chat.newMessagesAria") });
        notification.on("click", click);
        notification.show();
        return notification;
      },
    });
    void resumeInboxTransfers(win, origin(), partition).catch(() => {});
    watchInboxIdentities({ win, origin, isLocal, inboxSession: () => session.fromPartition(partition), localRequest, locale, safeStorage, startBots: personalInboxBots });
  }
  async function requestSignIn(win, inbox) {
    await waitForWorkspace(win);
    if (!isLocal(win)) {
      await showLocal();
      if (win.isDestroyed()) return;
      await waitForWorkspace(win);
    }
    if (!isLocal(win)) throw Error("Open StartupBot on this computer.");
    win.webContents.send("personal-account:prompt", inbox);
  }
  async function open(accountOnly = false, room, shareSkill) {
    const win = window();
    win.show();
    if (accountOnly) return requestSignIn(win, false);
    const existing = panels.get(win)?.view;
    if (existing && !room && !shareSkill) { existing.webContents.focus(); return; }
    const base = origin();
    const email = await personalAccountEmail(base);
    if (win.isDestroyed()) return;
    if (!email) return requestSignIn(win, true);
    await waitForWorkspace(win);
    return showPersonalInbox(win, base, locale(), () => requestSignIn(win, true), {
      safeStorage, translate,
      localWorkspace: () => !win.isDestroyed() && isLocal(win), room, shareSkill, localRequest, inboxProof, localRuntime,
    });
  }
  function install(ipcMain, localOnly, requireMainWindowSender) {
    installInboxVoice(ipcMain, localOnly, requireMainWindowSender);
    function handle(channel, action) {
      ipcMain.handle(channel, localOnly(channel, (event, ...args) => {
        requireMainWindowSender(event);
        return action(event, ...args);
      }));
    }
    let pairing, disposePairing;
    const exactJournal = exactReplyJournal(path.join(app.getPath("userData"), "pending-exact-replies"));
    const generatedJournal = exactReplyJournal(path.join(app.getPath("userData"), "pending-generated-replies"));
    function accountRequest(base, current) {
      const account = session.fromPartition(partition);
      return async (route, data) => {
        if (!current()) throw Error("pairing_unavailable");
        const response = await account.fetch(base + "/api/" + route, {
          credentials: "include",
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          ...(data && {
            method: "POST",
            headers: { Origin: base, "Content-Type": "application/json" },
            body: JSON.stringify(data),
          }),
        }).catch(() => {
          if (!current()) throw Error("pairing_unavailable");
          throw Object.assign(Error("Inbox temporarily unavailable"), { code: "INBOX_NETWORK_UNAVAILABLE" });
        });
        if (!current()) throw Error("pairing_unavailable");
        if (response.status >= 500) throw Object.assign(Error("Inbox temporarily unavailable"), { code: "INBOX_NETWORK_UNAVAILABLE" });
        if (!response.ok) throw Error("pairing_unavailable");
        return response.json();
      };
    }
    const questions = createRoutineQuestionBridge({
      context: async () => {
        const win = window(), base = origin(), runtime = localRuntime();
        if (!runtime || !base || new URL(base).protocol !== "https:" || !isLocal(win)) throw Error("routine_question_unavailable");
        const current = () => !win.isDestroyed() && isLocal(win) && origin() === base && localRuntime() === runtime;
        const inbox = accountRequest(base,current), me = await inbox("me");
        const path = "/api/ai-twin/routines/question";
        return { win,base,current,inbox,owner:me.id, local: async body => {
          if (!current()) throw Error("routine_question_unavailable");
          const response = await localRequest(path,{method:"POST",headers:{"content-type":"application/json",...inboxProof(path,body)},
            body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:"error"});
          if (!current() || !response.ok) throw Error("routine_question_unavailable");
          return response.json();
        }};
      },
      approve: async (ctx,q) => ctx.current() && ctx.win.isFocused() && (await dialog.showMessageBox(ctx.win, {
        type:"question",message:translate("personalInbox.routineShare"),detail:[translate("personalInbox.routineTerms"),ctx.base,q.title,q.email,q.question,...q.choices,new Date(q.expires).toLocaleString()].join("\n\n"),
        buttons:[translate("native.common.cancel"),translate("personalInbox.routineShare")],defaultId:0,cancelId:0,
      })).response===1 && ctx.current(),
    });
    handle("personal-inbox:routine-question-choices",(_event,room)=>questions.choices(room));
    handle("personal-inbox:routine-question-share",(_event,routine,owner,room,peer)=>questions.share(routine,owner,room,peer));
    handle("personal-inbox:routine-question-stop",()=>questions.stop());
    function standalone(journal = exactJournal) {
      const win = window(),
        base = origin();
      if (!base || new URL(base).protocol !== "https:" || !isLocal(win)) throw Error("exact_reply_unavailable");
      return {
        origin: base,
        journal,
        inbox: accountRequest(base, () => !win.isDestroyed() && isLocal(win) && origin() === base),
      };
    }
    async function exactStatus() {
      if (pairing) return pairing.exact.status();
      const context = standalone(),
        me = await recoverExact(context);
      return readExactStatus(context.inbox, me);
    }
    handle("personal-inbox:twin-pair-start", async () => {
      disposePairing?.();
      const win = window(),
        base = origin(),
        runtime = localRuntime?.();
      if (!runtime || !base || new URL(base).protocol !== "https:" || !isLocal(win))
        throw Error("pairing_unavailable");
      const current = () => !win.isDestroyed() && isLocal(win) && origin() === base && localRuntime() === runtime;
      const localView = async (route) => {
        const response = await localRequest(route, { headers: inboxProof(route), cache: "no-store", signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw Error("pairing_unavailable");
        return response.json();
      };
      const instance = createTwinInboxPairing({
        exactJournal, generatedJournal,
        generatedProfile: choices => localView("/api/ai-twin/inbox-generated" + (choices ? "?release=choices" : "")),
        confirmGeneration: ({ room, title, question, provider, signal, mandate, context }) => confirmInboxPages({
          fields: [provider.name, provider.model, provider.destination, title, room, question, ...(mandate ? [mandate.name, mandate.instructions, ...context.map(entry => entry.text)] : [])],
          current, signal, translate, show: options => showInboxReview(win, options, skins.get(win)),
        }),
        generate: async (body, signal) => {
          if (!current()) throw Error("generated_reply_unavailable");
          const res = await localRequest("/api/ai-twin/inbox-generated", { method: "POST", cache: "no-store", signal,
            headers: { "content-type": "application/json", ...inboxProof("/api/ai-twin/inbox-generated", body) }, body: JSON.stringify(body) });
          if (!res.ok || !current()) throw Error("generated_reply_unavailable");
          const result = await res.json();
          if (body.release && typeof result.reviewedLesson === "boolean") {
            if (!result.reviewedLesson) return { answer: translate("personalInbox.ownerReview") };
            const answer = result.format === "list" ? "\n• " + result.answer : result.format === "short" ? result.answer : "\n" + result.answer;
            return { answer: translate("personalInbox.releasedAnswer", { answer }) };
          }
          return result;
        },
        reviewGenerated: ({ room, title, question, answer, signal }) => confirmInboxPages({
          fields: [title, room, question, answer], purpose: "publish",
          current, signal, translate, show: options => showInboxReview(win, options, skins.get(win)),
        }),
        approveGenerated: async ({ grant, chosen, kinds }) => {
          const p = grant.provider;
          const groupDelegation = grant.dailyLimit === undefined && !kinds.length && chosen.length === 1 &&
            chosen[0].kind === "group" && chosen[0].delegatedGroup === true;
          if (p.mandate) {
            if (!groupDelegation) return false;
            const review = await confirmInboxPages({
              fields: [grant.origin, grant.owner, chosen[0].title, chosen[0].id, p.name, p.model, p.destination,
                p.mandate.name, p.mandate.instructions,
                translate({ none: "personalInbox.groupMissionContextNone", recent: "personalInbox.groupMissionContextRecent", summary: "personalInbox.groupMissionContextSummary" }[p.mandate.context]),
                translate(p.mandate.approval === "automatic" ? "personalInbox.groupMissionAutomatic" : "personalInbox.groupMissionAsk"),
                translate("personalInbox.groupMissionTerms"), new Date(grant.expires).toLocaleString()],
              current, translate, signal: AbortSignal.timeout(600000), purpose: "mandate", show: options => showInboxReview(win, options, skins.get(win)),
            });
            return review ? { delegatedGroup: true } : false;
          }
          const consent = await dialog.showMessageBox(win, {
            type: "question", message: translate("personalInbox.generatedTitle"),
            detail: [translate("personalInbox.reviewedTerms"), ...(groupDelegation ? [translate("native.twin.groupDelegationTerms")] : []), p.name, p.model, p.destination,
              grant.origin, grant.owner, ...kinds.map(kind => translate(kind === "direct" ? "personalInbox.generatedAllDirect" : "personalInbox.generatedAllGroups")), ...chosen.map(r => r.title + " (" + r.id + ")"), ...(grant.dailyLimit !== undefined ? [translate("personalInbox.generatedOngoingTerms", {count: grant.dailyLimit})] : []), new Date(grant.expires).toLocaleString()].join("\n\n"),
            buttons: [translate("native.common.cancel"), translate("personalInbox.generatedOffer"), ...(groupDelegation ? [translate("native.twin.delegateGroupMentions")] : [])], defaultId: 0, cancelId: 0,
          });
          if (groupDelegation && consent.response === 2) {
            const room = chosen[0];
            const delegation = await dialog.showMessageBox(win, {
              type: "question", message: translate("native.twin.delegateGroupMentions"),
              detail: [translate("native.twin.groupDelegationTerms"), translate("personalInbox.generatedTerms"),
                grant.origin, grant.owner, room.title + " (" + room.id + ")", p.name, p.model, p.destination,
                new Date(grant.expires).toLocaleString()].join("\n\n"),
              buttons: [translate("native.common.cancel"), translate("personalInbox.generatedOffer")], defaultId: 0, cancelId: 0,
            });
            return delegation.response === 1 && current() ? { delegatedGroup: true } : false;
          }
          if (consent.response !== 1) return false;
          if (grant.dailyLimit !== undefined || kinds.length || chosen.length !== 1 || chosen[0].kind !== "direct" || !chosen[0].recipient) return true;
          const view = await localView("/api/ai-twin/inbox-generated?release=choices");
          for (const lesson of view.choices ?? []) {
            const review = await dialog.showMessageBox(win, {
              type: "question", message: translate("personalInbox.personalizedScope"),
              detail: [translate("personalInbox.temporaryLesson"), chosen[0].title, p.name, p.model, p.destination, lesson.question, lesson.answer,
                translate("personalInbox.format" + lesson.format)].join("\n\n"),
              buttons: [translate("native.common.cancel"), translate("personalInbox.currentOnly"), translate("personalInbox.shareLesson"), translate("personalInbox.nextLesson")],
              cancelId: 0, defaultId: 1,
            });
            if (review.response === 0) return false;
            if (review.response === 1) return true;
            if (review.response === 2) {
              const confirmed = await confirmInboxPages({
                purpose: "release", current, translate, signal: AbortSignal.timeout(Math.max(1, grant.expires - Date.now())),
                fields: [p.name, p.model, p.destination, chosen[0].title, chosen[0].id, chosen[0].recipient,
                  lesson.question, lesson.answer, translate("personalInbox.format" + lesson.format)],
                show: options => showInboxReview(win, options, skins.get(win)),
              });
              return confirmed ? { release: lesson.digest, lesson: { question: lesson.question, answer: lesson.answer, format: lesson.format } } : false;
            }
          }
          return true;
        },
        approveExact: async ({ grant, all, chosen }) => {
          const roomNames = all
            ? translate("personalInbox.exactAll")
            : chosen
                .map(
                  (r) =>
                    r.title +
                    " (" +
                    translate(r.kind === "group" ? "personalInbox.group" : "personalInbox.direct") +
                    " · " +
                    r.id +
                    ")",
                )
                .join("\n");
          const result = await dialog.showMessageBox(win, {
            type: "question",
            message: translate("personalInbox.exactConsent"),
            detail: [
              translate("personalInbox.exactRetention"),
              grant.origin,
              grant.owner,
              roomNames,
              grant.question,
              grant.answer,
              new Date(grant.expires).toLocaleString(),
            ].join("\n\n"),
            buttons: [translate("native.common.cancel"), translate("personalInbox.exactOffer")],
            defaultId: 0,
            cancelId: 0,
          });
          return result.response === 1;
        },
        origin: base,
        current,
        profile: () => localView("/api/ai-twin"),
        exactProfile: () => localView("/api/ai-twin/inbox-exact-lessons"),
        inbox: accountRequest(base, current),
      });
      pairing = instance;
      const contents = win.webContents;
      const dispose = () => {
        instance.reset();
        void instance.exact.recover().catch(() => {});
        if (generatedJournal.hasPending()) void instance.generated.recover().catch(() => {});
        clearTimeout(timer);
        clearInterval(poll);
        win.removeListener("closed", dispose);
        win.removeListener("close", closeOnline);
        if (!contents.isDestroyed()) {
          contents.removeListener("did-start-navigation", leaving);
          contents.removeListener("render-process-gone", dispose);
        }
        if (pairing === instance) {
          pairing = undefined;
          disposePairing = undefined;
        }
      };
      const closeOnline = () => {
        if (instance.generated.whileOpen()) dispose();
      };
      const leaving = (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) dispose();
      };
      let bootstrapExpired = false;
      const poll = setInterval(() => {
        if (bootstrapExpired && !instance.generated.whileOpen()) return dispose();
        void instance.exact.tick();
        void instance.generated.tick();
      }, 1500);
      poll.unref();
      const timer = setTimeout(() => {
        bootstrapExpired = true;
        if (!instance.generated.whileOpen()) dispose();
        else instance.exact.reset();
      }, 600_000);
      timer.unref();
      disposePairing = dispose;
      contents.on("did-start-navigation", leaving);
      contents.once("render-process-gone", dispose);
      win.on("close", closeOnline);
      win.once("closed", dispose);
      try {
        return await instance.start();
      } catch (error) {
        dispose();
        throw error;
      }
    });
    async function readGeneratedStatus() {
      if (pairing) return pairing.generated.status();
      const ctx = standalone(generatedJournal);
      return generatedStatus(ctx.inbox, await recoverGenerated(ctx));
    }
    handle("personal-inbox:twin-generated-status", async () => {
      try { return await readGeneratedStatus(); }
      catch (error) { if (generatedJournal.hasPending()) return { available: false, pendingRecovery: true }; throw error; }
    });
    handle("personal-inbox:twin-generated-choices", () => pairing?.generated.choices() ?? Promise.reject(Error("generated_reply_unavailable")));
    handle("personal-inbox:twin-generated-offer", (_e, provider, rooms, dailyLimit, mandate) => pairing?.generated.offer(provider, rooms, dailyLimit, mandate) ?? false);
    handle("personal-inbox:twin-generated-stop", async (_e, target) => {
      pairing?.generated.reset();
      let revoked = false;
      const ctx = standalone(generatedJournal);
      const me = await recoverGenerated({...ctx, onRevoked: () => { revoked = true; }});
      if (!target && !revoked) {
        const status = await generatedStatus(ctx.inbox, me);
        if (status.remote) target = {owner:me.id, id:status.remote.id};
      }
      if (target) {
        if (target.owner !== me.id || typeof target.id !== "string") throw Error("generated_reply_unavailable");
        const receipt = await ctx.inbox("twin-generated", { action: "revoke", owner: me.id, id: target.id });
        if (receipt.id !== target.id || receipt.revoked !== true) throw Error("generated_reply_unavailable");
        revoked = true;
      }
      if (revoked) {
        const refreshed = await ctx.inbox("me");
        if (refreshed.id !== me.id) throw Error("generated_reply_unavailable");
        if (!refreshed.generatedAnswer && !refreshed.generatedManageOnly) return {available:false};
      }
      return readGeneratedStatus();
    });
    handle(
      "personal-inbox:twin-exact-choices",
      () => pairing?.exact.choices() ?? Promise.reject(Error("exact_reply_unavailable")),
    );
    handle("personal-inbox:twin-exact-offer", (_e, lesson, rooms) => pairing?.exact.offer(lesson, rooms) ?? false);
    handle("personal-inbox:twin-exact-stop", async (_event, target) => {
      pairing?.exact.reset();
      const context = standalone();
      const me = await recoverExact(context);
      if (target) {
        if (target.owner !== me.id || typeof target.id !== "string") throw Error("exact_reply_unavailable");
        const receipt = await context.inbox("twin-exact", { action: "revoke", owner: target.owner, id: target.id });
        if (receipt.id !== target.id || !receipt.revoked) throw Error("exact_reply_unavailable");
      }
      return exactStatus();
    });
    handle("personal-inbox:twin-exact-status", async () => {
      try {
        return await exactStatus();
      } catch (error) {
        if (exactJournal.hasPending()) return { available: false, pendingRecovery: true };
        throw error;
      }
    });
    handle("personal-inbox:twin-pair-confirm", (_event, id, fingerprint) => pairing?.confirm(id, fingerprint) ?? false);
    handle("personal-inbox:personal-skills", async event => {
      const win = window(), base = origin();
      const current = () => win && !win.isDestroyed() && win.webContents === event.sender &&
        window() === win && isLocal(win) && origin() === base;
      if (!base || !current()) throw Error("unavailable");
      const inbox = accountRequest(base, current);
      const { id } = await inbox("me");
      if (!id) throw Error("unavailable");
      const { saved, owner } = await inbox("saved?kind=skill");
      if (!current() || owner !== id || !Array.isArray(saved)) throw Error("unavailable");
      return saved.filter(item => item.kind === "skill" && Number.isSafeInteger(item.seq) && typeof item.body === "string")
        .map(({ seq, body }) => ({ seq, body }));
    });
    handle("personal-inbox:share-skill", (_event, seq) => {
      if (!Number.isSafeInteger(seq) || seq <= 0) throw Error("unavailable");
      return open(false, undefined, seq);
    });
    handle("personal-inbox:open", () => open());
    handle("personal-inbox:close", () => panels.get(window())?.close());
    handle("personal-inbox:bounds", (event, bounds) => {
      const win = window();
      const view = panels.get(win)?.view;
      if (!view) return;
      if (bounds === null) { view.setVisible(false); return; }
      if (!bounds || !["x", "y", "width", "height"].every(key => Number.isFinite(bounds[key]))) return;
      const zoom = event.sender.getZoomFactor();
      if (!view.webContents.isDestroyed()) {
        syncReading(view.webContents, bounds);
        if (view.webContents.getZoomFactor() !== zoom) view.webContents.setZoomFactor(zoom);
      }
      const [width, height] = win.getContentSize();
      const x = Math.max(0, Math.min(width, Math.round(bounds.x * zoom)));
      const y = Math.max(0, Math.min(height, Math.round(bounds.y * zoom)));
      const w = Math.max(0, Math.min(width - x, Math.floor(bounds.width * zoom)));
      const h = Math.max(0, Math.min(height - y, Math.floor(bounds.height * zoom)));
      if (w && h) view.setBounds({ x, y, width: w, height: h });
      view.setVisible(!!(w && h));
    });
    handle("personal-inbox:create", async (_event, draft) => {
      const base = origin();
      if (!base) return "unavailable";
      if (!draft || !/^[a-f0-9-]{36}$/.test(draft.id) || typeof draft.title !== "string" || draft.title.length > 80
        || !Array.isArray(draft.emails) || draft.emails.length < 1 || draft.emails.length > 8) return "invalid_request";
      const handle = !draft.title && draft.emails.length === 1 && typeof draft.emails[0] === "string" &&
        /^@[a-z][a-z0-9_-]{2,29}$/i.test(draft.emails[0]);
      const emails = handle ? [draft.emails[0].toLowerCase()] : [...new Set(draft.emails.map(cleanEmail))];
      if (emails.some(email => !email) || (!draft.title && emails.length !== 1)) return "invalid_request";
      const guest = draft.mail === true && !handle ? { locale: draft.recipientLanguage ?? "en" } : undefined;
      const input = draft.title
        ? { kind: "group", id: draft.id, title: draft.title, invitees: emails, guest, accountsOnly: !guest }
        : guest ? { kind: "direct", id: draft.id, email: emails[0], guest }
        : { kind: "contact", id: draft.id, target: emails[0], ...(handle && draft.mail === true && { invite: true }) };
      const response = await session.fromPartition(partition).fetch(base + "/api/rooms", {
        method: "POST", credentials: "include", redirect: "error", signal: AbortSignal.timeout(20000),
        headers: { Origin: base, "Content-Type": "application/json", "x-inbox-language": locale(), "x-inbox-language-source": "app" },
        body: JSON.stringify({...input,encrypted:true}),
      });
      if (response.status === 401) return "unauthorized";
      if (response.status === 429) return "rate_limited";
      if (response.status === 404) return "contact_unavailable";
      if (response.status === 409) return "room_limit_or_conflict";
      if (!response.ok) return response.status === 400 ? "invalid_request" : "unavailable";
      const { id } = await response.json();
      if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) return "unavailable";
      await open(false, id);
      return "ok";
    });
    const updates = personalAccountUpdates({ account: () => session.fromPartition(partition), origin, previousChoice,
      deviceChoice: () => jsonFile(path.join(app.getPath("userData"), "personal-email-updates.json")) });
    handle("personal-account:updates", () => updates());
    handle("personal-account:set-updates", (_event, enabled) => {
      if (typeof enabled !== "boolean") throw Error("Invalid email preference");
      return updates(enabled);
    });
    handle("personal-account:open", () => open(true));
    handle("personal-account:local-owner", async () => {
      if (shared) return shared.localOwner();
      const base = origin();
      const email = await personalAccountEmail(base);
      return email ? createHash("sha256").update(JSON.stringify([base,email])).digest("hex") : "device";
    });
    handle("personal-account:state", async () => shared ? (await shared.profile())?.email ?? null : personalAccountEmail(origin()));
    handle("personal-account:friend-code", (_event, sender, locale) => shared ? shared.friendCode(sender, locale) : null);
    handle("personal-account:invite-friend", (_event, sender, email, lang) => shared ? shared.inviteFriend(sender, email, lang, locale()) : 401);
    const counter=shared && businessCounter({api:shared.business,dialog,BrowserWindow,
      memory:stationMemory(jsonFile(path.join(app.getPath("userData"),"receipt-stations.json")),safeStorage)});
    if(counter)void app.whenReady().then(()=>counter.resume());
    if(counter)handle("business:request", (event, body)=>counter.request(event.sender,body));
    if (shared) handle("personal-account:zalo-shop", (_event, body) => shared.zaloShop(body));
    handle("personal-account:discovery", (_event, body) => shared ? shared.discovery(body) : null);
    handle("personal-account:profile", () => shared ? shared.profile() : personalAccountProfile(origin()));
    async function auth(email, otp) {
      if (shared) return shared.auth(email, otp);
      const address = cleanEmail(email);
      if (!address || (otp !== undefined && (typeof otp !== "string" || !/^\d{8}$/.test(otp)))) return "invalid";
      const base = origin();
      if (!base) return "unavailable";
      const verify = otp !== undefined;
      const response = await session.fromPartition(partition).fetch(base + (verify
        ? "/api/auth/sign-in/email-otp" : "/api/auth/email-otp/send-verification-otp"), {
        method: "POST", credentials: "include", redirect: "error", signal: AbortSignal.timeout(20000),
        headers: { Origin: base, "Content-Type": "application/json", "x-inbox-language": locale(), "x-inbox-language-source": "app" },
        body: JSON.stringify(verify ? { email: address, otp } : { email: address, type: "sign-in" }),
      });
      if (response.status === 429) return "limited";
      if (!response.ok) return response.status >= 500 ? "unavailable" : "invalid";
      return "ok";
    }
    if (shared) {
      if (shared.direct) handle("personal-account:direct", async (event, input) => {
        const win = window();
        const result = await shared.direct(input, {
          language: locale(),
          check: signal => humanCheck(win, signal, translate("native.accountChat.sign")),
        });
        if (result === "ok" && !event.sender.isDestroyed()) event.sender.send("personal-account:changed");
        return result;
      });
      handle("personal-account:browser", (_event, code) => shell.openExternal(shared.browserURL(code)));
      handle("personal-account:device", async (event, email, code) => {
        const result = await shared.device(email, code);
        if (result === "ok" && !event.sender.isDestroyed()) event.sender.send("personal-account:changed");
        return result;
      });
    }
    handle("personal-account:send-code", (_event, email) => auth(email));
    handle("personal-account:verify", async (event, email, code) => {
      if (typeof code !== "string") return "invalid";
      const result = await auth(email, code);
      if (result === "ok" && !event.sender.isDestroyed()) event.sender.send("personal-account:changed");
      return result;
    });
    handle("personal-account:sign-out", async event => {
      await counter?.close();
      if (shared) await shared.signOut();
      else await signOutPersonalAccount(origin());
      panels.get(window())?.close();
      if (!event.sender.isDestroyed()) event.sender.send("personal-account:changed");
    });
  }
  function applySkin(win, skin) {
    skins.set(win, skin);
    const page = panels.get(win)?.view.webContents;
    if (page && !page.isDestroyed()) {
      void page.executeJavaScript("document.documentElement.dataset.skin = " + JSON.stringify(skin)).catch(() => {});
    }
  }
  function applyLanguage(win) {
    const page = panels.get(win)?.view.webContents;
    if (page && !page.isDestroyed()) {
      const tag = JSON.stringify(locale());
      void page.executeJavaScript('window.dispatchEvent(new CustomEvent("inbox-language", { detail: ' + tag + ' }))').catch(() => {});
    }
  }
  return { directAccountEnabled: !!shared?.direct, sharedAccountEnabled: !!shared, skin: win => skins.get(win), open, origin, install, installPlanChat, applySkin, applyLanguage, watchIdentities };
}
