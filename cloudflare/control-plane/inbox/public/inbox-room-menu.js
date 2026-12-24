import { fold } from "./inbox-suggestions.js";
import { saveOnAndroid } from "./mobile-inbox-voice.js";
import { messageGestures } from "./inbox-gestures.js";
import { botAddress, canUseSkill, skillTitle } from "./inbox-share.js";
import { language, t } from "./inbox-i18n.js";
import { inboxSelect } from "./inbox-select.js";

export function roomMenu({ el, node, button, icon, api, refresh, decrypt, senders, chooseSender, current, leave, posts, older, copyText, status, fail, showActions, canShare, share }) {
  const info = el("room-options"), more = info.querySelector("summary"), heading = el("title").parentElement;
  const menu = node("dialog", "");
  document.body.append(menu);
  let state, browsing = 0, reconcile;
  const close = () => {
    if (menu.open) menu.close();
    menu.replaceChildren();
    more.setAttribute("aria-expanded","false");
  };
  menu.oncancel = event => { event.preventDefault(); close(); };
  menu.onclick = event => { if (event.target === menu) close(); };
  function showInfo() {
    close();
    info.open = true;
    info.scrollTop = 0;
    showTab("members");
  }
  heading.tabIndex = 0;
  heading.setAttribute("role","button");
  heading.onclick = event => {
    if (event.target.closest("#privacy")) return;
    if (!state) return;
    if (info.open) info.open = false;
    else showInfo();
  };
  heading.onkeydown = event => {
    if (event.target.closest("#privacy")) return;
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); heading.click(); }
  };
  el("room-find").onclick = () => { info.open = false; el("find").click(); };
  const tabs = el("room-tabs"), results = el("room-results");
  function showTab(tab) {
    browsing++;
    reconcile=undefined;
    for (const entry of tabs.children) entry.setAttribute("aria-pressed",String(entry.dataset.tab === tab));
    const members = tab === "members";
    el("members").hidden = filter.hidden = !members;
    filter.oninput();
    results.hidden = members;
    results.replaceChildren();
    if (!members) void listPosts(tab, browsing).catch(fail);
  }
  async function listPosts(tab, version) {
    const room = current();
    const append = list => {
      for (const post of [...list].reverse()) {
        const plugin = post.kind === "file" && /\.plugin\.json$/i.test(post.body);
        const work = canUseSkill(post) || plugin;
        const labels = tab === "skills" ? (work ? [post.kind === "skill" ? skillTitle(post.body) : post.body] : []) :
          tab === "media" ? (post.kind === "file" ? [post.body] : []) :
          post.body.match(/https?:\/\/[^\s<>"`]+/gi) || [];
        for (const label of labels) {
          const reveal = async point => {
            if (!info.open || version !== browsing || current() !== room) return;
            while (info.open && version===browsing && current()===room && posts()[0]?.seq>post.seq && !el("older").hidden) {
              if (!(await older())?.length) break;
            }
            if (!info.open || version!==browsing || current()!==room) return;
            const row = el("posts").querySelector('[data-seq="'+post.seq+'"]');
            if (!row) return status(t("personalInbox.unavailable"),true);
            info.open = false;
            row.scrollIntoView({block:"center"});
            row.querySelector(".bubble")?.focus({preventScroll:true});
            if (point) showActions(row, point.x, point.y);
          };
          const link = node("button", label);
          link.type = "button";
          link.dataset.resource = String(post.seq);
          link.setAttribute("aria-keyshortcuts","Shift+F10");
          link.prepend(icon(tab === "links" ? "chat" : plugin ? "plugin" : work ? "skill" : "file"));
          messageGestures(link, () => reveal().catch(fail), (x,y) => reveal({x,y}).catch(fail));
          const row = node("div","");
          const options = button("", () => {
            const rect = options.getBoundingClientRect();
            return reveal({ x:rect.left, y:rect.top });
          });
          options.className = "ui-icon-button round";
          options.setAttribute("aria-label", t("personalInbox.messageOptions") + " · " + label);
          options.setAttribute("aria-haspopup", "dialog");
          options.append(icon("more"));
          row.append(link);
          if (tab === "links") row.append(button(t("common.copy"),async () =>
            status(t(await copyText(label)==="copied" ? "chat.copyMessageDone" : "chat.copyMessageFailed"))));
          row.append(options);
          results.append(row);
        }
      }
    };
    let snapshot = posts(), extra = [], hasMore = !el("older").hidden;
    let before = snapshot[0]?.seq;
    const load = button(t("personalInbox.older"),async () => {
      const page = await api("rooms/" + room + "?before=" + before);
      if (current()===room) await decrypt(page.posts);
      if (!info.open || version!==browsing || room!==current()) return;
      extra = [...page.posts, ...extra];
      before = page.posts[0]?.seq;
      hasMore = !!page.more;
      render();
    });
    function render() {
      const scroll = info.scrollTop;
      const first = snapshot[0]?.seq;
      extra = extra.filter(post=>post.seq<first && (!post.expiresAt || post.expiresAt>Date.now()));
      results.replaceChildren();
      if (tab === "skills" && canShare?.()) {
        const shareRow = node("div", "");
        shareRow.className = "room-share";
        for (const kind of ["skill","plugin"]) {
          const send = button(t("personalInbox." + kind), () => {
            if (version !== browsing || room !== current() || !canShare()) return status(t("personalInbox.unavailable"), true);
            info.open = false;
            share(kind);
          });
          send.prepend(icon(kind));
          send.setAttribute("aria-haspopup","dialog");
          shareRow.append(send);
        }
        shareRow.prepend(node("small",t("chat.preview.share")));
        results.append(shareRow);
      }
      append(snapshot);
      append(extra);
      if (hasMore && before) results.append(load);
      if (!results.childElementCount) results.append(node("small",t("chat.find.noResults")));
      info.scrollTop=scroll;
    }
    reconcile=()=>{
      if (version!==browsing || !info.open) return;
      const next=posts();
      if (next.length===snapshot.length && next.every((post,i)=>snapshot[i].seq===post.seq) &&
          !extra.some(post=>post.expiresAt && post.expiresAt<=Date.now())) return;
      if (extra.length && next.length) {
        extra = [...extra,...snapshot.filter(post=>post.seq<next[0].seq)];
      } else {
        before=next[0]?.seq;
        hasMore=!el("older").hidden;
      }
      snapshot=next;
      render();
    };
    render();
  }
  for (const tab of ["members","media","skills","links"]) {
    const entry = button("",() => showTab(tab));
    entry.dataset.tab = tab;
    tabs.append(entry);
  }
  const filter = el("member-filter");
  const hint = node("small", "");
  hint.setAttribute("role", "status");
  filter.after(hint);
  filter.oninput = () => {
    const query = fold(filter.value.trim());
    const needsPrefix = !!query && !query.startsWith("@");
    const term = query.slice(1);
    let found = false;
    for (const row of el("members").children) {
      row.hidden = needsPrefix || !fold(row.dataset.search ?? row.textContent).includes(term);
      if (!row.hidden) found = true;
    }
    hint.hidden = filter.hidden || !query || found;
    hint.textContent = hint.hidden ? "" : t(needsPrefix ? "personalInbox.searchHint" : "personalInbox.noMatches");
  };
  function confirm(title, label, submit, extra) {
    menu.className = "message-dialog message-delete";
    menu.removeAttribute("style");
    menu.setAttribute("aria-label",title);
    const body = node("div",""), buttons = node("div","");
    const ok = button(label, async () => {
      if (!ok.isConnected) return;
      close();
      await submit();
    });
    const cancel = button(t("common.cancel"),close);
    buttons.append(cancel,ok);
    body.append(node("strong",title),...(extra ? [extra] : []), buttons);
    menu.replaceChildren(body);
    cancel.focus();
  }
  function open() {
    if (!state || menu.open) return;
    const {room, detail, me} = state;
    const group = room.kind === "group", manager = group && (room.isOwner || room.admin);
    const endpoint = "rooms/"+room.id;
    const active = () => current() === room.id && state?.me.id === me.id;
    const change = async payload => {
      if (!active()) return;
      await api(endpoint+"/moderate",payload);
      if (active()) await refresh();
    };
    menu.className = "message-dialog room-menu";
    menu.setAttribute("aria-label", t("inbox.action.more"));
    const list = node("div","");
    list.className = "message-commands";
    const add = (key, glyph, run, danger=false) => {
      const b = button(t(key),async () => { if (active() && b.isConnected) await run(); });
      b.prepend(icon(glyph));
      if (danger) b.classList.add("error-text");
      list.append(b);
    };
    const go = (id, panel) => {
      showInfo();
      if (!panel || el(panel).hidden) el(id).click();
      if (panel) el(panel).scrollIntoView({block:"nearest"});
    };
    if (manager) add("personalInbox.edit","new",() => {
      showInfo();
      const edit=el("manage").querySelector("form input");
      edit.closest("details").open=true;
      edit.focus();
      edit.select();
    });
    add("personalInbox.roomInfo","info",showInfo);
    if (manager) add("personalInbox.inviteGroup","add",() => go("invite-person","invite"));
    if (group && !el("invite-bot").hidden) add("personalInbox.inviteBot","skill",() => go("invite-bot","invite-bot-panel"));
    if (group && !room.encrypted) add("personalInbox.bots","group",() => go("open-group-bots"));
    if (senders().length) add("personalInbox.sendAs","account",() => {
      const {wrapper,select}=inboxSelect();
      select.setAttribute("aria-label",t("personalInbox.sendAs"));
      for (const bot of senders()) select.add(new Option(botAddress(bot,senders()),bot.id));
      select.add(new Option(t("personalInbox.you"),""));
      confirm(t("personalInbox.sendAs"),t("trace.action.select"),()=>chooseSender(select.value),wrapper);
    });
    add(room.silenced ? "call.live.unmute" : "call.live.mute", room.silenced ? "unmute" : "mute",() => {
      close();
      return change({action:"silence",enabled:!room.silenced});
    });
    const download = node("a",t("personalInbox.exportHistory"));
    download.href="/api/"+endpoint+"/export";
    download.download="Chat.txt";
    download.prepend(icon("down"));
    download.onclick=()=>setTimeout(close,0);
    if (!room.encrypted) list.append(download);
    else add("personalInbox.exportHistory","down",async () => {
      close();
      const snapshot = [...posts()];
      let more = !el("older").hidden;
      while (active() && more && snapshot.length) {
        const page = await api(endpoint+"?before="+snapshot[0].seq);
        if (!active() || !page.posts.length) break;
        await decrypt(page.posts);
        snapshot.unshift(...page.posts);
        more = page.more;
      }
      if (!active()) return;
      const rows = snapshot.filter(p=>!p.expiresAt || p.expiresAt>Date.now()).map(p=>
        JSON.stringify({time:new Date(p.created),sender:p.author,message:p.body,verified:!!p.verified})+"\n");
      const url = URL.createObjectURL(new Blob(rows,{type:"text/plain"}));
      download.href=url;
      download.onclick=event=>saveOnAndroid(event,download.download,url);
      download.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    });
    if (manager) add("personalInbox.autoDelete","timer",() => {
      const {wrapper,select}=inboxSelect();
      select.setAttribute("aria-label",t("personalInbox.autoDelete"));
      for (const days of [1,7,30]) select.add(new Option(dayLabel(days),String(days)));
      select.value=String(state.detail.group.ttlDays ?? 30);
      confirm(t("personalInbox.autoDelete"),t("personalInbox.edit"),()=>change({action:"retention",days:Number(select.value)}),wrapper);
    });
    const through=detail.posts.at(-1)?.seq;
    if (through) add("personalInbox.clearMine","trash",() => confirm(t("personalInbox.clearMine"),t("common.delete"),
      ()=>change({action:"clearHistory",through})));
    if (!room.isOwner) add("personalInbox.leave","leave",() => confirm(state.room.title,t("personalInbox.leave"),()=>leave(room.id)),true);
    if (group && room.isOwner && detail.members.some(p=>p.id!==me.id && !p.twinOnly && !p.muted)) add("personalInbox.leave","leave",() => {
      const {wrapper,select}=inboxSelect();
      select.setAttribute("aria-label",t("personalInbox.transfer"));
      const rank = p => p.admin ? 2 : p.moderator ? 1 : 0;
      const candidates = state.detail.members.filter(p=>p.id!==me.id && !p.twinOnly && !p.muted)
        .sort((a,b)=>rank(b)-rank(a));
      for (const person of candidates) select.add(new Option(person.displayName||person.username||person.email,person.id));
      if (!candidates.length) return;
      confirm(t("personalInbox.transfer"),t("personalInbox.leave"),()=>change({action:"transferLeave",person:select.value}),wrapper);
    },true);
    if (room.isOwner) add("personalInbox.closeRoom","trash",() => { close(); el("room-close").click(); },true);
    menu.append(list);
    menu.showModal();
    more.setAttribute("aria-expanded","true");
    const bounds=more.getBoundingClientRect();
    menu.style.top=Math.min(bounds.bottom+4,innerHeight-menu.offsetHeight-8)+"px";
    menu.style.left=Math.min(innerWidth-menu.offsetWidth-8,Math.max(8,
      document.documentElement.dir === "rtl" ? bounds.left : bounds.right-menu.offsetWidth))+"px";
  }
  const dayLabel = days => new Intl.NumberFormat(language,{style:"unit",unit:"day",unitDisplay:"long"}).format(days);
  more.setAttribute("aria-haspopup","dialog");
  more.onclick=event=>{
    event.preventDefault();
    if (info.open) info.open=false;
    else open();
  };
  info.addEventListener("toggle",()=> {
    if (!info.open) browsing++;
    more.setAttribute("aria-label",t(info.open ? "common.close" : "inbox.action.more"));
    more.querySelector("use").setAttribute("href","/inbox-icons.svg#i-"+(info.open ? "close" : "more"));
  });
  return {
    reset() { close(); reconcile=undefined; state=null; filter.value=""; browsing++; results.replaceChildren(); },
    update(room,detail,me) {
      const group=room.kind==="group";
      const sameRoom = state?.room.id === room.id && state.me.id === me.id;
      const changed = !sameRoom || state.room.revision !== room.revision;
      const sameActions = sameRoom &&
        room.kind === state.room.kind && room.admin === state.room.admin &&
        room.isOwner === state.room.isOwner && room.silenced === state.room.silenced &&
        (!room.isOwner || (detail.members.length > 1) === (state.detail.members.length > 1));
      if (!sameActions || (changed && !menu.classList.contains("room-menu"))) close();
      state={room,detail,me};
      if (changed) { showTab("members"); }
      else reconcile?.();
      if (group) el("room-meta").textContent=t("personalInbox.memberCount",{count:detail.members.length+(detail.bots?.length || 0)});
      if (changed || el("info-title").textContent!==el("title").textContent) {
        const avatar=el("room-avatar").cloneNode(true);
        avatar.removeAttribute("id");
        el("info-avatar").replaceChildren(avatar);
        el("info-title").textContent=el("title").textContent;
      }
      el("info-count").textContent=el("room-meta").textContent;
      for (const tab of tabs.children) tab.textContent=t(tab.dataset.tab==="members" ? "room.panel.members" : tab.dataset.tab==="skills" ? "settings.section.skills" : "personalInbox."+tab.dataset.tab);
      more.setAttribute("aria-label",t(info.open ? "common.close" : "inbox.action.more"));
      filter.oninput();
      const retention=info.querySelector(".retention");
      retention.textContent=group && detail.group.ttlDays < 30 ? t("personalInbox.autoDelete")+" · "+dayLabel(detail.group.ttlDays) : t("personalInbox.retention");
    },
  };
}
