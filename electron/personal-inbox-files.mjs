import { execFile } from "node:child_process";
import { createWriteStream, rmSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { app, ShareMenu, shell } from "electron";

const attachment = /^\/api\/rooms\/[a-f0-9-]{36}\/files\/[1-9]\d*$/;
const temporary = new Set();

async function presentFile(session, url, action, win, current) {
  const response = await session.fetch(url, { credentials: "include", redirect: "error", signal: AbortSignal.timeout(60_000) });
  const match = /^attachment; filename\*=UTF-8''(.+)$/i.exec(response.headers.get("content-disposition") ?? "");
  if (!response.ok || !match || !response.body || !current()) {
    await response.body?.cancel();
    return false;
  }
  const name = decodeURIComponent(match[1]);
  const preview = /\.(pdf|png|jpeg|jpg|gif|webp)$/i.test(name);
  if (!name || /[/\\:\p{Cc}\p{Cf}]/u.test(name) || name.startsWith(".") ||
      (!preview && (action !== "share" || !/\.(txt|csv|md|markdown|plugin\.json)$/i.test(name)))) {
    await response.body.cancel();
    return false;
  }
  const folder = await mkdtemp(join(app.getPath("temp"), "startupbot-share-"));
  const path = join(folder, name);
  const cleanup = () => {
    temporary.delete(folder);
    void rm(folder, { force: true, recursive: true }).catch(() => {});
  };
  if (!cleanupRegistered) {
    cleanupRegistered = true;
    app.once("will-quit", () => {
      for (const dir of temporary) {
        try { rmSync(dir, { force: true, recursive: true }); } catch {}
      }
    });
  }
  temporary.add(folder);
  let handedOff = false;
  try {
    let size = 0;
    await pipeline(response.body, async function* bounded(source) {
      for await (const chunk of source) {
        size += chunk.byteLength;
        if (size > 100_000_000) throw Error("size");
        yield chunk;
      }
    }, createWriteStream(path, { flags: "wx", mode: 0o600 }));
    if (!size || !current() || win.isDestroyed()) return false;
    if (action === "preview") {
      await promisify(execFile)("/usr/bin/open", ["-b", "com.apple.Preview", path], { timeout: 10_000, windowsHide: true });
    } else {
      new ShareMenu({ filePaths: [path] }).popup({ window: win });
    }
    handedOff = true;
    setTimeout(cleanup, 30 * 60_000).unref();
    return true;
  } finally { if (!handedOff) cleanup(); }
}

let cleanupRegistered = false;

export function registerInboxFiles(page, origin, win) {
  const paths = new Map();
  const session = page.session;
  const trusted = frame => !page.isDestroyed() && frame === page.mainFrame && new URL(frame.url).origin === origin;
  let presenting = false;
  page.ipc.handle("personal-inbox:present-file", async (event, path, action) => {
    if (process.platform !== "darwin" || presenting || !trusted(event.senderFrame) ||
        typeof path !== "string" || !attachment.test(path) || !["preview", "share"].includes(action)) return false;
    const frame = event.senderFrame;
    presenting = true;
    try { return await presentFile(session, origin + path, action, win, () => trusted(frame)); }
    catch { return false; }
    finally { presenting = false; }
  });
  const record = (key, path) => {
    if (!path || !key || page.isDestroyed()) return;
    paths.set(key, path);
    if (paths.size > 150) paths.delete(paths.keys().next().value);
    page.send("personal-inbox:file-saved", key);
  };
  const download = (_event, item, sender) => {
    if (sender !== page || !trusted(page.mainFrame)) return;
    const url = new URL(item.getURL());
    if (url.origin !== origin || !attachment.test(url.pathname) || url.search) return;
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
