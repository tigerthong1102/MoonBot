import { compactAction } from "./commercial/compact-action.js";
import {shopText as tr} from "./zalo-language.js";
import { installZaloShop } from "./zalo-shop-ui.js";
import { showAccountUsage } from "./usage-view.js";
import { commercialUsage, showConfirmedResults } from "./mobile-commercial-ui.js";
import { personalPicker } from "./mobile-model-picker.js";
import { installCompany } from "./opc-ui.js";
import { installDeletion } from "./mobile-account-deletion-ui.js";
import { installAiRoutines } from "./mobile-ai-routine-ui.js";
import { localizeCodeField } from "./catalog-i18n.js";
import { installInboxSelects } from "./inbox-select.js";
import { installReminders } from "./mobile-reminder-ui.js";
import { copyText } from "./clipboard-write.js";
import { agentBatchCommand, agentBatchKey } from "./mobile-agent-batch.js";

let callback = location.pathname === "/mobile/callback" ? new URLSearchParams(location.search) : null;
if (callback) history.replaceState(null, "", "/mobile");
const el = id => document.getElementById(id);
const locale = document.documentElement.lang;
function readCatalog() {
  let data;
  try { data = JSON.parse(el("mobileCatalog").textContent); } catch { return null; }
  const keys = [...document.querySelectorAll("[data-t], [data-t-label]")].map(node => node.dataset.t || node.dataset.tLabel);
  return data?.locale === locale && keys.every(key => typeof data.messages?.[key] === "string" && data.messages[key]) ? data : null;
}
const catalog = readCatalog();
const t = key => catalog && Object.hasOwn(catalog.messages, key) ? catalog.messages[key] : undefined;
if (catalog) {
  localizeCodeField(el("otp"));
  localizeCodeField(el("deletionOtp"));
  installInboxSelects(document.querySelectorAll("inbox-select, select"));
  for (const node of document.querySelectorAll("[data-t]")) node.textContent = t(node.dataset.t);
  for (const node of document.querySelectorAll("[data-t-label]")) node.setAttribute("aria-label", t(node.dataset.tLabel));
}
let zaloOnly=false, transferFromHistory = false, device, trialAvailable = false, shopThreads=[];
let historyGeneration, account, thread, busy = false, active, pending, connection;
let agentBatch;
let conversations = [], before, newThread, syncRevision, syncTimer, syncing = false, viewVersion = 0, explicitNew = false;
let usageVersion = 0;
let paidDraft = {};
const drafts = new Map();
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("startupbot-account") : null;
channel?.addEventListener("message", () => location.reload());
window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });
let pageClosed = false;
let sessionRequests = new AbortController();
window.addEventListener("pagehide", () => {
  pageClosed = true;
  sessionRequests.abort();
  shop.available(false);
  viewVersion++;
  clearTimeout(syncTimer);
  active?.abort();
  company();
  status();
  el("chat").hidden = true;
  el("transcript").replaceChildren();
}, { once: true });
function status(message = "", announcement = message) {
  el("status").textContent = message;
  const live = el("announcement");
  if (live.textContent !== announcement) live.textContent = announcement;
}
const shop=installZaloShop({el,api,owner:()=>account});
const picker = personalPicker({el,t,api,status});
const clearAiRoutines=installAiRoutines({el,t,api,action,owner:()=>account,locale,status});
const company = installCompany({el,api,owner:()=>account,locale,mobileMessages:catalog?.messages,languageNames:catalog?.languageNames});
const clearReminders = installReminders({el,t,api,action,owner:()=>account,locale,status});
const clearDeletion=installDeletion({el,t,api,action,status,signedOut,channel});
function signedOut() {
  sessionRequests.abort();
  sessionRequests = new AbortController();
  shop.available(false);
  picker.clear();
  clearDeletion();
  el("deletionOwner").textContent="";
  el("deletionPanel").hidden=true;
  company();
  clearReminders();
  clearAiRoutines();
  clearTimeout(syncTimer);
  syncRevision = undefined;
  explicitNew = false;
  viewVersion++;
  el("handoffTargets").hidden = true;
  pending = newThread = undefined;
  drafts.clear();
  active?.abort();
  status();
  historyGeneration = undefined;
  agentBatch = undefined;
  transferFromHistory = false;
  trialAvailable = false;
  el("zaloTrial").hidden = true;
  account = undefined;
  thread = undefined;
  conversations = [];
  connection = undefined;
  el("chat").hidden = el("logout").hidden = true;
  el("login").hidden = false;
  el("codeBox").hidden = el("changeEmail").hidden = true;
  el("otp").required = false;
  el("email").readOnly = false;
  device = undefined;
  el("deviceApproval").hidden = true;
  el("deviceCode").textContent = "";
  el("browserOpen").removeAttribute("href");
  el("legacyCode").hidden = false;
  el("loginButton").textContent = t("deviceLogin");
  el("transcript").replaceChildren();
  usageVersion++;
  paidDraft = {};
  el("usage").open = false;
  el("usageReceipt").textContent = "";
  el("usageText").textContent = "";
  el("usageReview").replaceChildren();
  el("sessions").open = false;
  el("sessionList").replaceChildren();
  el("tools").open = el("skills").open = false;
  el("devices").open = false;
  el("deviceList").replaceChildren();
  el("threads").replaceChildren();
  el("login").reset();
  updateLoginButton();
  el("compose").reset();
}
async function timedJson(path, init) {
  const session = sessionRequests.signal, timeout = new AbortController();
  const signal = AbortSignal.any([session, timeout.signal, ...(init.signal ? [init.signal] : [])]);
  signal.throwIfAborted();
  let response, data;
  const read = async () => {
    response = await fetch("/mobile/" + path, { ...init, signal });
    signal.throwIfAborted();
    if (path === "code" && response.ok) return;
    return response.json();
  };
  const interrupted = new Promise((_, reject) => {
    signal.onabort = () => reject(Error(t("error")));
  });
  const timer = setTimeout(() => timeout.abort(), 30_000);
  try {
    data = await Promise.race([read(), interrupted]);
  } catch (error) {
    if (!response || response.ok || session.aborted || init.signal?.aborted) throw error;
  } finally {
    clearTimeout(timer);
    signal.onabort = null;
  }
  return { ok: response.ok, status: response.status, json: async () => data };
}
async function api(path, body, signal) {
  const init = {
    method: body ? "POST" : "GET", headers: body ? { "content-type":"application/json" } : {},
    body: body ? JSON.stringify({ historyGeneration, ...body, account }) : undefined, signal, redirect:"error", cache:"no-store"
  };
  const response = path === "opc" || path === "code" ? await timedJson(path, init) : await fetch("/mobile/" + path, init);
  if (!response.ok) {
    const code = (await response.json().catch(() => null))?.error?.code;
    if (path === "device/poll" && (response.status === 401 || response.status === 410)) {
      signedOut();
      el("email").value = body.email;
      throw Error(t("deviceExpired"));
    }
    if (response.status === 401 && path === "login" && code === "signed_out" && body?.otp) {
      el("otp").select();
      throw Object.assign(Error(t("invalidLoginCode")), { code });
    }
    if (response.status === 401 && path !== "login" && path !== "code") signedOut();
    if (code === "account_changed" || code === "history_changed") location.reload();
    const message = code === "request_exists" ? t("interrupted") : t(code) || (code === "account_unavailable" ? t("unavailable") : t("error"));
    throw Object.assign(Error(message), { code, status:response.status });
  }
  return response;
}
async function list() {
  return applyList(await (await api("threads")).json());
}
function applyList(data) {
  if (account && account !== data.account) { location.reload(); return; }
  if (historyGeneration !== undefined && historyGeneration !== data.historyGeneration) { location.reload(); return []; }
  historyGeneration = data.historyGeneration;
  agentBatch = data.agentBatch;
  transferFromHistory = data.transferFromHistory === true;
  trialAvailable = data.zaloTrial === true && !data.zaloShop;
  account = data.account;
  zaloOnly=data.zaloOnly===true;
  el("tools").hidden=zaloOnly;
  shopThreads=data.zaloThreads || [];
  shop.available(data.zaloShop===true,true);
  company(data.opc);
  el("deletionOwner").textContent=data.accountDeletionReview===true ? account : "";
  el("deletionPanel").hidden=data.accountDeletionReview!==true;
  conversations = data.threads;
  if (conversations.some(item => item.id === newThread)) newThread = undefined;
  for (const id of drafts.keys()) {
    if (id !== newThread && !conversations.some(item => item.id === id)) drafts.delete(id);
  }
  connection = data.provider;
  for (const option of el("skill").options) option.disabled = data.disabledSkills?.includes(option.value) ?? false;
  if (el("skill").selectedOptions[0]?.disabled) el("skill").value = [...el("skill").options].find(o => !o.disabled)?.value ?? "";
  el("providers").hidden = !connection?.enabled && !connection?.connected;
  el("connectProvider").hidden = !connection?.enabled || connection.connected;
  el("disconnectProvider").hidden = !connection?.connected;
  el("providerKeys").href = connection?.settingsURL || "https://openrouter.ai/keys";
  const options = data.threads.map(item => new Option(item.title, item.id));
  el("threads").replaceChildren(new Option(t("empty"), ""), ...options);
  el("threads").value = options.some(o => o.value === thread) ? thread : "";
  payer();
  return data.threads;
}
function payer(force = false) {
  const shopSelected=shopThreads.includes(thread);
  el("prompt").disabled=shopSelected && !zaloOnly;
  const prompt=el("prompt");
  prompt.placeholder=zaloOnly?tr("Hỏi Ken","Ask Ken"):shopSelected?tr("Mở ＋ Zalo","Open ＋ Zalo"):t("message");
  prompt.setAttribute("aria-label",zaloOnly?tr("Hỏi Ken về đơn hàng hoặc doanh thu","Ask Ken about orders or sales"):shopSelected?
    tr("Mở ＋ Zalo để xử lý đơn","Open ＋ Zalo to manage orders"):t("message"));
  el("send").hidden=shopSelected && !zaloOnly;
  el("remove").hidden=shopSelected;
  const saved = conversations.find(item => item.id === thread);
  el("billing").hidden = !connection?.connected && saved?.provider !== "openrouter" && el("provider").value !== "openrouter";
  if (el("useWallet")) el("useWallet").hidden = saved?.provider !== "openrouter";
  el("provider").disabled = Boolean(saved);
  if (saved) el("provider").value = saved.provider;
  el("provider").options[1].disabled = !connection?.connected;
  el("zaloTrial").hidden = !trialAvailable || el("provider").value !== "managed";
  void picker.show({account,thread,connected:connection?.connected,model:drafts.get(thread)?.model ?? saved?.model},force);
}
el("provider").onchange = () => payer();
el("refreshModels").onclick = () => payer(true);
function bubble(speaker, text, container = el("transcript")) {
  const block = document.createElement("article"), label = document.createElement("small");
  const bubble = document.createElement("div"), paragraph = document.createElement("pre");
  block.className = speaker === t("you") ? "message mine" : "message";
  bubble.className = "bubble";
  label.textContent = speaker;
  paragraph.dir = "auto";
  paragraph.textContent = text;
  bubble.append(paragraph);
  block.append(label, bubble);
  container.append(block);
  return paragraph;
}
function formatAnswer(element, text) {
  const fragment = document.createDocumentFragment();
  for (const [index, part] of text.split(/^```[^\n]*$/gm).entries()) {
    if (index % 2) {
      const code = document.createElement("code"), pre = document.createElement("pre");
      pre.dir = "ltr";
      code.textContent = part.replace(/^\n/, "");
      pre.append(code);
      fragment.append(pre);
    } else {
      for (const line of part.split("\n")) {
        const node = document.createElement(/^#{1,3} /.test(line) ? "strong" : "span");
        node.dir = "auto";
        const content = line.replace(/^#{1,3} /, "").replace(/^[-*] /, "• ");
        for (const [n, word] of content.split("**").entries()) {
          if (n % 2) { const bold = document.createElement("strong"); bold.textContent = word; node.append(bold); }
          else node.append(word);
        }
        fragment.append(node, document.createTextNode("\n"));
      }
    }
  }
  element.replaceChildren(fragment);
  const copy = document.createElement("button");
  copy.className = "ui-button";
  copy.type = "button";
  const copied = compactAction(copy,"copy",t("copy"));
  copy.onclick = async () => {
    const result = await copyText(text);
    if (result === "copied") copied?.();
    if (result === "failed") status(t("error"));
  };
  element.parentElement.append(copy);
}
async function show(id) {
  syncRevision = undefined;
  viewVersion++;
  el("handoffTargets").hidden = true;
  if (thread) {
    const prompt = el("prompt").value;
    if (prompt || pending) drafts.set(thread, { prompt, skill:el("skill").value, provider:el("provider").value, model:picker.selected(), pending });
    else drafts.delete(thread);
  }
  if (!id && !newThread) newThread = crypto.randomUUID();
  thread = id || newThread;
  const draft = drafts.get(thread);
  pending = draft?.pending;
  el("transcript").replaceChildren();
  el("compose").reset();
  el("threads").value = id || "";
  if (draft) {
    el("prompt").value = draft.prompt;
    const option = [...el("skill").options].find(o => o.value === draft.skill && !o.disabled);
    if (option) el("skill").value = option.value;
    el("provider").value = draft.provider;
  } else {
    const option = [...el("skill").options].find(o => !o.disabled);
    if (option) el("skill").value = option.value;
  }
  payer();
  before = null;
  el("older").hidden = true;
  if (id) { await loadHistory(); el("history").scrollTop = el("history").scrollHeight; }
}
function computerOptions(answer, source) {
  const url = "https://startupbot.ai/en/download/";
  const options = document.createElement("div");
  options.dataset.computerOptions = "";
  const hint = document.createElement("p");
  hint.textContent = t("computerOptions");
  const controls = document.createElement("div");
  controls.className = "controls";
  const link = document.createElement("a");
  link.className = "ui-button";
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.dir = "ltr";
  link.textContent = url.slice("https://".length);
  const copy = document.createElement("button");
  copy.className = "ui-button";
  copy.type = "button";
  const copied = compactAction(copy,"link",t("copyLink"));
  copy.onclick = async () => {
    const result = await copyText(url);
    if (result === "copied") copied?.();
    if (copy.isConnected && result === "failed") status(t("error"));
  };
  controls.append(link,copy);
  options.append(hint,controls);
  answer.parentElement.append(options);
  addTransferButton(answer,source);
}
function addTransferButton(answer,source) {
  if (!transferFromHistory) return;
  const conversation = thread, originOwner = account;
  const controls = document.createElement("div");
  controls.dataset.transfer = source;
  function button(label,work) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "ui-button";
    node.textContent = label;
    node.onclick = () => action(work);
    return node;
  }
  const current = () => controls.isConnected && conversation === thread && originOwner === account;
  async function offer(selection) {
    if (!current()) return;
    const request = {thread:conversation,source,selection,language:locale};
    const send = async () => (await (await api("desktop-draft",request)).json()).desktop;
    let result = await send();
    if (!current()) return;
    if (result.state === "choose") {
      const label = document.createElement("p");
      label.textContent = t("transferTarget");
      controls.replaceChildren(label,...result.devices.map(device=>button(device.label,()=>offer(device.selection))),
        button(t("cancel"),async () => reset()));
      return;
    }
    for (let i=0; result.state === "waiting" && i<8 && current(); i++) {
      status(t("desktopWaiting"));
      await new Promise(resolve=>setTimeout(resolve,1000));
      if (!current()) return;
      result = await send();
    }
    if (!current()) return;
    if (result.state === "received") {
      status(t("desktopReceived"));
      await loadHistory(true);
    } else {
      reset();
      status(t(["expired","waiting"].includes(result.state) ? "desktopUnconfirmed" : "desktop_unavailable"));
    }
  }
  function reset() { controls.replaceChildren(button(t("transferDraft"),()=>offer())); }
  reset();
  answer.parentElement.append(controls);
}
const displayedReplies = new WeakSet();
let readFrame;
function scheduleRead() {
  const chat = el("chat");
  if (readFrame || pageClosed || document.hidden || !account || !thread || !chat || chat.hidden) return;
  readFrame = requestAnimationFrame(() => {
    readFrame = undefined;
    if (pageClosed || document.hidden || !account || !thread || !Number.isSafeInteger(historyGeneration) ||
        chat !== el("chat") || chat.hidden || document.querySelector("dialog[open]")) return;
    const bounds = el("history").getBoundingClientRect();
    const top = Math.max(0,bounds.top), bottom = Math.min(window.innerHeight,bounds.bottom);
    const answers = el("transcript").querySelectorAll("[data-through-id]");
    for (let i = answers.length - 1; i >= 0; i--) {
      const answer = answers[i], rect = answer.getBoundingClientRect();
      if (rect.height <= 0 || rect.bottom <= top || rect.bottom > bottom) continue;
      if (displayedReplies.has(answer)) continue;
      displayedReplies.add(answer);
      api("read",{thread,throughId:answer.dataset.throughId}).catch(() => displayedReplies.delete(answer));
    }
  });
}
function trackReply(answer,id,state,hasText) {
  if (!hasText || !["complete","limited","computer_needed"].includes(state)) {
    delete answer.dataset.throughId;
    return;
  }
  answer.dataset.throughId = id+"-answer";
  scheduleRead();
}
el("history").addEventListener("scroll", scheduleRead, {passive:true});
document.addEventListener("close", scheduleRead, true);
window.addEventListener("scroll", scheduleRead, {passive:true});
window.addEventListener("resize", scheduleRead);
function renderAnswer(answer, turn) {
  answer.parentElement.querySelector("[data-transfer]")?.remove();
  answer.parentElement.querySelector("[data-computer-options]")?.remove();
  answer.parentElement.querySelector("button")?.remove();
  answer.replaceChildren();
  if (turn.state === "computer_needed") answer.textContent = turn.answer;
  else if (turn.answer) formatAnswer(answer, turn.answer);
  if (t(turn.state)) answer.append(document.createTextNode(t(turn.state)));
  answer.dataset.state = turn.state;
  answer.dataset.draftReceived = String(Boolean(turn.draftReceived));
  if (turn.state === "computer_needed" && !turn.draftReceived) computerOptions(answer,turn.id);
  trackReply(answer,turn.id,turn.state,Boolean(turn.answer));
}
function appendTurns(turns, container) {
  for (const turn of turns) {
    const user = bubble(t("you"), turn.prompt, container), answer = bubble(t("bot"), "", container);
    user.closest("article").dataset.turn = answer.closest("article").dataset.turn = turn.id;
    answer.dataset.answer = turn.id;
    renderAnswer(answer, turn);
  }
}
async function loadHistory(replace = false) {
  const version = viewVersion, owner = account;
  const { turns, next } = await (await api("history", { thread, before:replace ? null : before })).json();
  if (version !== viewVersion || owner !== account) return;
  const fragment = document.createDocumentFragment();
  appendTurns(turns, fragment);
  if (replace) el("transcript").replaceChildren(fragment);
  else el("transcript").prepend(fragment);
  before = next;
  el("older").hidden = !before;
}
function updateLoginButton() {
  const otp = el("otp");
  el("loginButton").disabled = busy || (otp.required && !otp.validity.valid);
}
el("otp").addEventListener("input", updateLoginButton);
el("otp").addEventListener("compositionend", updateLoginButton);
function lock(value) {
  busy = value;
  for (const id of ["threads","new","older","rename","remove","send","zaloTrial","logout","logoutAll","legacyCode","changeEmail","connectProvider","disconnectProvider"]) el(id).disabled = value;
  updateLoginButton();
}
async function action(work) {
  if (busy) return;
  viewVersion++;
  lock(true);
  status();
  try { await work(); } catch (error) { status(error.name === "AbortError" ? t("interrupted") : ["TypeError", "SyntaxError"].includes(error.name) ? t("error") : error.message); }
  finally { lock(false); }
}
function scheduleSync(delay = 4000) {
  clearTimeout(syncTimer);
  if (!pageClosed && account && !document.hidden) syncTimer = setTimeout(refreshAccountChat, delay);
}
async function refreshAccountChat() {
  if (pageClosed || !account || document.hidden) return;
  if (busy || syncing) return scheduleSync();
  const version = viewVersion, owner = account;
  syncing = true;
  let delay = 4000;
  try {
    const data = await (await api("sync", { thread, revision:syncRevision })).json();
    if (owner !== account || busy || version !== viewVersion || data.unchanged) return;
    const selected = conversations.some(item => item.id === thread);
    applyList(data);
    const known = conversations.some(item => item.id === thread);
    if (selected && !known && (pending || el("prompt").value)) {
      const prompt = el("prompt").value, provider = el("provider").value, skill = el("skill").value, removed = thread;
      newThread = undefined;
      await show("");
      drafts.delete(removed);
      explicitNew = true;
      el("prompt").value = prompt;
      el("provider").value = provider;
      payer();
      el("skill").value = skill;
    } else if (!known && !pending && !el("prompt").value && !explicitNew && (selected || conversations.length)) {
      // A read-only shop feed must never take over an ordinary composer.
      const nextChat=zaloOnly ? conversations.find(item=>shopThreads.includes(item.id)) : conversations.find(item=>!shopThreads.includes(item.id));
      if(selected || nextChat)await show(nextChat?.id || "");
    } else if (known && data.turns) {
      const history = el("history"), following = history.scrollHeight - history.clientHeight - history.scrollTop < 64;
      const transcript = el("transcript");
      const existing = new Set([...transcript.querySelectorAll("[data-turn]")].map(node => node.dataset.turn));
      const incoming = new Set(data.turns.map(turn => turn.id));
      const overlap = data.turns.some(turn => existing.has(turn.id));
      if (!overlap) {
        transcript.replaceChildren();
        appendTurns(data.turns,transcript);
        before = data.next;
        el("older").hidden = !before;
      } else if (data.turns.some(turn => !existing.has(turn.id)) || transcript.querySelector("article:not([data-turn])")) {
        for (const node of transcript.querySelectorAll(":scope > article")) {
          if (!node.dataset.turn || incoming.has(node.dataset.turn)) node.remove();
        }
        appendTurns(data.turns,transcript);
      } else {
        for (const turn of data.turns) {
          const answer = transcript.querySelector('[data-answer="' + turn.id + '"]');
          if (answer && (answer.dataset.state !== turn.state || answer.dataset.draftReceived !== String(Boolean(turn.draftReceived)))) renderAnswer(answer,turn);
        }
      }
      if (following) history.scrollTop = history.scrollHeight;
    }
    if (version === viewVersion) syncRevision = data.revision;
  } catch { delay = 12000; }
  finally { syncing = false; scheduleRead(); scheduleSync(delay); }
}
document.addEventListener("visibilitychange", () => { scheduleRead(); scheduleSync(0); });
window.addEventListener("focus", () => { scheduleRead(); scheduleSync(0); });
async function openChat() {
  el("retry").hidden = true;
  let threads;
  try { threads = await list(); } catch (error) { el("retry").hidden = !el("login").hidden; throw error; }
  el("chat").hidden = el("logout").hidden = false;
  el("login").hidden = true;
  if (callback) {
    const authorization = callback;
    callback = null;
    try {
      await api("provider/complete", { code:authorization.get("code"), state:authorization.get("state") });
      el("tools").open = el("providers").open = true;
      threads = await list();
    } catch (error) {
      if (!account) throw error;
      el("retry").hidden = false;
      status(error.message);
    }
  }
  const existing = threads.some(item => item.id === thread) ? thread : (zaloOnly ? shopThreads[0] : threads.find(item=>!shopThreads.includes(item.id))?.id);
  try { await show(thread && newThread === thread ? "" : existing || ""); scheduleSync(); }
  catch (error) { el("retry").hidden = !account; throw error; }
}
function showChallenge(email,legacy) {
  el("email").value = email;
  el("legacyCode").hidden = el("email").readOnly = true;
  el("changeEmail").hidden = false;
  el("codeBox").hidden = !legacy;
  el("deviceApproval").hidden = el("otp").required = legacy;
  el("loginButton").textContent = t("login");
  el(legacy ? "otp" : "browserOpen").focus();
}
el("login").onsubmit = event => {
  event.preventDefault();
  action(async () => {
    const email = el("email").value;
    if (el("codeBox").hidden && !device) {
      const legacy = event.submitter === el("legacyCode");
      if (legacy) {
        const delivery = sessionRequests.signal;
        showChallenge(email,true);
        el("changeEmail").disabled = false;
        status(t("sendingCode"));
        try {
          await api("code", { email });
          if (!delivery.aborted) status(t("delivered"));
        } catch (error) {
          if (delivery.aborted) return;
          if (!error.status || error.status === 408 || error.status >= 500) {
            status(t("aiState_unconfirmed") + " · " + t("delivered"));
            return;
          }
          signedOut();
          el("email").value = email;
          el("email").focus();
          throw error;
        }
      } else {
        const { issuer, code, secret } = await (await api("device/start", { email })).json();
        if (new URL(issuer).origin !== issuer || !issuer.startsWith("https://") ||
            !/^[A-F0-9]{10}$/.test(code) || !/^[a-f0-9]{64}$/.test(secret)) throw Error(t("error"));
        device = { code, secret };
        el("deviceCode").textContent = code;
        el("browserOpen").href = issuer + "/account#code=" + code;
        showChallenge(email,false);
      }
    } else {
      if (device) {
        const response = await api("device/poll", { email, ...device });
        if (response.status === 202) return status(t("devicePending"));
        device = undefined;
      } else await api("login", { email, otp:el("otp").value });
      el("otp").value = "";
      el("login").hidden = true;
      channel?.postMessage("changed");
      await openChat();
    }
  });
};
el("retry").onclick = () => action(async () => {
  if (!account || !thread || el("chat").hidden) return openChat();
  el("retry").hidden = true;
  try {
    const saved = await list();
    if (saved?.some(item => item.id === thread)) await loadHistory(true);
  } catch (error) {
    el("retry").hidden = !account;
    throw error;
  }
});
async function showUsage() {
  const version = ++usageVersion;
  el("usageText").textContent = "";
  el("usageReview").replaceChildren();
  if (!el("usage").open) return;
  const initiatingAccount = account;
  const session = paidDraft;
  const current = () => session === paidDraft && version === usageVersion &&
    account === initiatingAccount && el("usage").open;
  showConfirmedResults(el("usageReview"), session, current, t);
  session.refresh = () => {
    if (session === paidDraft && account === initiatingAccount && el("usage").open) void showUsage();
  };
  const completed = session.completed;
  const review = session.uncertain;
  try {
    const usage = await (await api("account-usage", {details:"models-v1"})).json();
    if (version !== usageVersion || !account || account !== initiatingAccount || !el("usage").open) return;
    const usd = micros => (micros/1000000).toLocaleString(locale, { style:"currency", currency:"USD", maximumFractionDigits:6 });
    showAccountUsage(el("usageText"),usage,t,locale,usd);
    if (review && !session.pending) session.uncertain = false;
    if (completed !== session.completed) return session.refresh();
    el("usageReview").replaceChildren();
    commercialUsage(el("usageReview"),usage.commercial,{t,usd,locale,api,session,current,
      authorized:()=>session===paidDraft && account===initiatingAccount});
    for (const item of usage.byokReview ?? []) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ui-button";
      button.textContent = [t("byokCheck"),item.model,new Date(item.created).toLocaleString(locale),usd(item.reserved)].join(" · ");
      button.onclick = async () => {
        if (version !== usageVersion || account !== initiatingAccount || button.disabled) return;
        el("usageReceipt").textContent = "";
        const buttons = el("usageReview").querySelectorAll("button");
        for (const item of buttons) item.disabled = true;
        try {
          const receipt = await (await api("provider/reconcile",{id:item.id})).json();
          if (version === usageVersion && account === initiatingAccount) {
            el("usageReceipt").textContent = t("byokChecked") + " " + usd(receipt.costMicros);
            await showUsage();
          }
        } catch (error) {
          if (version === usageVersion && account === initiatingAccount) {
            status(error.message);
            await showUsage();
          }
        } finally { for (const item of buttons) item.disabled = false; }
      };
      el("usageReview").append(button);
    }
  } catch (error) { if (version === usageVersion && account === initiatingAccount) status(error.message); }
}
el("usage").ontoggle = showUsage;
async function showSessions() {
  const initiatingAccount = account;
  const { sessions } = await (await api("sessions", {})).json();
  if (!account || account !== initiatingAccount || !el("sessions").open) return;
  const items = sessions.map(session => {
    const item = document.createElement("li"), button = document.createElement("button");
    if (session.current) item.append(t("currentSession") + " · ");
    item.append(new Date(session.createdAt).toLocaleString(locale) + " · " + t("expires") + " " + new Date(session.expiresAt).toLocaleString(locale) + " ");
    button.className = "ui-button";
    button.textContent = t("revoke");
    button.onclick = () => action(async () => {
      await api("sessions/revoke", { sessionId:session.id });
      await showSessions();
    });
    item.append(button);
    return item;
  });
  el("sessionList").replaceChildren(...items);
}
el("sessions").ontoggle = () => {
  if (el("sessions").open) showSessions().catch(error => status(error.message));
};
el("logoutAll").onclick = () => action(async () => {
  await api("sessions/logout-all", {});
  signedOut();
  channel?.postMessage("changed");
});
el("devices").ontoggle = async () => {
  if (!el("devices").open) return;
  const viewer = account;
  try {
    const { devices } = await (await api("devices", {})).json();
    if (!account || viewer !== account) return;
    el("deviceList").replaceChildren(...(devices.length ? devices.map(d => [d.name, d.platform, d.appVersion].filter(Boolean).join(" · ")) : [t("noDevices")])
      .map(text => { const item = document.createElement("li"); item.textContent = text; return item; }));
  } catch (error) { status(error.message); }
};
el("connectProvider").onclick = () => action(async () => {
  const { url } = await (await api("provider/start", {})).json();
  location.assign(url);
});
if (el("useWallet")) el("useWallet").onclick = () => action(async () => {
  await api("provider/use-wallet", {thread});
  await list();
});
el("disconnectProvider").onclick = () => action(async () => { await api("provider/disconnect", {}); await list(); });
el("changeEmail").onclick = () => { signedOut(); el("email").focus(); };
el("logout").onclick = () => action(async () => { await api("logout", {}); signedOut(); channel?.postMessage("changed"); });
el("threads").onchange = () => action(async () => { await show(el("threads").value); el("tools").open = false; });
el("older").onclick = () => action(loadHistory);
el("new").onclick = () => action(async () => { explicitNew = true; await show(""); el("tools").open = false; el("prompt").focus(); });
el("rename").onclick = () => action(async () => {
  if (!el("threads").value) return;
  const title = window.prompt(t("rename"), el("threads").selectedOptions[0].textContent);
  if (title?.trim()) { await api("rename", { thread, title }); await list(); }
});
el("eraseHistory").onclick = () => action(async () => {
  if (!window.confirm(t("eraseHistoryConfirm"))) return;
  await api("history/erase", {confirm:"erase-standalone-history"});
  channel?.postMessage("changed");
  location.reload();
});
el("remove").onclick = () => action(async () => {
  if (el("threads").value && window.confirm(t("confirm"))) {
    await api("delete", { thread });
    drafts.delete(thread);
    thread = pending = undefined;
    await list();
    await show("");
    el("tools").open = false;
  }
});
el("zaloTrial").onclick = () => action(async () => {
  if (!trialAvailable || !thread || !account || el("provider").value !== "managed") return;
  if (!navigator.onLine) { status(t("offline")); return; }
  const owner = account, selected = thread;
  const response = await api("zalo-trial", { thread, id:crypto.randomUUID(), save:true, language:locale });
  await response.text();
  if (owner !== account || selected !== thread || pageClosed) return;
  if (newThread === thread) { newThread = undefined; explicitNew = false; }
  await list();
  if (owner !== account || selected !== thread || pageClosed) return;
  await loadHistory(true);
  el("history").scrollTop = el("history").scrollHeight;
  el("prompt").focus();
});
async function createAgents(command, submitted) {
  if (!command) return status(t("invalid_message"));
  const owner = account, generation = historyGeneration, source = thread, version = viewVersion;
  const current = () => !pageClosed && owner === account && generation === historyGeneration && source === thread && version === viewVersion;
  const unchanged = () => current() && el("prompt").value === submitted;
  const first = source === newThread;
  if (!owner || !source || !Number.isSafeInteger(generation) || !agentBatch || zaloOnly) return status(t("runtime_unavailable"));
  if (shopThreads.includes(source) || (!first && !agentBatch.threads.includes(source))) return status(t("agentAskKen"));
  const {count, mascotBody, appearance} = command;
  const key = await agentBatchKey(owner,generation,command);
  if (!unchanged()) return;
  if (!navigator.locks?.request) return status(t("runtime_unavailable"));
  const summary = t("agentCount").replace("{count}",count.toLocaleString(locale))+" · "+appearance;
  const requestId = await navigator.locks.request(key, () => {
    if (!unchanged()) return;
    const prior = localStorage.getItem(key);
    if (first && !agentBatch.first && !prior) return status(t("agentAskKen"));
    if (!window.confirm(t("agentCreate")+" "+summary+"?") || !unchanged()) return;
    const latest = localStorage.getItem(key);
    if (prior && latest && prior !== latest) return status(t("interrupted"));
    const id = prior || latest || crypto.randomUUID();
    localStorage.setItem(key,id);
    return id;
  });
  if (!requestId || !unchanged()) return;
  status(t("waiting"));
  const result = await (await api("agent-batch",{thread:first ? null : source,count,mascotBody,requestId})).json();
  if (result?.requestId !== requestId || result.createdCount !== count) throw Error(t("interrupted"));
  await navigator.locks.request(key, () => {
    if (localStorage.getItem(key) === requestId) localStorage.removeItem(key);
  });
  if (!current()) return;
  if (unchanged()) {
    el("prompt").value = "";
    pending = undefined;
    drafts.delete(source);
  }
  await list().catch(() => { el("retry").hidden = false; });
  if (!current()) return;
  if (first && !el("prompt").value && agentBatch?.threads.length) await show(agentBatch.threads[0]);
  status(t("agentDone")+" · "+summary);
}
el("stop").onclick = () => active?.abort();
el("compose").onsubmit = event => {
  event.preventDefault();
  if (!navigator.onLine) { status(t("offline")); return; }
  const fromSendButton = document.activeElement === el("send");
  action(async () => {
    const submitted = el("prompt").value;
    const prompt = submitted.trim();
    if (!prompt) return;
    const batch = agentBatchCommand(prompt,catalog.agentAnimals);
    if (batch !== undefined) return createAgents(batch,submitted);
    if (shop.command(prompt)) {
      if(newThread===thread)explicitNew=true;
      el("prompt").value="";
      drafts.delete(thread);
      pending=undefined;
      return;
    }
    if(zaloOnly){ status(tr("Thử “Kết nối Zalo”, “Xem đơn Zalo” hoặc “Doanh thu tháng này”.","Try “Connect Zalo”, “Show Zalo orders” or “Zalo revenue this month”.")); return; }
    const skill = el("skill").value;
    const provider = el("provider").value;
    const choice = provider === "openrouter" && skill !== "desktop" ? picker.choice() : {};
    if (!pending || pending.thread !== thread || pending.prompt !== prompt || pending.skill !== skill ||
        pending.provider !== provider || pending.modelQuote !== choice.modelQuote)
      pending = { thread, prompt, skill, provider, ...choice, id:crypto.randomUUID() };
    const id = pending.id;
    active = new AbortController();
    el("stop").hidden = false;
    if (fromSendButton) el("stop").focus();
    status(t("waiting"));
    let refreshThreads = true;
    try {
      const response = await api("send", { thread, id, prompt, provider, ...choice, language:locale, target:pending.target, runtime:skill === "desktop" ? "desktop" : "text", skill, save:true }, active.signal);
      if (response.headers.get("content-type")?.includes("application/json")) {
        refreshThreads = false;
        el("stop").hidden = true;
        let { desktop } = await response.json();
        const targets = el("handoffTargets");
        targets.hidden = true;
        if (desktop?.state === "choose") {
          targets.replaceChildren();
          for (const device of desktop.devices) {
            const button = document.createElement("button");
            button.className = "ui-button";
            button.type = "button";
            button.textContent = device.name + " · " + device.code;
            button.onclick = () => {
              if (pending?.id !== id || pending.thread !== thread || el("prompt").value !== submitted ||
                  el("skill").value !== skill || el("provider").value !== provider) { targets.hidden = true; return; }
              pending.target = device.id;
              targets.hidden = true;
              el("compose").requestSubmit();
            };
            targets.append(button);
          }
          targets.hidden = false;
          status(t("desktopChoose"));
          return;
        }
        for (let i=0; desktop?.state === "waiting" && i<16; i++) {
          status(t("desktopWaiting"));
          await new Promise(resolve => setTimeout(resolve,1000));
          active.signal.throwIfAborted();
          desktop = await (await api("desktop-status",{id},active.signal)).json();
        }
        if (desktop?.state === "received") {
          status(t("desktopReceived"));
        } else {
          if (desktop?.state === "expired") pending = undefined;

          status(t(desktop?.state === "expired" || desktop?.state === "waiting" ? "desktopUnconfirmed" : "desktop_unavailable"));
        }
        return;
      }
      if (newThread === thread) { newThread = undefined; explicitNew = false; }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      if (el("prompt").value === submitted) el("prompt").value = "";
      const history = el("history");
      const nearBottom = () => history.scrollHeight - history.clientHeight - history.scrollTop < 64;
      const following = nearBottom();
      bubble(t("you"), prompt);
      const answer = bubble(t("bot"), "");
      if (following) history.scrollTop = history.scrollHeight;
      let buffer = "", state, computerNeeded = false;
      while (true) {
        const chunk = await reader.read();
        active.signal.throwIfAborted();
        if (chunk.done) break;
        buffer += chunk.value;
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const frame = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          if (frame.text) {
            const follow = nearBottom();
            answer.append(document.createTextNode(frame.text));
            if (follow) history.scrollTop = history.scrollHeight;
            status();
          }
          if (frame.state) state = frame.state;
          if (frame.computerNeeded === true) computerNeeded = true;
        }
      }
      if (computerNeeded) renderAnswer(answer, { id, answer:answer.textContent, state:"computer_needed" });
      else if (answer.textContent) {
        formatAnswer(answer, answer.textContent);
        trackReply(answer,id,state,true);
      }
      pending = undefined;
      const notice = state === "complete" ? "" : t(state) || t("interrupted");
      const reply = state === "complete" || state === "limited" ? answer.textContent.trim() : "";
      status(notice, [reply, notice].filter(Boolean).join("\n"));
    } catch (error) {
      if (error.code !== "request_exists") throw error;
      if (newThread === thread) { newThread = undefined; explicitNew = false; }
      await loadHistory(true);
      if (el("prompt").value === submitted) el("prompt").value = "";
      pending = undefined;
      status(t("interrupted"));
    } finally {
      if (document.activeElement === el("stop") && !el("chat").hidden) el("prompt").focus();
      el("stop").hidden = true;
      active = undefined;
      if (account && refreshThreads) await list().catch(() => { el("retry").hidden = false; });
    }
  });
};
if (catalog) {
  el("startupRetry").hidden = true;
  action(openChat);
}
