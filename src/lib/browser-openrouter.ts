import { serverFetch } from "./relay-server";

export async function requestOpenRouter(signal: AbortSignal, link: (url: string) => void) {
  const popup = window.open("about:blank", "_blank");
  if (popup) popup.opener = null;
  let channel: BroadcastChannel | undefined;
  try {
    const response = await serverFetch("/api/web/openrouter/start", { method: "POST", signal });
    if (!response.ok) throw Error();
    const { state, url } = await response.json();
    if (signal.aborted || !/^[a-zA-Z0-9_-]{43}$/.test(state) || !url.startsWith("https://openrouter.ai/auth?")) throw Error();
    const receiver = new BroadcastChannel("startupbot.openrouter." + state);
    channel = receiver;
    return await new Promise<{ state: string; code: string }>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(Error()), { once: true });
      receiver.onmessage = ({ data }) => {
        if (data?.state !== state) return;
        receiver.postMessage("received");
        if (!data.code || typeof data.code !== "string") reject(Error());
        else resolve({ state, code: data.code });
      };
      if (popup) popup.location.replace(url);
      else link(url);
    });
  } finally {
    channel?.close();
    popup?.close();
  }
}
