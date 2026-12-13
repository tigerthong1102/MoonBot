import {companionAccountCleanupPending,storedAccount} from "./companion-account-documents.mjs";
import { app, BrowserWindow, ipcMain } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { isKnownSkin } from "./skin-overlay.cjs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const windows = new WeakSet();
export const isCompanyWindow = window => windows.has(window);

export function localCompanyWindow({ powerMonitor, language, unavailable, skin = () => undefined, t = key => key }) {
  let current;
  ipcMain.handle("opc:local", (event, body) => {
    const frame = event.senderFrame;
    if (!current?.store || current.window.isDestroyed() || event.sender !== current.window.webContents ||
        !frame || frame !== event.sender.mainFrame || frame.url !== current.url)
      return { error: "error" };
    if (body?.action==="kenLabels") return kenLabels();
    return current.store.run(body);
  });
  async function display() {
    if (current) {
      if (current.ready) { current.window.show(); current.window.focus(); }
      return;
    }
    const entry = { window: null, store: null, ready: false };
    current = entry;
    function failed() {
      if (current !== entry) return;
      current = undefined;
      entry.window?.destroy();
      unavailable();
    }
    try {
      const root = app.getAppPath();
      const url = pathToFileURL(join(root,"electron","opc.html"));
      const locale = language();
      const selectedSkin = skin();
      url.searchParams.set("lang",locale);
      url.searchParams.set("skin",isKnownSkin(selectedSkin) ? selectedSkin : "midnight");
      url.searchParams.set("heading",t("native.menu.localCompany"));
      url.searchParams.set("prompt",t("native.company.previewLanguage"));
      url.searchParams.set("error",t("native.menu.companyError"));
      // The app's Vite entry owns the shared tokens, typography and controls.
      const ui = app.isPackaged ? join(process.resourcesPath,"ui") : join(root,"dist");
      if (app.isPackaged || existsSync(join(ui,"index.html"))) {
        const html = readFileSync(join(ui,"index.html"),"utf8");
        const css = html.match(/<link[^>]+rel="stylesheet"[^>]+href="\/assets\/([\w.-]+\.css)"/);
        if (!css) throw new Error("Missing desktop styles");
        url.searchParams.set("css",pathToFileURL(join(ui,"assets",css[1])).href);
      }
      entry.url = url.href;
      const window = new BrowserWindow({
        title: "StartupBot", width: 860, height: 780, minWidth: 360, minHeight: 400,
        show: false, webPreferences: {
          partition: "company-" + randomUUID(), sandbox: true, contextIsolation: true,
          nodeIntegration: false, spellcheck: false, preload: join(root,"electron","opc-preload.cjs"),
        },
      });
      entry.window = window;
      windows.add(window);
      window.once("closed", () => {
        if (current === entry) current = undefined;
        entry.store?.close();
      });
      const contents = window.webContents;
      contents.once("render-process-gone", failed);
      contents.once("preload-error", failed);
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-navigate", event => event.preventDefault());
      contents.session.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*","ws://*/*","wss://*/*"]}, (_details,done) => done({cancel:true}));
      contents.session.setPermissionRequestHandler((_wc,_permission,answer) => answer(false));
      contents.session.setPermissionCheckHandler(() => false);
      if (!app.isPackaged) {
        const {buildCompanyRenderer}=await import("../scripts/build-opc-renderer.mjs");
        await buildCompanyRenderer();
        if (current!==entry) return;
      }
      const {openLocalCompany} = app.isPackaged ? await import("../dist-electron/opc-store.mjs") : await import("./opc-store.mjs");
      if (current !== entry) return;
      entry.store = openLocalCompany(join(app.getPath("userData"),"company-preview"),fetch,true);
      await window.loadURL(entry.url);
      if (current !== entry) return;
      entry.ready = true;
      window.show();
    } catch { failed(); }
  }
  display.lock=()=>{
    const entry=current;
    if (!entry) return;
    current=undefined;
    entry.window?.destroy();
  };
  let lastAccount=null;
  display.account=id=>{
    if (lastAccount!==id) display.lock();
    lastAccount=id;
  };
  display.credentials=(before,after)=>{
    const a=storedAccount(before ?? {}),b=storedAccount(after ?? {});
    if (companionAccountCleanupPending(after) || a?.userId!==b?.userId || a?.accountToken!==b?.accountToken) display.lock();
  };
  if (powerMonitor) app.whenReady().then(()=>{
    for (const signal of ["suspend","lock-screen"]) powerMonitor.on(signal,display.lock);
  });
  return display;
}

async function kenLabels() {
  const [{default:en},{default:vi}]=await Promise.all([
    import("../src/locales/en.json",{with:{type:"json"}}),
    import("../src/locales/vi.json",{with:{type:"json"}}),
  ]);
  const pick=catalog=>Object.fromEntries(Object.entries(catalog).filter(([key])=>key.startsWith("kenGoal.")));
  return {en:pick(en),vi:pick(vi)};
}
