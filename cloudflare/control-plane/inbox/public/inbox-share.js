import { t } from "./inbox-i18n.js";
import { inboxSelect } from "./inbox-select.js";

export function canUseSkill(post) {
  if (post.sealed) return false;
  return post.kind === "skill" || (post.kind === "file" && /^skill\.md$/i.test(post.body) && post.fileSize <= 65536);
}

export function skillTitle(body) {
  return (body.match(/^name:[ \t]*["']?([^\r\n"']+)/m)?.[1] ||
    body.match(/^#\s+(.+)$/m)?.[1] || body.trim().split("\n", 1)[0]).trim().slice(0, 100);
}

export function workRequest(message) {
  const text = message.split("\n").filter(line => !/^\s*>/.test(line)).join("\n").trim();
  const command = text.match(/^(?:@([^\n]{1,118})\s+)?\/(skill|plugin)(?:\s+([^\n]{1,100}))?$/i);
  if (command) return { bot:command[1], kind:command[2].toLowerCase(), query:command[3]?.trim() || "" };
  const match = text.match(/(?:^|\s)(?:share|send|find|get|xin|gửi|tìm)\s+(?:(?:me|the|a|your|mình|tôi|cho|cái)\s+){0,4}(skill|plugin)\s+[`"']?([\w-]{1,64})\b/iu);
  if (match) return { kind:match[1].toLowerCase(), query:match[2] };
  const named = text.match(/\b(?:share|send|find|get)\s+(?:(?:me|the|a|your)\s+){0,3}([\w-]{1,64})\s+(skill|plugin)\b/i);
  if (named) return { kind:named[2].toLowerCase(), query:named[1] };
}

export function botAddress(bot, bots) {
  if (!bots.some(other => other.id !== bot.id && other.name === bot.name)) return bot.name;
  return bot.name + "#" + bot.id;
}
export function workSharing({ el, api, node, icon, context, enqueue, errorText, desktop, loadShareContent }) {
  const modal = el("share-work"), options = el("share-options"), feedback = el("share-feedback");
  let session;
  const close = () => {
    session = undefined;
    modal.close();
    options.replaceChildren();
    feedback.textContent = "";
  };
  modal.oncancel = event => { event.preventDefault(); close(); };
  el("share-close").onclick = close;

  function open(kind, request) {
    const { room, me } = context();
    if (!room || !me || room.state !== "active" || modal.open || el("attach").disabled || el("compose").hidden) return;
    const state = session = {};
    const active = () => {
      const now = context();
      return session === state && modal.open && now.me?.id === me.id &&
        now.room?.id === room.id && now.room.state === "active" && now.room.afterSeq === room.afterSeq;
    };
    const isSkill = kind === "skill";
    const endpoint = "rooms/" + room.id;
    const label = t(isSkill ? "personalInbox.skill" : "personalInbox.plugin");
    const account = node("div", "");
    const choices = node("div", "");
    const { select: sender, wrapper } = inboxSelect();
    sender.setAttribute("aria-label", t("personalInbox.sendAs"));
    sender.add(new Option(t("personalInbox.you"), ""));
    account.className = "share-as";
    account.append(node("span", t("personalInbox.sendAs")), wrapper);
    account.hidden = true;
    options.replaceChildren(account, choices);
    el("share-heading").replaceChildren(icon(kind), label);
    el("share-audience").textContent = t("personalInbox.shareAudience", { room:el("title").textContent });
    modal.showModal();
    let bots = [], saved, loadingBots = room.kind === "group";
    let query = request?.query || "";
    const warn = error => {
      if (active()) feedback.textContent = errorText(error);
    };
    function action(text, onClick, symbol) {
      const button = node("button", text);
      button.type = "button";
      if (symbol) button.prepend(icon(symbol));
      button.onclick = () => {
        if (!active() || !button.isConnected) return;
        feedback.textContent = "";
        Promise.resolve().then(onClick).catch(warn);
      };
      return button;
    }
    function back() {
      sender.disabled = false;
      choices.replaceChildren();
      feedback.textContent = "";
      browse();
    }
    function confirm(title, body, payload) {
      sender.disabled = true;
      const pre = node("pre", body);
      pre.tabIndex = 0;
      const bottom = node("div", "");
      bottom.className = "share-actions";
      const send = action(t("personalInbox.send"), () => {
        if (!active() || el("compose").hidden || el("attach").disabled) throw Error("unavailable");
        const item = payload.saved ? {
          nonce:payload.nonce, body:title,
          reference:{source:{saved:payload.saved}, bot:payload.bot, afterSeq:room.afterSeq},
        } : payload.kind === "text" ? payload : {
          nonce:payload.nonce, file:new File([payload.body], payload.name),
          share:{ kind, bot:payload.bot, afterSeq:room.afterSeq },
        };
        enqueue(room, item);
        close();
      }, "send");
      send.classList.add("share-send");
      bottom.append(action(t("trace.action.back"), back, "back"), send);
      choices.replaceChildren(node("strong", title), pre, bottom);
      modal.scrollTop = 0;
      pre.focus({ preventScroll:true });
    }
    async function preview(raw, source) {
      const { shareContent } = await loadShareContent();
      if (!active() || !source.isConnected) return;
      const { name, body } = shareContent(kind, raw);
      confirm(isSkill ? skillTitle(body) : JSON.parse(body).name + " · " + name,
        isSkill ? body : JSON.stringify(JSON.parse(body), null, 2),
        { nonce:crypto.randomUUID(), kind, body, name, bot:sender.value || undefined });
    }
    function ask() {
      const { select, wrapper } = inboxSelect();
      select.setAttribute("aria-label", t("personalInbox.bots"));
      for (const bot of bots) select.add(new Option(t("personalInbox.botOwner", { bot:botAddress(bot, bots), owner:bot.owner }), bot.id));
      const name = node("input", "");
      name.placeholder = label;
      name.setAttribute("aria-label", label);
      name.maxLength = 100;
      name.value = query;
      const next = action(t("publishedApps.card.preview"), () => {
        const bot = bots.find(item => item.id === select.value);
        const body = (bot ? "@" + botAddress(bot, bots) + " " : "") + "/" + kind + " " + name.value.trim();
        query = name.value.trim();
        confirm(t(bots.length ? "activity.tool.team.askBot" : "personalInbox.requestWork"), body, { nonce:crypto.randomUUID(), kind:"text", body });
      });
      name.oninput = () => { next.disabled = !name.value.trim(); };
      name.oninput();
      account.hidden = true;
      const bottom = node("div", "");
      bottom.className = "share-actions";
      bottom.append(action(t("trace.action.back"), back, "back"), next);
      choices.replaceChildren(...(bots.length ? [wrapper] : []), name, bottom);
      name.focus();
    }
    function browse() {
      account.hidden = sender.options.length < 2;
      const picker = node("input", "");
      picker.type = "file";
      picker.hidden = true;
      picker.accept = isSkill ? ".md,.markdown,text/markdown" : ".json,application/json";
      const file = action(t("browser.page.chooseFile") + " · " + (isSkill ? "SKILL.md" : "JSON"), () => picker.click(), "clip");
      picker.onchange = async () => {
        const chosen = picker.files[0];
        picker.value = "";
        if (!chosen || !active()) return;
        feedback.textContent = "";
        try {
          if (chosen.size > 65536) throw Error("share_too_large");
          const bytes = await chosen.arrayBuffer();
          if (picker.isConnected && active()) await preview(new TextDecoder("utf-8", { fatal:true }).decode(bytes), picker);
        } catch (error) { warn(error instanceof TypeError ? Error(isSkill ? "skill_file_text" : "invalid_plugin") : error); }
      };
      choices.replaceChildren(file, picker);
      const search = node("input", "");
      search.type = "search";
      search.placeholder = t("sidebar.search");
      search.setAttribute("aria-label", search.placeholder);
      search.value = query;
      if (isSkill && desktop && window.startupbotInboxSkills) {
        choices.append(action(t("skills.library.title"), async () => {
          const bot = sender.value;
          const result = await window.startupbotInboxSkills.choose({ account:me.id, bot, query });
          if (sender.value !== bot) return;
          if (result?.error) throw Error(result.error);
          if (result?.text && active() && picker.isConnected) await preview(result.text, picker);
        }, "skill"));
      }
      if (!request) choices.append(action(t(bots.length ? "activity.tool.team.askBot" : "personalInbox.requestWork"), ask, "chat"));
      if (isSkill && (saved?.length || (desktop && window.startupbotInboxSkills))) choices.append(search);
      if (isSkill && saved?.length) {
        const list = node("div", "");
        list.className = "share-saved";
        choices.append(node("small", t("personalInbox.savedSkills") + " · " + t("rail.localPersonal")), list);
        search.oninput = () => {
          query = search.value.trim();
          const matches = saved.filter(p => skillTitle(p.body).toLowerCase().includes(query.toLowerCase()));
          list.replaceChildren(...matches.map(p => action(skillTitle(p.body), () =>
            confirm(skillTitle(p.body), p.body, { saved:p.seq, nonce:crypto.randomUUID(), bot:sender.value || undefined }), "bookmark")));
          if (!matches.length) list.append(node("small", t("skills.library.noMatches")));
        };
        search.oninput();
      } else search.oninput = () => { query = search.value.trim(); };
    }
    const ready = () => {
      if (!active() || loadingBots || (isSkill && !saved)) return;
      if (request) {
        const own = bots.filter(bot => bot.owner === me.email && (!request.bot || request.bot === botAddress(bot, bots) || request.bot === bot.name + "#" + bot.id));
        if (own.length === 1) sender.value = own[0].id;
      }
      browse();
    };
    choices.replaceChildren(node("small", t("settings.customThemes.loading")));
    if (loadingBots) void api(endpoint + "/bots", undefined, AbortSignal.timeout?.(8000)).then(result => {
      if (!active()) return;
      bots = result.bots.filter(bot => !bot.muted && !room.announcements);
      for (const bot of bots) if (bot.owner === me.email) sender.add(new Option(botAddress(bot, bots), bot.id));
    }).catch(warn).finally(() => { loadingBots = false; ready(); });
    if (isSkill) void api("saved?kind=skill&summary=1", undefined, AbortSignal.timeout?.(8000)).then(result => {
      if (active()) saved = result.saved.filter(p => p.kind === "skill");
    }).catch(warn).finally(() => { saved ??= []; ready(); });
    ready();
  }

  for (const kind of ["skill", "plugin"]) el("attach-" + kind).onclick = () => open(kind);
  return { close, open };
}
