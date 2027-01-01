import { compactAction } from "../../apps/ai-pilot/commercial/compact-action.js";
import { accountSignIn } from "./sign-in.js";
import { showAccountUsage } from "../../apps/ai-pilot/usage-view.js";
import { installAccountTools, threadLabel } from "./tools.js";
const { zaloIcon } = await import(import.meta.url.includes("/app.asar/")
  ? "../../../ui/zalo/zalo-mark.mjs" : "../../shared/zalo-mark.mjs");
let closeTools, tools;
const $ = (id) => document.getElementById(id);
const main = document.querySelector("main");
$("zaloShop").append(zaloIcon(document, 28));
let labels = {},
  view,
  maxMessageBytes,
  timer,
  busy = false,
  pending = false,
  signed = false,
  ended = false;
const t = (key) => Object.hasOwn(labels, key) ? labels[key] : labels.unavailable;
const status = (key) => {
  $("status").textContent = key ? t(key) : "";
};
const drafts = new Map();
const receipts = new Map();
// A view is bound to this session, account, history generation and thread instance.
const permissions = new Map();
const audience = data => {
  const thread = data?.threads.find(row => row.id === data.id);
  return thread && JSON.stringify([thread.model, thread.provider, thread.instance, thread.payer]);
};
let requested;
let sendError, flight, eraseUnconfirmed = false;
let preferencesOpen = false;
let offersBrowser = true, direct;
function expire() {
  if (ended) return;
  ended = true;
  clearTimeout(flight?.timer);
  flight = undefined;
  signed = false;
  view = undefined;
  clearTimeout(timer);
  permissions.clear();
  requested = undefined;
  $("sharePrompt").close();
  drafts.clear();
  receipts.clear();
  closeUsage();
  closeTools?.();
  main.remove();
  $("login").remove();
  $("reportTitle").hidden = $("accountSecurity").hidden = $("logout").hidden = true;
  status("expired");
}
function needsEmailCode() {
  return $("otp").required && !/^[0-9]{8}$/.test($("otp").value.trim());
}

function controls() {
  if (ended) return;
  for (const id of ["loginButton", "legacyCode", "browserOpen", "accountSecurity", "logout", "change", "threads", "refresh", "older", "otp"])
    $(id).disabled = busy;
  $("refreshReport").disabled = $("reportTitle").disabled = busy || !signed;
  $("email").readOnly = busy || !$("verify").hidden;
  $("loginButton").hidden = !offersBrowser && $("verify").hidden;
  $("loginButton").disabled = busy || needsEmailCode();
  if (!signed) direct?.controls(busy);
  $("toolsTitle").disabled = $("create").disabled = busy || !view;
  const active = view?.threads.find(row => row.id === view.id);
  $("zaloShop").hidden = !view?.zaloShop || Boolean(flight);
  $("zaloShop").disabled = busy;
  const shopThread = view?.zaloThreads?.includes(view.id)===true;
  $("stopTurn").hidden = flight ? !flight.turnId : !active?.busy || !active.turnId;
  $("stopTurn").disabled = flight ? flight.stopping : busy;
  $("allowAndSend").disabled = busy || active?.busy === true || !view || view.phoneOnly;
  $("send").disabled = busy || shopThread || active?.busy === true || !view || view.phoneOnly || !$("prompt").value.trim() || (!direct && !$("consent").checked);
  $("prompt").disabled = !view || view.phoneOnly || shopThread;
  $("consent").disabled = !view || view.phoneOnly;
  $("preferences").disabled = !view || view.phoneOnly;
  $("sharing").hidden = !view || view.phoneOnly || !preferencesOpen;
  if (direct) $("saving").hidden = $("sharing").hidden;
  $("preferences").setAttribute("aria-expanded", String(!$("sharing").hidden));
}
function queue() {
  if (!signed || ended) return;
  pending = true;
  if (busy || document.hidden || $("tools").open) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (pending && !busy && !document.hidden && !$("tools").open) run(() => read(view?.id), true);
  }, 250);
}
async function run(work, silent = false) {
  if (busy || ended) return;
  busy = true;
  controls();
  if (!silent) status("loading");
  try {
    await work();
  } catch (err) {
    if (ended) return;
    if (err.message === "expired") return expire();
    if (err.message === "deviceExpired") {
      if (direct) direct.reset();
      else resetLogin();
    }
    if (err.message === "removed") {
      closeUsage();
      clearConversation();
    }
    status(err.message);
  } finally {
    busy = false;
    controls();
    if (pending) queue();
  }
}
async function call(op, args) {
  const result = await window.account.request(op, args);
  if (result.error) throw Error(result.error);
  return result;
}
function clearConversation() {
  closeTools?.();
  sendError = undefined;
  permissions.clear();
  requested = undefined;
  $("sharePrompt").close();
  drafts.clear();
  receipts.clear();
  view = undefined;
  $("prompt").value = "";
  $("transcript").replaceChildren();
  $("older").hidden = true;
  $("threads").replaceChildren();
}
async function read(threadId, before) {
  pending = false;
  let data;
  try {
    data = await call("read", { threadId, before });
  } catch (error) {
    if (!threadId || before || error.message !== "removed") throw error;
    data = await call("read");
  }
  if (ended) return;
  main.hidden = data.empty === true;
  if (data.empty) {
    clearConversation();
    status();
    return;
  }
  const validViews = new Set(data.validViews);
  for (const id of permissions.keys()) if (!validViews.has(id)) permissions.delete(id);
  for (const id of drafts.keys()) if (!validViews.has(id)) drafts.delete(id);
  for (const id of receipts.keys()) if (!validViews.has(id)) receipts.delete(id);
  const changed = data.viewId !== view?.viewId;
  const scroller = $("history");
  const follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 64;
  const oldHeight = scroller.scrollHeight;
  if (changed || audience(view) !== audience(data)) {
    requested = undefined;
    $("sharePrompt").close();
    if (permissions.get(data.viewId) !== audience(data)) permissions.delete(data.viewId);
    $("consent").checked = permissions.has(data.viewId);
    preferencesOpen = false;
  }
  if (changed) {
    sendError = undefined;
    $("prompt").value = drafts.get(data.viewId) || "";
  }
  if (!changed && view) {
    const first = view.messages.findIndex((m) => m.id === data.messages[0]?.id);
    if (before) data.messages.push(...view.messages);
    else if (first > 0 && data.before) {
      data.messages.unshift(...view.messages.slice(0, first));
      data.before = view.before;
    }
  }
  if (changed || JSON.stringify(data.messages) !== JSON.stringify(view.messages)) {
    $("transcript").replaceChildren(
      ...data.messages.map((m) => {
        const node = document.createElement("article");
        node.className = m.role === "user" ? "user" : "bot";
        node.textContent = (m.name ? m.name + " · " : "") + (m.text ?? t("opening"));
        node.dir = "auto";
        return node;
      }),
    );
    $("older").hidden = !data.before;
    if (before) scroller.scrollTop += scroller.scrollHeight - oldHeight;
    else if (changed || follow) scroller.scrollTop = scroller.scrollHeight;
  }
  if (data.delivered) {
    const sent = receipts.get(data.viewId);
    receipts.delete(data.viewId);
    if (sent === $("prompt").value) {
      drafts.delete(data.viewId);
      $("prompt").value = "";
    }
    sendError = undefined;
  }
  view = data;
  const rank = row => row.archived ? 2 : row.pinned ? 0 : 1;
  $("threads").replaceChildren(
    ...data.threads.toSorted((a,b) => rank(a) - rank(b)).map(row => {
      const prefix = row.archived ? tools.archived + " · " : row.pinned ? "📌 " : "";
      return new Option(prefix + threadLabel(row),row.id,false,row.id === data.id);
    }),
  );
  if (eraseUnconfirmed) { $("status").textContent = tools.unknownErase; return; }
  if (view.phoneOnly) return status("phoneOnly");
  if (receipts.has(view.viewId)) return status("uncertain");
  if (sendError) return status(sendError);
  status(data.threads.find((row) => row.id === data.id)?.busy ? "waiting" : data.messages.length ? "" : "empty");
}
$("browserOpen").onclick = () => run(async () => { await call("browser"); status(); });
function closeUsage() {
  $("report").close();
  $("reportBody").replaceChildren();
}
async function loadUsage() {
  if (!signed || ended) return;
  const dialog = $("report");
  const body = $("reportBody");
  if (!dialog.open) dialog.showModal();
  body.textContent = t("loading");
  try {
    const usage = await call("usage");
    if (!ended && dialog.open) showAccountUsage(body,usage,t,document.documentElement.lang);
  } catch (error) {
    if (error.message === "expired") throw error;
    if (dialog.open) body.textContent = t("reportMissing");
  }
}
$("reportTitle").onclick = $("refreshReport").onclick = () => run(loadUsage, true);
$("closeReport").onclick = closeUsage;
$("report").oncancel = closeUsage;
$("zaloShop").onclick = () => run(async () => {
  if (view?.zaloShop) await call("zaloShop",{viewId:view.viewId,threadId:view.id});
});
$("accountSecurity").onclick = () => run(async () => { await call("security"); status(); });
$("login").onsubmit = (event) => {
  event.preventDefault();
  if (needsEmailCode()) return;
  run(async () => {
    if ($("verify").hidden) {
      let legacy = !offersBrowser || event.submitter === $("legacyCode");
      const args = { email: $("email").value.trim() };
      let result;
      try {
        result = await call(legacy ? "code" : "device", args);
      } catch (error) {
        if (!legacy || error.message !== "browserRequired" || !offersBrowser || ended) throw error;
        legacy = false;
        result = await call("device", args);
      }
      $("verify").hidden = $("change").hidden = false;
      $("legacyCode").hidden = true;
      $("device").hidden = $("otp").required = legacy;
      $("deviceCode").textContent = legacy ? "" : result.code;
      $("otp").hidden = $("codeLabel").hidden = !legacy;
      $("loginButton").textContent = t("sign");
      $("loginButton").setAttribute("aria-describedby", "saving");
      status();
      requestAnimationFrame(() => $(legacy ? "otp" : "browserOpen").focus());
    } else {
      await call("login", { otp: $("otp").value.trim(), save: true });
      $("otp").value = $("email").value = "";
      await signedIn();
    }
  });
};
async function signedIn() {
  signed = true;
  $("login").hidden = true;
  main.hidden = $("reportTitle").hidden = $("logout").hidden = false;
  $("accountSecurity").hidden = !offersBrowser;
  await read();
  if (!view && !ended) await loadUsage();
}
$("change").onclick = resetLogin;
function resetLogin() {
  $("deviceCode").textContent = "";
  $("verify").hidden = $("change").hidden = true;
  $("otp").required = false;
  $("loginButton").removeAttribute("aria-describedby");
  $("otp").value = "";
  $("legacyCode").hidden = false;
  $("loginButton").textContent = t("deviceLogin");
  status();
  controls();
  $("email").focus();
}
function monitor(turn, attempt = 0) {
  const delays = [400,800,1600,3200,6000,10000,15000,20000];
  if (turn !== flight || attempt >= delays.length) return;
  turn.timer = setTimeout(async () => {
    if (turn !== flight) return;
    try {
      const result = await call("progress",turn.scope);
      if (flight !== turn) return;
      if (result.turnId) {
        turn.turnId = result.turnId;
        controls();
        return;
      }
    } catch (error) {
      if (error.message === "expired") return expire();
    }
    monitor(turn,attempt+1);
  }, delays[attempt]);
}
$("stopTurn").onclick = async () => {
  const turn = flight;
  if (!turn) {
    const row = view?.threads.find(item => item.id === view.id);
    if (!row?.turnId) return;
    return run(async () => {
      await call("task",{viewId:view.viewId,threadId:view.id,action:"stop",turnId:row.turnId});
      await read(view.id);
    });
  }
  if (!turn.turnId || turn.stopping) return;
  turn.stopping = true;
  controls();
  try {
    await call("task",{...turn.scope,action:"stop",turnId:turn.turnId});
  } catch (error) {
    if (error.message === "expired") return expire();
    if (flight === turn) {
      turn.stopping = false;
      status(error.message);
      controls();
    }
  }
};
$("compose").onsubmit = (event) => {
  event.preventDefault();
  if ($("send").disabled) return;
  const text = $("prompt").value;
  if (receipts.has(view.viewId) && receipts.get(view.viewId) !== text) return status("uncertain");
  if (text.length > maxMessageBytes || new TextEncoder().encode(text).length > maxMessageBytes) {
    sendError = "tooLong";
    return status(sendError);
  }
  if (direct && !$("consent").checked) {
    requested = {id:view.viewId, model:audience(view), text};
    $("sharePrompt").showModal();
    $("notNow").focus();
    return;
  }
  run(async () => {
    status("sending");
    sendError = undefined;
    receipts.set(view.viewId, text);
    flight = {scope:{viewId:view.viewId,threadId:view.id},stopping:false};
    monitor(flight);
    try {
      const result = await call("send", { viewId: view.viewId, threadId: view.id, model: view.threads.find(row => row.id === view.id)?.model || undefined, text, consent: $("consent").checked });
      if (result?.cancelled) {
        if (view) receipts.delete(view.viewId);
        status();
        return;
      }
    } catch (error) {
      if (error.message !== "uncertain" && view) receipts.delete(view.viewId);
      sendError = error.message;
      throw error;
    } finally {
      clearTimeout(flight?.timer);
      flight = undefined;
      controls();
    }
    if (ended) return;
    receipts.delete(view.viewId);
    if ($("prompt").value === text) {
      $("prompt").value = "";
      drafts.delete(view.viewId);
    }
    await read(view.id);
  });
};
$("create").onclick = () =>
  run(async () => {
    const result = await call("create", { viewId: view.viewId });
    await read(result.id);
  });
$("threads").onchange = () => select($("threads").value);
function select(target) {
  $("threads").value = view.id;
  run(async () => {
    await call("task", { viewId: view.viewId, threadId: view.id, action: "select", target });
    await read(target);
  });
}
$("logout").onclick = () => {
  if (confirm(t("confirm")))
    run(async () => {
      await call("logout");
      window.close();
    });
};
$("refresh").onclick = () => run(() => { eraseUnconfirmed = false; return read(view?.id); });
$("older").onclick = () => run(() => read(view.id, view.before));
$("otp").oninput = () => {
  if (!busy) status();
  controls();
};
$("preferences").onclick = () => {
  preferencesOpen = !preferencesOpen;
  controls();
  if (preferencesOpen) $("consent").focus();
};
$("sharePrompt").oncancel = () => { requested = undefined; };
$("notNow").onclick = () => {
  requested = undefined;
  $("sharePrompt").close();
};
$("allowAndSend").onclick = () => {
  const approval = requested;
  requested = undefined;
  $("sharePrompt").close();
  if (!approval || !view || ended || busy || approval.id !== view.viewId || view.phoneOnly ||
      approval.model !== audience(view) || approval.text !== $("prompt").value) return;
  $("consent").checked = true;
  $("consent").onchange();
  $("compose").requestSubmit();
};
$("consent").onchange = () => {
  if (direct && view) {
    if ($("consent").checked) permissions.set(view.viewId, audience(view));
    else permissions.delete(view.viewId);
  }
  preferencesOpen = !$("consent").checked;
  controls();
  if (!preferencesOpen) $("prompt").focus();
};
$("prompt").oninput = () => {
  if (sendError && sendError !== "uncertain") {
    sendError = undefined;
    status();
  }
  if (view) drafts.set(view.viewId, $("prompt").value);
  controls();
};
window.account.listen((event) => {
  if (event?.skin) document.documentElement.dataset.skin = event.skin;
  else if (event === "expired") expire();
  else if (event === "refresh") queue();
  else if (signed) status("offline");
});
document.addEventListener("visibilitychange", queue);
window.addEventListener("focus", queue);
call("info").then(({ inApp, language, host, settingsLabel, toolLabels, labels: catalog, skin, styles, maxMessageBytes: limit }) => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(styles);
  document.adoptedStyleSheets = [sheet];
  document.documentElement.dataset.skin ??= skin;
  labels = catalog;
  tools = toolLabels;
  closeTools = installAccountTools({
    el: $, t: key => Object.hasOwn(tools,key) ? tools[key] : t(key),
    call, run, read, view: () => view, locale: language, expire, resume: queue, select,
    resetHistory: async unconfirmed => {
      clearConversation();
      $("consent").checked = false;
      preferencesOpen = false;
      eraseUnconfirmed = Boolean(unconfirmed);
      await read();
    },
  });
  maxMessageBytes = limit;
  document.documentElement.lang = language;
  document.documentElement.dir = /^(ar|fa|he|iw|ps|ur)(?:[-_]|$)/i.test(language) ? "rtl" : "ltr";
  for (const key of Object.keys(labels)) {
    if (!$(key)) continue;
    if (key === "prompt" || key === "threads") $(key).setAttribute("aria-label", t(key));
    else $(key).textContent = t(key);
  }
  $("reportHeading").textContent = t("reportTitle");
  $("refreshReport").textContent = t("refresh");
  for (const [id,kind] of Object.entries({
    closeTools:"close", closeReport:"close", refreshReport:"refresh", refresh:"refresh", copyChat:"copy",
  })) {
    const button = $(id);
    if (button) compactAction(button,kind,button.textContent);
  }
  const preferenceLabel = inApp && tools.privacy ? tools.privacy : settingsLabel;
  $("preferences").title = preferenceLabel;
  $("preferences").setAttribute("aria-label", preferenceLabel);
  $("prompt").placeholder = t("prompt");
  $("host").textContent = host;
  $("loginButton").textContent = t("deviceLogin");
  if (inApp) {
    $("sharingTitle").textContent = preferenceLabel;
    $("compose").classList.add("direct");
    $("terms").textContent = t("chatDisclosure");
    $("sharing").before($("saving"));
    direct = accountSignIn({el:$,call,run,translate:t,status,signedIn});
  }
  $("login").hidden = false;
  controls();
  $("email").focus();
  if (inApp) return;
  void call("browserAvailable").then(({ available }) => {
    if (ended || available !== false) return;
    offersBrowser = false;
    $("accountSecurity").hidden = true;
    controls();
  }).catch(() => {});
});
