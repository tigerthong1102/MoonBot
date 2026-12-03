export function installReminders({el,t,api,action,owner,locale,status}) {
  const panel = el("reminderPanel"), form = el("reminderForm");
  let revision, pending, version = 0;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const format = at => new Date(at).toLocaleString(locale);
  el("reminderZone").textContent = timeZone;
  function clear() {
    version++;
    panel.open = false;
    revision = pending = undefined;
    el("reminderList").replaceChildren();
    el("todayList").replaceChildren();
    form.reset();
  }
  async function render() {
    const currentOwner = owner(), request = ++version;
    if (!currentOwner || !panel.open) return;
    const midnight = new Date();
    midnight.setHours(0,0,0,0);
    const [list,report] = await Promise.all([
      api("reminders",{}).then(r=>r.json()),api("today",{since:midnight.getTime()}).then(r=>r.json()),
    ]);
    if (currentOwner !== owner() || request !== version || !panel.open) return;
    revision = list.revision;
    el("reminderList").replaceChildren(...list.reminders.map(reminder => {
      const item = document.createElement("li"), button = document.createElement("button");
      item.append(reminder.title+" · "+reminder.time+" "+reminder.timeZone+" ");
      button.type = "button";
      button.className = "ui-button";
      button.textContent = t("remove");
      button.setAttribute("aria-label",t("remove")+" "+reminder.title);
      button.onclick = () => action(async () => {
        if (!window.confirm(t("removeReminderConfirm"))) return;
        await api("reminders/remove",{id:reminder.id,revision:list.revision});
        await render();
      });
      item.append(button);
      return item;
    }));
    const items = [
      ...report.reminders.map(row=>({at:row.recordedAt,text:t("reminderLabel")+" · "+row.title+" · "+format(row.scheduledFor)})),
      ...report.lines.map(row=>({at:row.at,text:row.title+" · "+format(row.at)})),
    ].sort((a,b)=>b.at-a.at);
    el("todayList").replaceChildren(...(items.length ? items.map(row=>row.text) : [t("todayEmpty")]).map(text=>{
      const li = document.createElement("li"); li.textContent = text; return li;
    }));
  }
  panel.ontoggle = () => {
    if (panel.open) render().catch(error=>status(error.message));
  };
  form.onsubmit = event => {
    event.preventDefault();
    action(async () => {
      const title = el("reminderTitle").value.trim(), time = el("reminderTime").value;
      if (!title || !time || revision === undefined) return;
      if (!pending || pending.title !== title || pending.time !== time)
        pending = {title,time,timeZone,id:crypto.randomUUID(),revision};
      try {
        await api("reminders/create",pending);
      } catch (error) {
        if (error.code === "reminders_changed") {
          pending = undefined;
          await render();
        }
        throw error;
      }
      pending = undefined;
      form.reset();
      await render();
    });
  };
  return clear;
}
