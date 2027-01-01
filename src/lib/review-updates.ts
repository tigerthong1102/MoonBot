const channel = "startupbot-workspace-review-changed";

function connect() {
  try { return new BroadcastChannel(channel); } catch { return undefined; }
}

// BroadcastChannel excludes the sender, not the whole document. Share one
// channel here so a save doesn't also arrive as a change from another tab.
let peer: BroadcastChannel | undefined;
let observers = 0;

export function notifyReviewSaved(sameWindow = false) {
  if (sameWindow) window.dispatchEvent(new Event(channel));
  const sender = peer ?? connect();
  // Only a change hint crosses tabs. Each reader must use its own authenticated session.
  try { sender?.postMessage(null); } catch { /* Manual refresh remains available. */ }
  finally { if (sender !== peer) sender?.close(); }
}

export function observeReview(refresh: () => void) {
  observers++;
  peer ??= connect();
  if (peer) peer.onmessage = event => {
    if (event.data === null) window.dispatchEvent(new Event(channel));
  };
  const visible = () => { if (!document.hidden) refresh(); };
  window.addEventListener(channel, visible);
  window.addEventListener("focus", visible);
  document.addEventListener("visibilitychange", visible);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    if (--observers === 0) { peer?.close(); peer = undefined; }
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("focus", visible);
    window.removeEventListener(channel, visible);
  };
}
