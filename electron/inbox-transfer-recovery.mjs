import { session, WebContentsView } from "electron";

export async function resumeInboxTransfers(win, base, partition) {
  if (!base) return;
  const marker = await session.fromPartition(partition).cookies.get({ url: base, name: "__Host-inbox-pending" });
  if (!marker.length || win.isDestroyed()) return;
  const view = new WebContentsView({ webPreferences: {
    partition, nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false,
  } });
  const page = view.webContents;
  const timeout = setTimeout(close, 600_000);
  function close() {
    clearTimeout(timeout);
    win.off("closed", close);
    if (!view.webContents.isDestroyed()) page.close();
  }
  function stop(event) {
    event.preventDefault();
    setImmediate(close);
  }
  page.setWindowOpenHandler(() => ({ action: "deny" }));
  page.on("will-navigate", stop);
  page.on("will-redirect", stop);
  page.once("render-process-gone", close);
  win.once("closed", close);
  await page.loadURL(base + "/?resumeUploads=1").catch(close);
}
