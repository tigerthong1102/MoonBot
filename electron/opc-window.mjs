import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const windows = new WeakSet();
export const isCompanyWindow = window => windows.has(window);

export function localCompanyWindow({ language, unavailable }) {
  let current;
  ipcMain.handle("opc:local", (event, body) => {
    const frame = event.senderFrame;
    if (!current?.store || current.window.isDestroyed() || event.sender !== current.window.webContents ||
        !frame || frame !== event.sender.mainFrame || frame.url !== current.url)
      return { error: "error" };
    return current.store.run(body);
  });
  return async () => {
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
      url.searchParams.set("lang",language() === "vi" ? "vi" : "en");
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
      const {openLocalCompany} = app.isPackaged ? await import("../dist-electron/opc-store.mjs") : await import("./opc-store.mjs");
      if (current !== entry) return;
      entry.store = openLocalCompany(join(app.getPath("userData"),"company-preview"));
      await window.loadURL(entry.url);
      if (current !== entry) return;
      entry.ready = true;
      window.show();
    } catch { failed(); }
  };
}
