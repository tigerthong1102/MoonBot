import { chmodSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export function removeZaloLocalDirectory(root: string) {
  function prepare(path: string) {
    let info;
    try { info = lstatSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    chmodSync(path, 0o700);
    for (const name of readdirSync(path)) prepare(join(path, name));
  }
  prepare(root);
  rmSync(root, { recursive: true, force: true });
}
