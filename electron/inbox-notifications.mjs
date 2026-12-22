const marker = "__Host-inbox-alerts";

export function watchMessageAlerts({ win, session, origin, isLocal, panelVisible, show, open }) {
  if (!origin) return;
  let timer, owner, baseline, notice, pending = false;
  function reset() {
    owner = baseline = null;
    notice?.close();
    notice = null;
  }
  const active = () => !win.isDestroyed() && isLocal(win);
  async function check() {
    if (!active()) return reset();
    const [choice] = await session.cookies.get({ url: origin, name: marker });
    if (!choice?.secure || !/^[a-z0-9_-]{1,128}$/i.test(choice.value)) return reset();
    const account = choice.value;
    if (owner !== account) { reset(); owner = account; }
    const response = await session.fetch(origin + "/api/rooms?alerts=1", {
      credentials: "include", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { "x-inbox-sender": account },
    });
    if (response.status === 401 || response.status === 403) return reset();
    if (!response.ok || !active() || owner !== account) return;
    const { alerts } = await response.json();
    if (!Array.isArray(alerts) || !active() || owner !== account) return;
    const seen = baseline;
    baseline = new Map();
    let next;
    for (const room of alerts) {
      if (!/^[a-f0-9-]{36}$/.test(room.id)) continue;
      const old = seen?.get(room.id);
      baseline.set(room.id, { seq: Math.max(old?.seq ?? 0, room.seq ?? 0), intro: room.intro });
      if (!seen || room.silent) continue;
      if ((room.pending && (!old || (room.intro && !old.intro))) ||
          (!room.mine && room.seq > (old?.seq ?? 0))) next ??= room;
    }
    if (!next || (win.isFocused() && panelVisible())) return;
    notice?.close();
    const room = next.id;
    notice = show(next.pending, () => {
      if (active() && owner === account && baseline?.has(room)) open(room);
    });
  }
  async function poll() {
    if (pending) return;
    pending = true;
    try { await check(); } catch { /* A transient outage should not replay old messages. */ }
    finally { pending = false; }
  }
  function changed(_event, cookie) {
    if (cookie.name !== marker) return;
    reset();
    void poll();
  }
  session.cookies.on("changed", changed);
  timer = setInterval(poll, 15000);
  timer.unref();
  win.once("closed", () => {
    clearInterval(timer);
    session.cookies.off("changed",changed);
    reset();
  });
  void poll();
  return poll;
}
