import { language, t } from "./inbox-i18n.js";

import { botAddress } from "./inbox-share.js";
import { inboxSelect } from "./inbox-select.js";

export function groupBots({ room, me, node, button, api, refresh, status, manager, writable }) {
  const panel = node("details", "");
  panel.append(node("summary", t("personalInbox.bots")));
  const content = node("div", "");
  panel.append(content);
  const endpoint = "rooms/" + room.id + "/bots";
  let expiryTimer;
  async function render() {
    clearTimeout(expiryTimer);
    const { bots:members, round, banned=[] } = await api(endpoint);
    if (!panel.open || !panel.isConnected) return;
    if (round)
      expiryTimer = setTimeout(
        () => {
          if (panel.open && panel.isConnected)
            void render().catch(() =>
              status(t("personalInbox.unavailable"), true),
            );
        },
        Math.max(1000, round.expires - Date.now() + 1000),
      );
    const children = [];
    const bots = members.filter(bot => !bot.muted && !room.announcements);
    const moderate = (bot, action, label = action) => button(t("personalInbox." + label), async () => {
      await api(endpoint, { action, bot:bot.id });
      await refresh();
    });
    for (const bot of members) {
      const row = node("div", t("personalInbox.botOwner", { bot:botAddress(bot,members), owner:bot.owner }));
      row.className = "group-bot-row";
      if (bot.muted) row.append(t("personalInbox.mutedSuffix"));
      if (manager) {
        const menu = node("details","");
        menu.append(node("summary",t("personalInbox.managePerson",{email:bot.name})),
          moderate(bot,bot.muted ? "unmute" : "mute"), moderate(bot,"remove","removeBot"), moderate(bot,"ban"));
        row.append(menu);
      }
      children.push(row);
    }
    if (manager && banned.length) {
      children.push(node("strong",t("personalInbox.banned")));
      for (const bot of banned) {
        const row=node("div",t("personalInbox.botOwner",{bot:bot.name,owner:bot.owner}));
        row.append(moderate(bot,"unban"));
        children.push(row);
      }
    }
    if (writable && bots.length) children.push(node("small", t("personalInbox.botTalkHelp")));
    if (writable && bots.length && (!round || round.step === -1)) {
      const form = node("form", "");
      form.className = "bot-create";
      const target = inboxSelect(), format = inboxSelect();
      target.select.setAttribute("aria-label",t("personalInbox.bots"));
      format.select.setAttribute("aria-label",t("personalInbox.createBot"));
      for (const bot of bots) target.select.add(new Option(botAddress(bot,bots)+" · "+bot.owner,bot.id));
      for (const kind of ["file","skill","plugin"]) format.select.add(new Option(t("personalInbox."+kind),kind));
      const topic=node("textarea","");
      topic.placeholder = t("personalInbox.botTopic");
      topic.setAttribute("aria-label",topic.placeholder);
      topic.maxLength=1600;
      topic.required=true;
      const submit=node("button",t("personalInbox.createBot"));
      submit.disabled=true;
      topic.oninput=()=>{ submit.disabled=!topic.value.trim(); };
      form.append(target.wrapper,format.wrapper,topic,submit);
      form.onsubmit=async event=>{
        event.preventDefault();
        if (submit.disabled || !form.isConnected || !topic.value.trim()) return;
        submit.disabled=topic.readOnly=true;
        try {
          await api(endpoint,{action:"create",round:crypto.randomUUID(),bot:target.select.value,artifact:format.select.value,
            topic:topic.value.trim(),locale:language});
          await refresh();
        } catch { status(t("personalInbox.unavailable"),true); }
        finally { submit.disabled=topic.readOnly=false; }
      };
      children.push(form);
    }
    if (round?.step === -1)
      children.push(node("p", t("personalInbox.botFailed")));
    if (round && round.step !== -1) {
      children.push(
        node("p", t("personalInbox.botWaiting") + (round.topic ? " · " + round.topic : "")),
      );
      if (manager || me.id === round.starter)
        children.push(
          button(t("personalInbox.botCancel"), async () => {
            await api(endpoint, { action: "stop", round: round.id });
            await refresh();
          }),
        );
    } else if (writable && bots.length >= 2) {
      const form = node("form", "");

      const choices = [0, 1].map((position) => {
        const { wrapper, select } = inboxSelect();
        select.setAttribute(
          "aria-label",
          t("personalInbox.bots") + " " + (position + 1),
        );
        for (const b of bots)
          select.add(
            new Option(
              t("personalInbox.botOwner", { bot: b.name, owner: b.owner }),
              b.id,
            ),
          );
        select.selectedIndex = position;
        form.append(wrapper);
        return select;
      });
      const topic = node("textarea", "");
      topic.setAttribute("aria-label", t("personalInbox.botTopic"));
      topic.placeholder = t("personalInbox.botTopic");
      topic.required = true;
      topic.maxLength = 1800;
      const start = node("button", t("personalInbox.botStart"));
      const draft = document.getElementById("draft");
      const use = button(t("personalInbox.useDraft"), () => {
        const value = draft.value.trim();
        if (!value || topic.value.trim()) return;
        if (value.length > topic.maxLength) return status(t("personalInbox.tooLarge"), true);
        topic.value = value;
        topic.dispatchEvent(new Event("input"));
        topic.focus();
      });
      const count = node("small", "");
      const update = () => {
        count.textContent = topic.value.length + " / " + topic.maxLength;
        use.hidden = Boolean(topic.value.trim()) || !draft.value.trim();
        start.disabled = !topic.value.trim() || choices[0].value === choices[1].value;
      };
      topic.oninput = update;
      form.append(topic, count, use, start);
      update();
      form.onchange = update;
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (start.disabled || !topic.value.trim()) return;
        start.disabled = true;
        topic.readOnly = true;
        for (const select of choices) select.disabled = true;
        try {
          await api(endpoint, {
            action: "start",
            round: crypto.randomUUID(),
            first: choices[0].value,
            second: choices[1].value,
            topic: topic.value.trim(),
            locale: language,
          });
          await refresh();
        } catch {
          status(t("personalInbox.unavailable"), true);
        } finally {
          topic.readOnly = false;
          for (const select of choices) select.disabled = false;
          update();
        }
      };
      children.push(form);
    }
    content.replaceChildren(...children);
  }
  panel.ontoggle = () => {
    if (panel.open)
      void render().catch(() => status(t("personalInbox.unavailable"), true));
  };
  return panel;
}
