import { addresses, contactSuggestions, excerpt } from "./inbox-suggestions.js";
import { deviceCalendar, roomTime } from "./inbox-tools.js";

export function contactTarget(value) {
  const text = value.trim().replace(/^@(?=[^@]+@)/, "");
  if (/^@?(?:ai)?twin\.[a-z][a-z0-9_-]{2,29}$/i.test(text))
    return "@AITwin." + text.slice(text.indexOf(".")+1).toLowerCase();
  return /^[a-z][a-z0-9_-]{2,29}$/i.test(text) ? "@" + text : text;
}

export function messageSearch(options) {
  const { api, button, node, icon, t, openContact, openGroup, openPost, roomName, hidePreview } = options;
  const suggestions = contactSuggestions(options);
  let active;
  function clear(keepRoster = false) {
    if (!keepRoster) suggestions.clear();
    clearTimeout(active?.contacts);
    active?.publicRequest?.abort();
    active?.request?.abort();
    clearTimeout(active?.timer);
    clearTimeout(active?.directory);
    clearTimeout(active?.expiry);
    active = undefined;
  }
  function render(account, rooms, value, language, scope = "all", localMatches = 0) {
    const query = value.trim();
    if (!query || !account) { clear(); return []; }
    const allowed = rooms.filter(r => r.state === "active");
    const roster = JSON.stringify([account.id,allowed.filter(r=>r.kind==="group").map(r=>[r.id,r.revision,r.afterSeq])]);
    const key = JSON.stringify([roster, account.username, query, language, scope, localMatches, rooms.map(r =>
      [r.id, r.state, r.chatHandle, roomName(r), r.afterSeq, r.historyRevision, r.lastSeq, hidePreview(r)])]);
    if (active?.key === key) return active.rows;
    const people = query.startsWith("@");
    clear(people);
    const rows = [];
    const state = { key, rows };
    active = state;
    const target = contactTarget(query);
    const known = rooms.some(room => room.kind === "direct" && addresses(room,roomName(room)).some(s=>s.toLowerCase()===target.toLowerCase()));
    const self = [account.email?.toLowerCase(), "@aitwin." + account.username?.toLowerCase(), "@" + (account.username ?? "").toLowerCase()].includes(target.toLowerCase());
    const direct = target.startsWith("@AITwin.") ? scope !== "people" : scope !== "bots";
    if (people && direct && !known && !self && (/^@AITwin\.[a-z][a-z0-9_-]{2,29}$/i.test(target) || /^@[a-z][a-z0-9_-]{2,29}$/i.test(target) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target))) {
      const start = button(t("personalInbox.newConversation"), () => {
        if (active === state) openContact(target);
      });
      const caption = node("span", "");
      caption.className = "room-name";
      caption.append(node("strong", t("personalInbox.newConversation")), node("small", target));
      start.classList.add("search-contact");
      start.replaceChildren(icon("new"), caption);
      rows.push(start);
    }
    const contact = rows[0];
    if (people) {
      const panel = suggestions.render(state,()=>active===state,roster,allowed,query,scope,contact,localMatches);
      if (panel.textContent || allowed.some(r=>r.kind==="group")) rows.unshift(panel);
      return rows;
    }
    let hasPublicGroups = false, emptyMessages;
    if (openGroup && (scope==="all" || scope==="groups") && query.length >= 2 && query.length <= 80 && !query.includes("@")) {
      const directory = node("section", "");
      const alone = !localMatches && (scope==="groups" || !allowed.length);
      directory.hidden = !alone;
      if (alone) directory.append(node("small", t("chat.find.searching")));
      directory.className = "post-results";
      rows.push(directory);
      state.directory = setTimeout(async () => {
        try {
          state.publicRequest = new AbortController();
          const { groups } = await api("groups", { search: query }, state.publicRequest.signal);
          if (state !== active) return;
          directory.replaceChildren();
          if (!groups?.length) {
            if (alone) directory.append(node("small", t("personalInbox.noMatches")));
            return;
          }
          hasPublicGroups = true;
          if (emptyMessages) emptyMessages.hidden = true;
          directory.append(node("strong", t("personalInbox.publicGroups")));
          for (const group of groups) {
            const row = button(group.title, () => {
              if (active === state) return openGroup(group.token);
            });
            const text = node("span", "");
            text.className = "room-name";
            text.append(node("strong", group.title), node("small", t("personalInbox.memberCount", { count: group.members })));
            row.replaceChildren(icon("group"), text);
            directory.append(row);
          }
          directory.hidden = false;
        } catch {
          if (state === active && alone) directory.replaceChildren(node("small",t("chat.find.failed")));
        }
      }, 320);
    }
    if (scope === "groups" && !localMatches && !rows.length) rows.push(node("p",t("personalInbox.noMatches")));
    if (scope !== "messages" && scope !== "all") return rows;
    if (!allowed.length || query.length > 128) {
      if (!localMatches && !rows.length) rows.push(node("p",t("personalInbox.noMatches")));
      return rows;
    }
    const results = node("section", "");
    results.className = "post-results";
    const heading = node("strong", t("personalInbox.messages"));
    const notice = node("small", t("chat.find.searching"));
    notice.setAttribute("role", "status");
    results.append(heading, notice);
    rows.push(results);
    const byId = new Map(allowed.map(r => [r.id, r]));
    const hits = new Map();
    function expire() {
      if (active !== state) return;
      let next = Infinity;
      for (const [row, end] of hits) {
        if (end <= Date.now()) { row.remove(); hits.delete(row); }
        else next = Math.min(next, end);
      }
      if (Number.isFinite(next)) state.expiry = setTimeout(expire, Math.min(next - Date.now(), 2_147_483_647));

      const empty = !hits.size && !results.querySelector("button");
      emptyMessages = empty ? results : undefined;
      results.hidden = empty && scope === "all" && (!!localMatches || hasPublicGroups);
      notice.textContent = empty && !results.hidden ? t("chat.find.noResults") : "";
    }
    async function fetchPage(before) {
      notice.textContent = t("chat.find.searching");
      state.request = new AbortController();
      try {
        const page = await api("rooms/search", { query, before }, state.request.signal);
        if (active !== state) return;
        const localCalendar = deviceCalendar();
        for (const hit of page.hits) {
          const room = byId.get(hit.room);
          if (!room) continue;
          const row = button(roomName(room), () => {
            if (active === state) return openPost(room.id, hit.seq, query);
          });
          row.dataset.match = String(hit.seq);
          const text = node("span", ""), head = node("span", "");
          text.className = "room-name";
          head.className = "room-line";
          const created = new Date(hit.created);
          const time = node("time", roomTime(created, language, localCalendar, !!document.documentElement.dataset.inboxMobile));
          time.dateTime = created.toISOString();
          head.append(node("strong", roomName(room)), time);
          text.append(head);
          if (!hidePreview(room)) {
            const preview = node("small","");
            excerpt(preview,hit.snippet,query.normalize().toLocaleLowerCase(language),language);
            text.append(preview);
          }
          row.replaceChildren(icon("search"), text);
          hits.set(row, Math.min(hit.expiresAt ?? Infinity, hit.created + 30 * 86400_000));
          notice.before(row);
        }
        clearTimeout(state.expiry);
        const cursor = page.nextBefore ?? page.hits.at(-1)?.seq;
        if (page.more && cursor) pageButton(t("personalInbox.older"), cursor);
        expire();
      } catch {
        if (active !== state) return;
        notice.textContent = t("chat.find.failed");
        results.hidden = false;
        pageButton(t("chat.retry"), before);
      }
    }
    function pageButton(label, before) {
      const more = button(label, () => {
        if (active !== state) return;
        more.remove();
        return fetchPage(before);
      });
      results.append(more);
    }
    state.timer = setTimeout(() => fetchPage(), 320);
    return rows;
  }
  return { render, clear };
}
