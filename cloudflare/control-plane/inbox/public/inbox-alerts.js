// A session starts with a baseline. Refreshing history, deleting the last post or
// changing languages must never replay the conversation as new notifications.
export function messageAlerts({ el, t, open, name }) {
  const banner = el("message-alert");
  const toggle = el("message-alert-toggle");
  const setting = el("message-alert-setting");
  const desktop = new URLSearchParams(location.search).has("desktop");
  const supported = desktop || (!new URLSearchParams(location.search).has("mobile") && "Notification" in window);
  let owner, seen, timeout, displayed, target;
  const key = () => "startupbot-message-alerts:" + owner;
  function enabled() {
    try {
      if (desktop) return document.cookie.split("; ").includes("__Host-inbox-alerts=" + owner);
      return supported && Notification.permission === "granted" && localStorage.getItem(key()) !== "off";
    } catch { return false; }
  }
  function reset() {
    clearTimeout(timeout);
    banner.hidden = true;
    banner.textContent = "";
    target = null;
    displayed?.close();
    displayed = null;
  }
  function identify(id) {
    if (owner !== id) { reset(); owner = id; seen = null; }
    setting.hidden = !id || !supported;
    toggle.checked = !!id && enabled();
  }
  toggle.onchange = async () => {
    const id = owner;
    try {
      if (desktop) {
        document.cookie = "__Host-inbox-alerts=" + id + "; Path=/; Secure; SameSite=Strict; Max-Age=" + (toggle.checked ? 15552000 : 0);
        return;
      }
      if (toggle.checked && Notification.permission === "default") await Notification.requestPermission();
      if (owner !== id) return;
      localStorage.setItem(key(), toggle.checked && Notification.permission === "granted" ? "on" : "off");
    } finally {
      toggle.checked = enabled();
      if (!toggle.checked) reset();
    }
  };
  function update(rooms, current) {
    const previous = seen;
    seen = new Map();
    let next;
    for (const room of rooms) {
      const old = previous?.get(room.id);
      const seq = room.lastSeq || 0;
      seen.set(room.id, { seq: Math.max(seq, old?.seq || 0), intro: !!room.firstText });
      if (!previous || room.silenced || (room.id === current && !document.hidden && document.hasFocus())) continue;
      const invitation = room.state === "pending" && (!old || (room.firstText && !old.intro));
      if (invitation || (seq > (old?.seq || 0) && room.lastMine === 0)) {
        // A visible WKWebView can report no focus until the keyboard opens.
        if (!next || next.id === current) next = room;
      }
    }
    if (target && !rooms.some(r => r.id === target && !r.silenced)) reset();
    if (!next || (next.id === current && (desktop || !enabled()))) return;
    reset();
    const id = owner, room = next.id;
    target = room;
    const text = t(next.state === "pending" ? "personalInbox.invitation" : "chat.newMessagesAria");
    const show = () => {
      if (owner !== id || !seen?.has(room)) return;
      reset();
      window.focus();
      open(room);
    };
    if (room !== current) {
      banner.textContent = text + " · " + name(next);
      banner.onclick = show;
      banner.hidden = false;
      timeout = setTimeout(() => { banner.hidden = true; }, 7000);
    }
    if (desktop || (!document.hidden && document.hasFocus()) || !enabled()) return;
    try {
      displayed = new Notification("StartupBot", { body: text, tag: "startupbot-" + room });
      displayed.onclick = show;
    } catch { /* No Notification constructor in some web views. Keep the in-app alert. */ }
  }
  return { identify, update, enabled: () => !desktop && enabled(), selected: id => { if (target === id) reset(); } };
}
