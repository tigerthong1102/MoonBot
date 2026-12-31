import { compactAction } from "./commercial/compact-action.js";
export function installReminders({el,t,api,action,owner,locale,status}) {
  const panel = el("reminderPanel"), form = el("reminderForm");
  let revision, pending, timer, version = 0;
  const visible = () => panel.open && el("tools").open && !document.hidden;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const format = at => new Date(at).toLocaleString(locale);
  el("reminderZone").textContent = timeZone;
  const nextTimes = new Map();
  const cancellations = new Set();
  function cancelRemovals() {
    for (const cancel of cancellations) cancel();
  }
  function clear() {
    cancelRemovals();
    version++;
    clearTimeout(timer);
    panel.open = false;
    nextTimes.clear();
    revision = pending = undefined;
    el("reminderList").replaceChildren();
    el("todayList").replaceChildren();
    form.reset();
  }
  async function render() {
    const currentOwner = owner(), request = ++version;
    clearTimeout(timer);
    if (!currentOwner || !visible()) { cancelRemovals(); return; }
    try {
      await load(currentOwner,request);
    } finally {
      if (currentOwner === owner() && request === version && visible()) timer = setTimeout(refresh,15000);
    }
  }
  async function load(currentOwner,request) {
    const midnight = new Date();
    midnight.setHours(0,0,0,0);
    const [list,report] = await Promise.all([
      api("reminders",{includeCapabilities:true}).then(r=>r.json()),api("today",{since:midnight.getTime()}).then(r=>r.json()),
    ]);
    if (currentOwner !== owner() || request !== version || !visible()) return;
    if (revision !== list.revision) {
      cancelRemovals();
      nextTimes.clear();
    }
    if (revision !== list.revision) el("reminderList").replaceChildren(...list.reminders.map(reminder => {
      const item = document.createElement("li"), button = document.createElement("button");
      item.append(reminder.title+" · "+reminder.time+" "+reminder.timeZone+" ");
      const next = document.createElement("span");
      item.append(next);
      nextTimes.set(reminder.id,next);
      button.type = "button";
      button.className = "ui-button";
      const notice = document.createElement("span");
      notice.setAttribute("role","status");
      item.append(notice);
      let deadline;
      function cancel() {
        clearTimeout(deadline);
        cancellations.delete(cancel);
        notice.textContent = "";
        button.textContent = t("remove");
        button.setAttribute("aria-label",t("remove")+" "+reminder.title);
      }
      cancel();
      const current = () => currentOwner === owner() && revision === list.revision && visible() && item.isConnected;
      button.onclick = () => {
        if (cancellations.has(cancel)) return cancel();
        if (!current() || button.disabled) return;
        cancellations.add(cancel);
        notice.textContent = t("removalPending")+" ";
        button.textContent = t("undo");
        button.setAttribute("aria-label",t("undo")+" "+reminder.title);
        deadline = setTimeout(async () => {
          if (!cancellations.has(cancel)) return;
          cancel();
          if (!current()) return;
          button.disabled = true;
          try {
            await api("reminders/remove",{id:reminder.id,revision:list.revision});
            if (current()) await render();
          } catch (error) {
            if (current()) {
              status(error.message);
              if (error.code === "reminders_changed") refresh();
            }
          } finally {
            button.disabled = false;
          }
        },10000);
      };
      if (list.canEdit === true) reminderEditor({
        item,reminder,revision:list.revision,api,action,render,current,t,cancelRemoval:cancel,
      });
      item.append(button);
      return item;
    }));
    revision = list.revision;
    for (const row of list.reminders) {
      const label = nextTimes.get(row.id);
      if (label) label.textContent = Number.isSafeInteger(row.nextAt) ? "· "+t("nextTime")+" "+format(row.nextAt)+" " : "";
    }
    const items = [
      ...report.reminders.map(row=>({at:row.recordedAt,text:t("reminderLabel")+" · "+row.title+" · "+format(row.recordedAt)})),
      ...(report.aiRoutineRuns ?? []).filter(run=>run.status==="completed").map(run=>({at:run.finished,text:t("aiSchedule")+" · "+run.output})),
      ...report.lines.map(row=>({at:row.at,text:row.title+" · "+format(row.at)})),
    ].sort((a,b)=>b.at-a.at);
    el("todayList").replaceChildren(...(items.length ? items.map(row=>row.text) : [t("todayEmpty")]).map(text=>{
      const li = document.createElement("li"); li.textContent = text; return li;
    }));
  }
  function refresh() {
    const currentOwner = owner();
    render().catch(error => { if (currentOwner === owner() && visible()) status(error.message); });
  }
  window.addEventListener("pagehide",cancelRemovals);
  panel.ontoggle = refresh;
  el("tools").addEventListener("toggle",refresh);
  document.addEventListener("visibilitychange",refresh);
  form.onsubmit = event => {
    event.preventDefault();
    action(async () => {
      const raw = el("reminderTitle").value, title = raw.trim(), time = el("reminderTime").value;
      if (!title || !time || revision === undefined) return;
      if (!pending || pending.title !== title || pending.time !== time)
        pending = {title,time,timeZone,id:crypto.randomUUID(),revision};
      const submitted = pending, account = owner();
      try {
        await api("reminders/create",submitted);
      } catch (error) {
        if (submitted !== pending || account !== owner()) return;
        if (error.code === "reminders_changed") {
          pending = undefined;
          await render();
        }
        throw error;
      }
      if (submitted !== pending || account !== owner()) return;
      pending = undefined;
      if (el("reminderTitle").value === raw && el("reminderTime").value === time) form.reset();
      await render();
    });
  };
  return clear;
}

function reminderEditor({item,reminder,revision,api,action,render,current,t,cancelRemoval}) {
  const edit = document.createElement("button");
  edit.className = "ui-button";
  edit.type = "button";
  compactAction(edit,"edit",t("edit")+" "+reminder.title);
  edit.onclick = () => {
    if (!current()) return;
    cancelRemoval();
    const form = document.createElement("form");
    const title = document.createElement("input"), time = document.createElement("input");
    title.maxLength = 120;
    title.dir = "auto";
    title.value = reminder.title;
    title.setAttribute("aria-label",t("reminderLabel"));
    time.type = "time";
    time.value = reminder.time;
    time.setAttribute("aria-label",t("dailyAt"));
    time.required = title.required = true;
    const save = document.createElement("button"), cancel = document.createElement("button");
    save.type = "submit";
    cancel.type = "button";
    save.className = cancel.className = "ui-button";
    save.textContent = t("save");
    cancel.textContent = t("cancel");
    const close = () => {
      form.remove();
      edit.hidden = false;
      edit.focus();
    };
    cancel.onclick = close;
    form.append(title,time,reminder.timeZone,save,cancel);
    form.onsubmit = event => {
      event.preventDefault();
      if (!title.value.trim() || !current()) return;
      action(async () => {
        if (!current() || !form.isConnected) return;
        const body = { id:reminder.id,revision,title:title.value.trim(),time:time.value,timeZone:reminder.timeZone };
        title.disabled = time.disabled = save.disabled = cancel.disabled = true;
        try {
          await api("reminders/update",body);
          if (current()) { close(); await render(); }
        } catch (error) {
          if (error.code === "reminders_changed" && current()) await render();
          throw error;
        } finally {
          title.disabled = time.disabled = save.disabled = cancel.disabled = false;
        }
      });
    };
    edit.hidden = true;
    item.append(form);
    title.focus();
  };
  item.append(edit);
}
