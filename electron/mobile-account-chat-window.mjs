import { randomUUID } from "node:crypto";
import { BrowserWindow, session } from "electron";
import { companionAccountCleanupPending, storedAccount } from "./companion-account-documents.mjs";

const cookieName = "__Host-startupbot-mobile";

export function createMobileAccountChatWindow(environment, unavailable) {
  const configured = environment.STARTUPBOT_ACCOUNT_CHAT_ORIGIN;
  if (!configured) return { sync() {} };
  const url = new URL(configured);
  const mode = environment.STARTUPBOT_ACCOUNT_CHAT_SIGN_IN ?? "desktop";
  if (mode !== "desktop" && mode !== "email") throw Error("Unknown account chat sign-in mode");
  if (url.protocol !== "https:" || url.origin !== configured ||
      (mode === "desktop" && url.origin !== environment.OMB_CONTROL_PLANE_URL))
    throw Error("Account chat requires the configured HTTPS account service");
  let current;
  function stop(entry) {
    clearTimeout(entry.timer);
    if (!entry.window.isDestroyed()) entry.window.destroy();
    void entry.partition.clearStorageData().catch(() => {});
  }
  async function display(entry) {
    if (current !== entry || entry.window.isDestroyed() || entry.loaded) return;
    const page = new URL("/mobile", url);
    if (entry.language) page.searchParams.set("lang", entry.language);
    await entry.window.loadURL(page.href);
    if (current !== entry || entry.window.isDestroyed()) return;
    entry.loaded = true;
  }
  async function signIn(entry) {
    try {
      // A standalone gateway may have no desktop identity provider. Never
      // forward desktop credentials or silently fall back to another service.
      if (mode === "email") {
        const probe = await fetch(url.origin + "/mobile/account-chat", {
          credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000),
        });
        if (!probe.ok || (await probe.json()).environmentId !== "startupbot-mobile:" + url.origin)
          throw Error("Standalone account chat unavailable");
        return await display(entry);
      }
      if (!entry.account) return await display(entry);
      const response = await fetch(url.origin + "/mobile/login", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
        headers: { origin: url.origin, authorization: "Bearer " + entry.account.accountToken, "content-type": "application/json" },
        body: JSON.stringify({ client: "desktop-account", account: entry.account.userId, email: entry.account.email }),
      });
      if (response.status === 401 || response.status === 403) return await display(entry);
      if (!response.ok) throw Error("Account service unavailable");
      const cookie = response.headers.getSetCookie().find(line => line.startsWith(cookieName + "="));
      const handle = cookie?.split(";", 1)[0].slice(cookieName.length + 1);
      if (!handle || !/^[A-Za-z0-9_-]{43}$/.test(handle)) throw Error("Account session unavailable");
      if (current !== entry || entry.window.isDestroyed()) return;
      await entry.partition.cookies.set({ url:url.origin, name:cookieName, value:handle, path:"/", secure:true, httpOnly:true, sameSite:"strict" });
      if (current !== entry || entry.window.isDestroyed()) return;
      await display(entry);
      if (current !== entry || entry.window.isDestroyed()) return;
      entry.timer = setTimeout(() => void signIn(entry), 7 * 3600_000);
    } catch {
      if (current === entry && !entry.window.isDestroyed()) {
        if (!entry.loaded) { current = undefined; stop(entry); unavailable(); return; }
        entry.timer = setTimeout(() => void signIn(entry), 20000);
      }
    }
  }
  function selected(credentials) {
    const stored = !companionAccountCleanupPending(credentials) && storedAccount(credentials);
    return stored?.accountToken ? stored : null;
  }
  function sync(credentials) {
    if (!current) return;
    const account = selected(credentials);
    if (account?.userId === current.account?.userId && account?.accountToken === current.account?.accountToken) return;
    const previous = current;
    current = undefined;
    stop(previous);
  }
  function open(credentials, language) {
    sync(credentials);
    if (current && !current.window.isDestroyed()) {
      current.window.show(); current.window.focus();
      return;
    }
    const account = selected(credentials);
    const partition = session.fromPartition("account-chat-" + randomUUID());
    partition.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    partition.setPermissionCheckHandler(() => false);
    if (mode === "email") partition.on("will-download", event => event.preventDefault());
    const window = new BrowserWindow({ width: 920, height: 760, show:false, title:"StartupBot",
      webPreferences:{session:partition,sandbox:true,contextIsolation:true,nodeIntegration:false} });
    const entry = { account, language, partition, window, timer:undefined, loaded:false };
    current = entry;
    window.webContents.setWindowOpenHandler(() => ({ action:"deny" }));
    const restrict = (event, target) => { if (new URL(target).origin !== url.origin) event.preventDefault(); };
    window.webContents.on("will-navigate", restrict);
    window.webContents.on("will-redirect", restrict);
    window.on("closed", () => { if (current === entry) current = undefined; clearTimeout(entry.timer); void partition.clearStorageData().catch(() => {}); });
    window.show();
    void signIn(entry);
  }
  return { sync, open };
}
