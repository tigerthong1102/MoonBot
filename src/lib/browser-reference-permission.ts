import { serverFetch } from "./relay-server";

const channelName = "startupbot.reference-permission";

export async function readReferencePermission(signal?: AbortSignal) {
  const response = await serverFetch("/api/web/twin?references=1", { cache: "no-store", redirect: "error", signal });
  if (!response.ok) throw new Error("Reference permission unavailable");
  return (await response.json()).allowReferences === true;
}

function channel() {
  try { return new BroadcastChannel(channelName); } catch { return undefined; }
}

export function notifyReferencePermissionChange() {
  const sender = channel();
  try { sender?.postMessage(null); } finally { sender?.close(); }
}

export function watchReferencePermission(update: (allowed: boolean) => void) {
  let pending: AbortController | undefined;
  const refresh = () => {
    if (document.visibilityState === "hidden") return;
    pending?.abort();
    const request = new AbortController();
    pending = request;
    void readReferencePermission(request.signal).then(allowed => {
      if (!request.signal.aborted) update(allowed);
    }).catch(() => {});
  };
  const receiver = channel();
  receiver?.addEventListener("message", refresh);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    pending?.abort();
    receiver?.removeEventListener("message", refresh);
    receiver?.close();
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}
