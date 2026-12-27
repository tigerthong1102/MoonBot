import { BrowserWindow, session } from "electron";
import { randomUUID } from "node:crypto";
import { accountIssuer } from "./account-sign-in.mjs";

const page = accountIssuer + "/account/mobile-check";

// A disposable background window hosts only the issuer's Invisible widget.
// It receives no preload, email, device grant, password or account cookies.
export function humanCheck(parent, signal, title) {
  signal.throwIfAborted();
  const isolated = session.fromPartition("account-check-" + randomUUID());
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents,_permission,answer) => answer(false));
  isolated.on("will-download", event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((details, done) => {
    const allowed = details.resourceType === "mainFrame" ? details.url === page :
      details.url.startsWith("https://challenges.cloudflare.com/") ||
      ["about:blank","about:srcdoc"].includes(details.url);
    done({cancel:!allowed});
  });
  const child = new BrowserWindow({
    parent,show:false,focusable:false,skipTaskbar:true,title,autoHideMenuBar:true,
    webPreferences:{session:isolated,backgroundThrottling:false,sandbox:true, contextIsolation:true, nodeIntegration:false, devTools:false},
  });
  const contents = child.webContents;
  contents.setWindowOpenHandler(() => ({action:"deny"}));
  contents.on("will-navigate",event => event.preventDefault());
  contents.on("will-redirect",event => event.preventDefault());
  return new Promise((resolve,reject) => {
    let done = false, timer;
    const cancel = () => finish();
    const expiry = setTimeout(cancel,25000);
    function finish(proof) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(expiry);
      signal.removeEventListener("abort",cancel);
      if (!child.isDestroyed()) child.destroy();
      void isolated.clearStorageData().catch(()=>{});
      if (proof) resolve(proof);
      else reject(Error("verification"));
    }
    async function read() {
      if (done) return;
      try {
        if (contents.getURL() !== page) return cancel();
        const proof = await contents.executeJavaScript("window.accountCheckFailed ? false : (window.accountCheck || '')");
        if (done || contents.getURL() !== page) return cancel();
        if (typeof proof !== "string" || (proof && !/^[!-~]{1,2048}$/.test(proof))) return cancel();
        if (proof) return finish(proof);
        timer = setTimeout(read,500);
      } catch { cancel(); }
    }
    signal.addEventListener("abort",cancel,{once:true});
    child.once("closed",cancel);
    contents.once("render-process-gone",cancel);
    contents.on("page-title-updated",event => event.preventDefault());
    child.loadURL(page).then(read,cancel);
  });
}
