import { stat } from "node:fs/promises";
import { shell } from "electron";

export function registerInboxFiles(page, origin) {
  const paths = new Map();
  const session = page.session;
  const trusted = frame => !page.isDestroyed() && frame === page.mainFrame && new URL(frame.url).origin === origin;
  const record = (key, path) => {
    if (!path || !key || page.isDestroyed()) return;
    paths.set(key, path);
    if (paths.size > 150) paths.delete(paths.keys().next().value);
    page.send("personal-inbox:file-saved", key);
  };
  const download = (_event, item, sender) => {
    if (sender !== page || !trusted(page.mainFrame)) return;
    const url = new URL(item.getURL());
    if (url.origin !== origin || !/^\/api\/rooms\/[a-f0-9-]{36}\/files\/[1-9]\d*$/.test(url.pathname) || url.search) return;
    const frame = page.mainFrame;
    item.once("done", (_event, state) => {
      if (state === "completed" && trusted(frame)) record(url.pathname, item.getSavePath());
    });
  };
  session.on("will-download", download);
  page.once("destroyed", () => session.off("will-download", download));
  page.on("did-navigate", () => paths.clear());
  page.ipc.on("personal-inbox:file-picked", (event, key, path) => {
    if (trusted(event.senderFrame) && /^picked:[a-f0-9-]{36}$/.test(key)) record(key, path);
  });
  page.ipc.handle("personal-inbox:file-lookup", async (event, keys, reveal) => {
    if (!trusted(event.senderFrame) || !Array.isArray(keys) || keys.length > 2) return false;
    for (const key of keys) {
      const path = paths.get(key);
      if (!path) continue;
      if (!(await stat(path).catch(() => null))?.isFile()) { paths.delete(key); continue; }
      if (!trusted(event.senderFrame) || paths.get(key) !== path) return false;
      if (reveal) shell.showItemInFolder(path);
      return true;
    }
    return false;
  });
}
