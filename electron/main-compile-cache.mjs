// Modified for StartupBot.
import fs from "node:fs";
import path from "node:path";

export const MAIN_COMPILE_CACHE = "main-compile-cache";
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

// Node keys cache entries by absolute path. AppImage and translocated macOS paths change between launches.
export function mainCompileCacheDir({ packaged, userData, resourcesPath, env = process.env }) {
  if (!packaged || !userData || Boolean(env.APPIMAGE) || String(resourcesPath ?? "").includes("/AppTranslocation/")) return null;
  return path.join(userData, MAIN_COMPILE_CACHE);
}

export function settleCompileCache({ module, root, now = Date.now(), fsImpl = fs }) {
  try {
    module.flushCompileCache();
    const current = module.getCompileCacheDir();
    if (!current || path.dirname(current) !== path.resolve(root)) return;
    const stamp = new Date(now);
    fsImpl.utimesSync(current, stamp, stamp);
    for (const name of fsImpl.readdirSync(root)) {
      if (name === path.basename(current) || !/^v\d+\.\d+\.\d+-/.test(name)) continue;
      const stale = path.join(root, name);
      const stat = fsImpl.lstatSync(stale);
      if (stat.isDirectory() && now - stat.mtimeMs > STALE_AFTER_MS) fsImpl.rmSync(stale, { recursive: true, force: true });
    }
  } catch {
  }
}
