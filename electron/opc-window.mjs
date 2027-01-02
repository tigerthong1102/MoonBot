import {workBridge} from "./opc-work-links.mjs";
import nativeText from "./native-text.cjs";
import {companionAccountCleanupPending,storedAccount} from "./companion-account-documents.mjs";
import { app, BrowserWindow, ipcMain } from "electron";
import { existsSync } from "node:fs";
import { isKnownSkin } from "./skin-overlay.cjs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const windows = new WeakSet();
export const isCompanyWindow = window => windows.has(window);

export function localCompanyWindow({ powerMonitor, localOnly, requireMainWindowSender, workspace, language, unavailable, toolsWindow, skin = () => undefined, t = key => key }) {
  let current;
  const changed=workBridge({ipcMain,localOnly,requireMainWindowSender,toolsWindow,current:()=>current,workspace});
  ipcMain.handle("opc:open-settings", localOnly("opc:open-settings", event => {
    requireMainWindowSender(event);
    const win = toolsWindow();
    if (!win || win.webContents !== event.sender || win.webContents.isLoadingMainFrame()) {
      unavailable();
      return;
    }
    return display();
  }));
  ipcMain.handle("opc:local", (event, body) => {
    const frame = event.senderFrame;
    if (!current?.store || current.window.isDestroyed() || event.sender !== current.window.webContents ||
        !frame || frame !== event.sender.mainFrame || frame.url !== current.url)
      return { error: "error" };
    if (body?.action==="kenLabels") return nativeText.kenLabels(body.locale);
    if(body?.action==="investmentTools"){
      if(!["plugins","mcp","skills"].includes(body.section))return {opened:false};
      const win=toolsWindow?.();
      if(!win||win.webContents.isLoadingMainFrame())return {opened:false};
      const action=body.section==="skills"?"skills":body.section==="plugins"?"ken-plugins":"ken-mcp";
      win.webContents.send("app:open-settings",action);
      if(win.isMinimized())win.restore();
      win.show();
      win.focus();
      return {opened:true};
    }
    const entry=current;
    const result=entry.store.run(body);
    if (["unlock","create","replace","rename","pause","resume","revoke","delete"].includes(body?.action)) {
      return Promise.resolve(result).then(response=>{
        if (entry===current && response?.data && entry.store.work) changed();
        return response;
      });
    }
    return result;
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
      changed();
      entry.window?.destroy();
      unavailable();
    }
    try {
      const root = app.getAppPath();
      const url = pathToFileURL(join(root,"electron","opc.html"));
      const locale = language();
      const selectedSkin = skin();
      url.searchParams.set("lang",locale);
      const region=app.getLocaleCountryCode?.();
      if (/^[A-Z]{2}$/.test(region??"")) url.searchParams.set("region",region);
      url.searchParams.set("skin",isKnownSkin(selectedSkin) ? selectedSkin : "midnight");
      url.searchParams.set("heading",t("native.menu.localCompany"));
      url.searchParams.set("error",t("native.menu.companyError"));
      const ui = app.isPackaged ? join(process.resourcesPath,"ui") : join(root,"dist");
      const stylesheet=join(ui,"assets","opc-offline.css");
      if (app.isPackaged && !existsSync(stylesheet)) throw new Error("Missing desktop styles");
      if (app.isPackaged || existsSync(join(ui,"index.html"))) {
        url.searchParams.set("css",pathToFileURL(stylesheet).href);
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
        if (current === entry) { current=undefined;changed(); }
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
      entry.store = openLocalCompany(join(app.getPath("userData"),"company-preview"),fetch,true,join(app.isPackaged?process.resourcesPath:root,"skills"));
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
    changed();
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
