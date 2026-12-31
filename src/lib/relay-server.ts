// Modified for StartupBot.
// The page's way to its own server's `/api` routes: through MausBot Relay while it holds a relay pairing (a phone
// browser away from home, src/lib/e2e/relay-link.ts), as a plain same-origin request otherwise.
// It imports nothing: server code type-checks src/lib/composer-attachments.ts, whose uploads come through here, and
// must not take in the browser's relay crypto (e2e/) or the live events store with it.

/** What this file uses of a RelayLink (src/lib/e2e/relay-link.ts). */
export interface ServerLink {
  fetch(path: string, request?: { method?: string; headers?: Headers | Record<string, string>; body?: Uint8Array | null; signal?: AbortSignal }): Promise<Response>;
  close(): void;
}

/** An EventSource as the live events transport uses it (src/lib/live-events.ts): the browser's own, or one through
 * the relay link. */
export interface LiveEventSourceLike {
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: string; lastEventId?: string }) => void) | null;
  close: () => void;
}

let link: ServerLink | null = null;

/** Sends this page's `/api` requests and live events through `next` from now on; null goes back to plain requests. A link
 * that is replaced is closed. */
export function setRelayLink(next: ServerLink | null): void {
  if (link === next) return;
  link?.close();
  link = next;
}

export function relayLink(): ServerLink | null {
  return link;
}

/** The server's own routes: `/api`, and the environment descriptor that says what this server is. */
const API = /^\/(?:api(?:[/?#]|$)|\.well-known\/openmausbot\/environment(?:[?#]|$))/;

/** `path` as a request to this page's own server routes (API): a root path, or an absolute URL on this page's origin
 * (some links are built from `location`); null for anything else. */
function ownApiPath(path: string): string | null {
  if (API.test(path)) return path;
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
  if (!origin) return null;
  // Parsed, so the same origin written another way (an explicit default port, upper case) still counts.
  let url: URL;
  try {
    url = new URL(path);
  } catch {
    return null;
  }
  return url.origin === origin && API.test(url.pathname) ? url.pathname + url.search : null;
}

const signInLock = "startupbot.web.sign-in";

async function signInWithoutLocks(send: () => Promise<Response>): Promise<Response> {
  const busy = () => Response.json({ error: "Workspace changed" }, {
    status: 409, headers: { "x-startupbot-workspace-changed": "1" },
  });
  const ticket = (Date.now() + 35000) + ":" + Math.random();
  let storage: Storage;
  try {
    storage = globalThis.localStorage;
    if (!storage) return send();
    if (Number(storage.getItem(signInLock)?.split(":")[0]) > Date.now()) return busy();
    storage.setItem(signInLock, ticket);
    if (storage.getItem(signInLock) !== ticket) return busy();
  } catch {
    return send();
  }
  try {
    return await send();
  } finally {
    try {
      if (storage.getItem(signInLock) === ticket) storage.removeItem(signInLock);
    } catch { /* The marker expires if storage was disabled during sign-in. */ }
  }
}

let guest = false;
export function enterGuestMode() { guest = true; }
let browserSession: string | undefined;
let readingBrowserSession: Promise<Response> | undefined;
let storageOwner: string | undefined;
export function browserStorageOwner() { return storageOwner; }

// The cached binding alone cannot authorize opening note bodies after a tab
// resumes. A response belongs only to the session which started the read.
export async function confirmedBrowserStorageOwner() {
  const id=browserSession, owner=storageOwner;
  if (!id || !owner) return;
  const response=await serverFetch("/api/auth/session", {
    credentials:"same-origin", cache:"no-store", redirect:"error", signal:AbortSignal.timeout(10_000),
  });
  if (!response.ok) return;
  const session: unknown = await response.json();
  if (!session || typeof session !== "object" ||
      !("kind" in session) || session.kind !== "session" ||
      !("id" in session) || session.id !== id ||
      !("environmentId" in session) || session.environmentId !== owner ||
      !("expiresAt" in session) || typeof session.expiresAt !== "number" ||
      !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) return;
  if (id === browserSession && owner === storageOwner) return owner;
}

export function bindBrowserSession(id: string, owner?: string) { browserSession = id; storageOwner = owner; }

/** `fetch` for a path on this page's own server. Over the relay, `keepalive` does not apply: the link lives in this page
 * and ends with it. */
export async function serverFetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
  return routeRequest(input, init, false);
}

// The device poll just succeeded. Probe only this cookie on this origin, without
// exposing an account to background guest reads while approval is pending.
export function fetchApprovedBrowserSession(): Promise<Response> {
  return routeRequest("/api/auth/session", { credentials: "same-origin", cache: "no-store", redirect: "error" }, true);
}

async function routeRequest(input: string | Request | URL, init: RequestInit | undefined, approved: boolean): Promise<Response> {
  const current = link;
  if (current || browserSession || guest) {
    const path = ownApiPath(typeof Request !== "undefined" && input instanceof Request ? input.url : String(input));
    // Desktop credentials and send consent must never travel over a relay or a browser session.
    if (path && /^\/api\/zalo-(?:official|personal|oa)\//.test(new URL(path, "http://relay.invalid").pathname)) {
      throw new Error("This Zalo action requires the local desktop.");
    }
  }
  // Public preview uses no account cookies or session header, even on /connect.
  if (!current && input === "/api/web/featured-model" && init?.credentials === "omit" && (init.method ?? "GET") === "GET") {
    return fetch(input, init);
  }
  const location = (globalThis as {location?: {origin:string;replace(path:string):void}}).location;
  if (location && guest) {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    if (url.origin === location.origin && url.pathname === "/api/auth/session" && !browserSession && !approved) {
      return Response.json({ error: "Signed out" }, { status: 401 });
    }
    const invitation = browserSession && url.pathname === "/api/web/friend-invites" &&
      ["GET", "POST"].includes(init?.method ?? (input instanceof Request ? input.method : "GET"));
    // A signed-in /connect page has an account before it has an AI provider.
    // Permit only its appearance operations, not general discovery in guest mode.
    let appearance = false;
    if (browserSession && input === "/api/web/discovery" && init?.method === "POST" && typeof init.body === "string") {
      try {
        const action = JSON.parse(init.body)?.action;
        appearance = action === "appearance.read" || action === "appearance.save";
      } catch { /* malformed requests stay blocked */ }
    }
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const paidChat = !current && url.origin === location.origin && url.pathname === "/api/web/startupbot-plan" &&
      !url.search && (method === "GET" || (method === "POST" && !!browserSession));
    if (url.origin === location.origin && url.pathname.startsWith("/api/") && !paidChat && !invitation && !appearance &&
        !["/api/web/whats-new", "/api/web/openrouter/start", "/api/web/temporary", "/api/web/start", "/api/web/poll", "/api/web/approve", "/api/web/provider", "/api/auth/session", "/api/auth/logout", "/api/brand"].includes(url.pathname)) {
      return Response.json({ error: "Sign in to continue" }, { status: 428 });
    }
  }
  if (location && browserSession) {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    if (url.origin === location.origin && url.pathname.startsWith("/api/")) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set("x-startupbot-session", browserSession);
      if (url.pathname === "/api/auth/session" && !init?.signal && !init?.cache) {
        readingBrowserSession ??= fetch(input, { ...init, headers }).finally(() => { readingBrowserSession = undefined; });
        return (await readingBrowserSession).clone();
      }
      const response = await fetch(input, { ...init, headers });
      if (response.status === 401 && response.headers.has("x-session-ended")) location.replace("/");
      return response;
    }
  }
  // A tab can start a provider connection before another tab has received its email challenge cookie.
  if (!current && init?.method === "POST" &&
      (input === "/api/web/temporary" || input === "/api/web/start" || input === "/api/web/poll")) {
    const timeout = AbortSignal.timeout(30000);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const send = () => fetch(input, { ...init, signal });
    if (typeof globalThis.navigator?.locks?.request === "function") {
      return navigator.locks.request(signInLock, { signal }, send);
    }
    return signInWithoutLocks(send);
  }
  const original = typeof Request !== "undefined" && input instanceof Request ? input : null;
  const own = current ? ownApiPath(original?.url ?? String(input)) : null;
  // Called as the caller called it: with no options when it gave none.
  if (!current || own === null) return init ? fetch(input, init) : fetch(input);
  // A Request turns any body fetch takes (FormData, Blob, URLSearchParams…) into bytes and gives it its content type.
  const request = new Request(original ?? new URL(own, "http://relay.invalid"), { ...init, signal: undefined });
  const body = request.method === "GET" || request.method === "HEAD" ? null : new Uint8Array(await request.arrayBuffer());
  // The normalized target: spaces and other unsafe characters encoded, any fragment left out.
  const { pathname, search } = new URL(request.url);
  return current.fetch(pathname + search, { method: request.method, headers: request.headers, body, signal: init?.signal ?? original?.signal ?? undefined });
}

/** An EventSource on `url` through `current`, as the live events transport uses it (src/lib/live-events.ts): `onerror`
 * once, when the stream can't open or ends, and the caller reconnects. Like EventSource, only unnamed and `message`
 * events reach `onmessage`. */
export function relayEventSource(current: ServerLink, url: string): LiveEventSourceLike {
  const stop = new AbortController();
  const source: LiveEventSourceLike = { onopen: null, onerror: null, onmessage: null, close: () => stop.abort() };
  void (async () => {
    try {
      const reply = await current.fetch(url, { headers: { accept: "text/event-stream" }, signal: stop.signal });
      if (!reply.ok || !reply.body || !/^text\/event-stream\b/i.test(reply.headers.get("content-type") ?? "")) {
        await reply.body?.cancel().catch(() => {});
        throw new Error(`live events refused (${reply.status})`);
      }
      if (stop.signal.aborted) return;
      source.onopen?.();
      await readEvents(reply.body, stop.signal, (data, lastEventId) => source.onmessage?.({ data, lastEventId }));
    } catch {
      // Reported below, as the end of the stream.
    }
    if (!stop.signal.aborted) source.onerror?.();
  })();
  return source;
}

/** The text/event-stream format (HTML Living Standard, "Interpreting an event stream"). */
async function readEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal, dispatch: (data: string, lastEventId: string) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  // A chunk that ended in CR has ended that line already; an LF that starts the next chunk belongs to the same CRLF.
  let skipLF = false;
  let data: string[] = [];
  let type = "";
  let lastEventId = "";
  const line = (text: string) => {
    if (text === "") {
      if (data.length && (type === "" || type === "message")) dispatch(data.join("\n"), lastEventId);
      data = [];
      type = "";
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon < 0 ? text : text.slice(0, colon);
    const value = colon < 0 ? "" : text.slice(text[colon + 1] === " " ? colon + 2 : colon + 1);
    if (field === "data") data.push(value);
    else if (field === "event") type = value;
    else if (field === "id" && !value.includes("\0")) lastEventId = value;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) return;
      let text = decoder.decode(value, { stream: true });
      if (skipLF && text.startsWith("\n")) {
        text = text.slice(1);
        skipLF = false;
      }
      if (text) skipLF = text.endsWith("\r");
      pending += text;
      const parts = pending.split(/\r\n|\r|\n/);
      pending = parts.pop()!;
      for (const part of parts) {
        line(part);
        if (signal.aborted) return;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
