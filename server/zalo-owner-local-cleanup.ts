import { chmodSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chmod, lstat, readdir, rm } from "node:fs/promises";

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

export async function removeZaloLocalDirectoryAsync(root: string) {
  async function prepare(path: string): Promise<void> {
    let info;
    try { info = await lstat(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    await chmod(path, 0o700);
    for (const name of await readdir(path)) await prepare(join(path, name));
  }
  await prepare(root);
  await rm(root, { recursive: true, force: true });
}
