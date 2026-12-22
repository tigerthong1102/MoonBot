import { roomTime } from "./inbox-tools.js";

export function contactTarget(value) {
  const text = value.trim().replace(/^@(?=[^@]+@)/, "");
  if (/^@?(?:ai)?twin\.[a-z][a-z0-9_-]{2,29}$/i.test(text))
    return "@AITwin." + text.slice(text.indexOf(".")+1).toLowerCase();
  return /^[a-z][a-z0-9_-]{2,29}$/i.test(text) ? "@" + text : text;
}

export function messageSearch({ api, button, node, icon, t, openContact, openGroup, openPost, roomName, hidePreview }) {
  let active;
  function clear() {
    active?.request?.abort();
    clearTimeout(active?.timer);
    clearTimeout(active?.directory);
    clearTimeout(active?.expiry);
    active = undefined;
  }
  function render(account, rooms, value, language) {
    const query = value.trim();
    if (!query || !account) { clear(); return []; }
    const allowed = rooms.filter(r => r.state === "active");
    const key = JSON.stringify([account.id, account.username, query, language, rooms.map(r =>
      [r.id, r.state, roomName(r), r.afterSeq, r.historyRevision, r.lastSeq, hidePreview(r)])]);
    if (active?.key === key) return active.rows;
    clear();
    const rows = [];
    const state = { key, rows };
    active = state;
    const target = contactTarget(query);
    const known = rooms.some(room => room.kind === "direct" && roomName(room).toLowerCase() === target.toLowerCase());
    const self = [account.email?.toLowerCase(), "@aitwin." + account.username?.toLowerCase(), "@" + (account.username ?? "").toLowerCase()].includes(target.toLowerCase());
    if (!known && !self && (target.startsWith("@AITwin.") || /^@[a-z][a-z0-9_-]{2,29}$/i.test(target) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target))) {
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
    if (openGroup && query.length >= 2 && query.length <= 80 && !query.includes("@")) {
      const directory = node("section", "");
      directory.hidden = true;
      directory.className = "post-results";
      rows.push(directory);
      state.directory = setTimeout(async () => {
        try {
          const { groups } = await api("groups?search=" + encodeURIComponent(query));
          if (state !== active || !groups?.length) return;
          directory.append(node("strong", t("personalInbox.publicGroup")));
          for (const group of groups) {
            directory.append(button(group.title + " · " + group.members, () => {
              if (active === state) return openGroup(group.token);
            }));
          }
          directory.hidden = false;
        } catch { /* Local matches remain available offline. */ }
      }, 320);
    }
    if (!allowed.length || query.length > 128) return rows;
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
      if (contact && !query.includes("@")) contact.hidden = hits.size > 0;
      const empty = !hits.size && !results.querySelector("button");
      results.hidden = empty && Boolean(contact || known);
      notice.textContent = empty && !results.hidden ? t("chat.find.noResults") : "";
    }
    async function fetchPage(before) {
      notice.textContent = t("chat.find.searching");
      state.request = new AbortController();
      try {
        const page = await api("rooms/search", { query, before }, state.request.signal);
        if (active !== state) return;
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
          head.append(node("strong", roomName(room)), node("time", roomTime(new Date(hit.created), language)));
          text.append(head);
          if (!hidePreview(room)) text.append(node("small", hit.snippet));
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
