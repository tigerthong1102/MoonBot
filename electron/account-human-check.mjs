import { app, BrowserWindow, session } from "electron";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { accountIssuer } from "./account-sign-in.mjs";

const page = accountIssuer + "/account/mobile-check";

// A disposable background window hosts only the issuer's Invisible widget.
// It receives no preload, email, device grant, password or account cookies.
export function humanCheck(parent, signal, title) {
  signal.throwIfAborted();
  if (process.platform === "darwin" && app.isPackaged) return macAccountCheck(parent, signal);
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

// The signed helper's only output is a single short-lived proof. Keep it on
// a private pipe and never include the child error or stream data in logs.
export function macAccountCheck(parent, signal) {
  signal.throwIfAborted();
  const binary = join(process.resourcesPath, "..", "Helpers", "StartupBotAccountCheck");
  if (parent?.isDestroyed()) return Promise.reject(Error("verification"));
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [], {
      stdio: ["ignore", "pipe", "ignore"], timeout: 28_000,
      env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, PATH: "/usr/bin:/bin" },
    });
    let proof = "", finished = false;
    function finish(success) {
      if (finished) return;
      finished = true;
      parent?.removeListener("closed", cancel);
      signal.removeEventListener("abort", cancel);
      if (success && proof && !signal.aborted) resolve(proof);
      else reject(Error("verification"));
      proof = "";
    }
    function cancel() {
      if (finished) return;
      finish(false);
      child.kill();
    }
    child.on("error", () => finish(false));
    child.once("close", code => finish(code === 0));
    child.stdout.on("error", cancel);
    child.stdout.on("data", data => {
      if (finished) return;
      if (proof.length + data.length > 2048 || !data.every(byte => byte >= 33 && byte <= 126)) return cancel();
      proof += data.toString("ascii");
    });
    parent?.once("closed", cancel);
    signal.addEventListener("abort", cancel, { once: true });
  });
}
