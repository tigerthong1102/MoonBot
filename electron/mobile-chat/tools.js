import { installReminders } from "../../apps/ai-pilot/mobile-reminder-ui.js";
import { installAiRoutines } from "../../apps/ai-pilot/mobile-ai-routine-ui.js";

import {installTranscript} from "./transcript.js";

export function threadLabel(row) {
  return row.botName && row.botName !== row.title ? row.botName + " · " + row.title : row.title;
}

export function installAccountTools({ el, t, call, run, read, view, locale, expire, resume, select, resetHistory }) {
  const dialog = el("tools");
  const owner = crypto.randomUUID();
  let generation = 0, actionPending = false;
  const current = () => view()?.threads.find(row => row.id === view().id);
  const scope = () => ({ viewId: view().viewId, threadId: view().id });
  const status = message => { el("toolStatus").textContent = message; };
  function action(work) {
    if (!dialog.open || actionPending) return;
    const version = generation;
    actionPending = true;
    status(t("loading"));
    dialog.setAttribute("aria-busy","true");
    run(async () => {
      try {
        status("");
        await work();
      } catch (error) {
        if (error.message === "expired" || !dialog.open) throw error;
        if (generation === version) status(error.code ? error.message : t(error.message));
      } finally {
        dialog.removeAttribute("aria-busy");
        actionPending = false;
        if (!dialog.open) resume();
      }
    },true);
  }
  const planner = {
    el, t, action, locale, status,
    owner: () => dialog.open && view() ? owner : undefined,
    async api(op, body) {
      try {
        const data = await call("planner", { op, body });
        return { json: async () => data };
      } catch (error) {
        if (error.message === "expired") expire();
        throw Object.assign(Error(t(error.message)), { code: error.message });
      }
    },
  };
  const clearReminders = installReminders(planner);
  const clearSchedules = installAiRoutines(planner);
  const clearTranscript=installTranscript({el,call,t,expire,locale});
  function close() {
    clearTranscript();
    generation++;
    dialog.close();
    clearReminders();
    clearSchedules();
    for (const id of ["query","chatTitle"]) el(id).value = "";
    el("chatModel").replaceChildren();
    el("manualCopy").value = "";
    el("manualCopy").hidden = true;
    el("hits").replaceChildren();
    status("");
    el("historyPrivacy").open = el("conversationTools").open = false;
  }
  dialog.oncancel = event => { event.preventDefault(); close(); resume(); };
  el("closeTools").onclick = () => { close(); resume(); };
  for (const node of dialog.querySelectorAll("[data-t]")) node.textContent = t(node.dataset.t);
  el("manualCopy").setAttribute("aria-label",t("copy"));
  el("toolsTitle").textContent = t("tools");
  el("stopTurn").textContent = t("stop");
  el("toolsTitle").onclick = () => {
    const row = current();
    if (!row || actionPending) return;
    dialog.showModal();
    el("chatTitle").value = row.title;
    el("archive").disabled = row.busy && !row.archived;
    el("pin").hidden = row.archived;
    el("pin").textContent = t(row.pinned ? "unpin" : "pin");
    el("archive").textContent = t(row.archived ? "unarchive" : "archive");
    el("deleteChat").disabled = row.busy || !view().threads.some(item => item.bot === row.bot && item.id !== row.id);
    el("chooseModel").hidden = row.phoneOnly || row.busy;
    if (!el("chooseModel").hidden) {
      el("chatModel").replaceChildren(new Option(row.model,row.model));
      el("chatModel").disabled = el("chooseModel").querySelector("button").disabled = true;
    }
  };
  el("conversationTools").ontoggle = async () => {
    if (!dialog.open || !el("conversationTools").open || el("chooseModel").hidden || current().personal) return;
    const version = generation;
    try {
      const { models } = await call("task",{ ...scope(), action: "models" });
      if (!dialog.open || version !== generation) return;
      const selected = current().model;
      const options = models.map(id => new Option(id,id,false,id === selected));
      el("chatModel").replaceChildren(...options);
      if (!models.includes(selected)) el("chatModel").selectedIndex = -1;
      el("chatModel").disabled = el("chooseModel").querySelector("button").disabled = !models.length;
    } catch (error) {
      if (error.message === "expired") expire();
      else if (version === generation) status(t("unavailable"));
    }
  };
  function change(name, fields) {
    action(async () => {
      const result = await call("task",{ ...scope(), action: name, ...fields });
      close();
      await read(result.id ?? view().id);
    });
  }
  el("renameChat").onsubmit = event => {
    event.preventDefault();
    const title = el("chatTitle").value.trim();
    if (title) change("rename",{ title });
  };
  el("chooseModel").onsubmit = event => {
    event.preventDefault();
    if (el("chatModel").value) change("model",{ model: el("chatModel").value });
  };
  el("pin").onclick = () => change("pin",{ pinned: !current().pinned });
  el("archive").onclick = () => change("archive",{ archived: !current().archived });
  el("eraseHistory").onclick = () => action(async () => {
    const result = await call("eraseHistory",scope());
    if (result.erased || result.unconfirmed) await resetHistory(result.unconfirmed);
  });
  el("deleteChat").onclick = () => {
    if (window.confirm(t("confirm"))) change("remove",{ confirm: true });
  };
  el("copyChat").onclick = () => action(async () => {
    const version = generation;
    const { messages } = await call("task",{ ...scope(), action: "transcript" });
    if (generation !== version || !dialog.open) return;
    const content = messages.map(m => m.role+"\n"+m.text).join("\n\n");
    try {
      await navigator.clipboard.writeText(content);
      if (generation === version) status(t("copied"));
    } catch {
      if (generation !== version || !dialog.open) return;
      const field = el("manualCopy");
      field.value = content;
      field.hidden = false;
      field.focus();
      field.select();
      status(t("copyFailed"));
    }
  });
  el("findChat").onsubmit = event => {
    event.preventDefault();
    const query = el("query").value.trim();
    el("hits").replaceChildren();
    if (!query) return;
    action(async () => {
      const version = generation;
      const { hits } = await call("task",{ ...scope(), action: "search", query });
      if (generation !== version || el("query").value.trim() !== query) return;
      if (!hits.length) status(t("noResults"));
      for (const hit of hits) {
        const item = document.createElement("li"), button = document.createElement("button");
        button.className = "ui-button";
        button.dir = "auto";
        const row = view().threads.find(t => t.id === hit.threadId);
        if (!row) continue;
        const title = threadLabel(row);
        button.textContent = hit.snippet && hit.snippet !== title ? title + " — " + hit.snippet : title;
        button.onclick = () => { close(); select(hit.threadId); };
        item.append(button);
        el("hits").append(item);
      }
    });
  };
  return close;
}
