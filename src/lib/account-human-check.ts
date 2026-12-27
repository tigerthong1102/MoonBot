const issuer = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev";

// Only the verification widget lives in this frame. Never post credentials,
// grants, or page state to it. An unrelated frame cannot complete the check.
export function checkHuman(host: HTMLElement, signal: AbortSignal, title: string): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const frame = document.createElement("iframe");
    frame.title = title;
    frame.src = issuer + "/account/web-check";
    frame.referrerPolicy = "no-referrer";
    frame.hidden = true;
    frame.tabIndex = -1;
    const timer = setTimeout(stop, 25_000);
    function remove() {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      window.removeEventListener("message", receive);
      frame.remove();
    }
    function stop() { remove(); reject(new Error("verification")); }
    function receive(event: MessageEvent) {
      if (!frame.contentWindow || event.source !== frame.contentWindow || event.origin !== issuer) return;
      if (event.data?.accountCheckFailed === true) return stop();
      const proof = event.data?.accountCheck;
      if (typeof proof !== "string" || !/^[!-~]{1,2048}$/.test(proof)) return;
      remove();
      resolve(proof);
    }
    signal.addEventListener("abort", stop, { once: true });
    window.addEventListener("message", receive);
    frame.onerror = stop;
    host.replaceChildren(frame);
  });
}
