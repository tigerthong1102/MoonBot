const scope = room => room.id + ":" + (room.afterSeq ?? 0);
const valid = (key, seq) => /^[a-zA-Z0-9_-]{1,64}:\d{1,16}$/.test(key) && Number.isSafeInteger(seq) && seq >= 0;

export function inboxReads(owner) {
  const key = "startupbot-inbox-reads:" + encodeURIComponent(owner);
  const prefix = key + ":";
  const marker = (id, seq) => prefix + id + ":" + seq;
  let cursors, active;

  function sync() {
    try {
      if (localStorage.getItem(key) !== "1") return;
      cursors ??= new Map();
      const saved = new Map();
      for (const name of Object.keys(localStorage)) {
        if (!name.startsWith(prefix)) continue;
        const end = name.lastIndexOf(":");
        const id = name.slice(prefix.length, end), seq = Number(name.slice(end + 1));
        if (!valid(id, seq) || (active && !active.has(id))) continue;
        const previous = saved.get(id);
        if (previous !== undefined) localStorage.removeItem(marker(id, Math.min(previous, seq)));
        saved.set(id, Math.max(previous ?? 0, seq));
      }
      for (const [id, seq] of saved) cursors.set(id, Math.max(seq, cursors.get(id) ?? 0));
    } catch { /* Storage may be unavailable in a private WebView. */ }
  }
  function advance(id, seq) {
    const previous = cursors.get(id);
    if (!valid(id, seq) || seq <= (previous ?? 0)) return false;
    cursors.set(id, seq);
    try {
      localStorage.setItem(marker(id, seq), "1");
      if (previous !== undefined) localStorage.removeItem(marker(id, previous));
    } catch { /* Keep the in-memory cursor. */ }
    return true;
  }

  function header() {
    sync();
    if (!cursors) return null;
    const value = JSON.stringify(Object.fromEntries(cursors));
    return value.length <= 16384 ? value : null;
  }
  return {
    header,
    changed: name => name?.startsWith(prefix),
    retain(rooms) {
      const joined = rooms.filter(room => room.state === "active");
      active = new Set(joined.map(scope));
      if (!cursors) sync();
      if (!cursors) {
        cursors = new Map();
        for (const room of joined) advance(scope(room), room.lastSeq);
        try { localStorage.setItem(key, "1"); } catch { /* Session only. */ }
        return;
      }
      for (const [id, seq] of cursors) if (!active.has(id)) {
        cursors.delete(id);
        try { localStorage.removeItem(marker(id, seq)); } catch { /* Session only. */ }
      }
    },
    count(room) {
      if (room.state !== "active" || !(room.lastSeq > (cursors?.get(scope(room)) ?? 0))) return 0;
      return Number.isSafeInteger(room.unreadCount) && room.unreadCount > 0 ? room.unreadCount : 0;
    },
    mark(room) {
      const id = scope(room);
      if (!cursors || room.state !== "active" || !active?.has(id) || room.lastSeq <= (cursors.get(id) ?? 0)) return false;
      sync();
      return advance(id, room.lastSeq);
    },
  };
}
