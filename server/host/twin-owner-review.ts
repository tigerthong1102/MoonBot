import type { ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

interface Port {
  on(event: "message", listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}
const type = "twin-owner-review";
export function ownerReviewer(port?: Port) {
  let pending: { id: string; finish: (ok: boolean) => void } | undefined;
  port?.on("message", ({ data }) => {
    const reply = data as { type?: string; id?: string; approved?: boolean } | null;
    if (pending && reply?.type === type && reply.id === pending.id) pending.finish(reply.approved === true);
  });
  return (payload: string, signal: AbortSignal): Promise<boolean> => {
    if (!port || pending || signal.aborted) return Promise.resolve(false);
    const id = randomUUID(), deadline = performance.now() + 120_000;
    return new Promise(resolve => {
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, 120_000);
      function finish(ok: boolean) {
        if (pending?.id !== id) return;
        pending = undefined;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        try { port?.postMessage({ type, id, cancel: true }); } catch { ok = false; }
        resolve(ok && !signal.aborted && performance.now() < deadline);
      }
      pending = { id, finish };
      signal.addEventListener("abort", cancel, { once: true });
      try { port.postMessage({ type, id, payload }); } catch { cancel(); }
    });
  };
}
export const desktopReview = ownerReviewer((process as NodeJS.Process & { parentPort?: Port }).parentPort);

export async function reviewed(res: ServerResponse, review: typeof desktopReview | undefined, request: object) {
  if (res.destroyed) return false;
  const controller = new AbortController();
  const close = () => controller.abort();
  res.once("close", close);
  try {
    return await (review ?? desktopReview)(JSON.stringify(request), controller.signal) && !controller.signal.aborted;
  } finally { res.removeListener("close", close); }
}
