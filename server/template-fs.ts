import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync, opendirSync, readSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { renameWithRetry } from "./atomic.ts";
import { withTeamDirectory } from "./host/team-files-directory.ts";
import { readWindowsTeamFiles, withWindowsPinnedChildren } from "./host/team-files-windows.ts";

export interface TemplateDirectory {
  path: string;
  within<T>(parts: string[], visit: (dir: TemplateDirectory) => T, create?: boolean, nativeNames?: boolean): T;
}

const forbidden = /[\\/:\0]|^(?:\.|\.\.)$/u;
function component(name: string, native = false): string {
  if (!name || (native && process.platform !== "win32" ? /[/\0]|^(?:\.|\.\.)$/u : forbidden).test(name) || (process.platform === "win32" && (/[<>"|?*]|[ .]$/u.test(name) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/iu.test(name) ||
      Array.from(name).some(c => c.charCodeAt(0) < 32)))) throw new Error("Invalid template path component.");
  return name;
}

export function withTemplateFolder<T>(chosen: string, visit: (dir: TemplateDirectory) => T, create = false, children: string[] = []): T {
  let full = resolve(chosen);
  if (process.platform === "darwin") full = full.replace(/^\/(tmp|var|etc)(?=\/|$)/, "/private/$1");
  const root = parse(full).root;
  const absoluteParts = full.slice(root.length).split(sep).filter(Boolean);
  const directory = (pinned: string): TemplateDirectory => ({
    path: pinned,
    within<T>(children: string[], action: (dir: TemplateDirectory) => T, make = false, native = false): T {
      children.forEach(name => component(name, native));
      if (!children.length) return action(this);
      const visitChild = (path: string) => action(directory(path));
      if (process.platform === "win32") return withWindowsPinnedChildren(pinned, children, visitChild, make);
      return withTeamDirectory(pinned + sep, children, visitChild, { create: make, nativeNames: native });
    },
  });
  if (process.platform === "win32") {
    children.forEach(name => component(name));
    return withTeamDirectory(root, [...absoluteParts, ...children], pinned => visit(directory(pinned)), { create, nativeNames: true });
  }
  return withTeamDirectory(root, absoluteParts, pinned => directory(pinned).within(children, visit, create), { create, crossMounts: true, nativeNames: true });
}

export function readTemplateFile(parent: TemplateDirectory, name: string, budget: number): Buffer | null {
  if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError("Invalid template byte budget.");
  const path = join(parent.path, component(name));
  if (process.platform === "win32") return readWindowsTeamFiles(parent.path, [name], budget)[0] ?? null;
  return readBoundedRegularFile(path, budget, statSync(parent.path, { bigint: true }).dev);
}

export function readBoundedRegularFile(path: string, budget: number, device?: bigint): Buffer | null {
  const before = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!before?.isFile() || before.nlink !== 1n) return null;
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
  catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
  try {
    const file = fstatSync(fd, { bigint: true });
    if (!file.isFile() || file.nlink !== 1n || !file.ino || file.ino !== before.ino || file.dev !== before.dev ||
        (device !== undefined && file.dev !== device)) return null;
    const oversized = () => Object.assign(new Error("File exceeds byte limit"), { code: "EFBIG" });
    if (file.size > BigInt(budget)) throw oversized();
    const bytes = Buffer.alloc(Number(file.size));
    let used = 0;
    while (used < bytes.length) {
      const n = readSync(fd, bytes, used, bytes.length - used, null);
      if (!n) return null;
      used += n;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null)) throw oversized();
    const after = fstatSync(fd, { bigint: true });
    return after.nlink === 1n && after.ctimeNs === file.ctimeNs ? bytes : null;
  } finally { closeSync(fd); }
}

export function readTemplateBatch(dir: TemplateDirectory, paths: string[], budget: number): Array<Buffer | null> {
  if (!paths.length) return [];
  for (const path of paths) path.split("/").forEach(name => component(name));
  if (process.platform === "win32") return readWindowsTeamFiles(dir.path, paths, budget);
  return paths.map(path => {
    const parts = path.split("/"), name = parts.pop()!;
    try {
      const bytes = dir.within(parts, parent => readTemplateFile(parent, name, budget));
      budget -= bytes?.byteLength ?? 0;
      return bytes;
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
      throw error;
    }
  });
}

export function readTemplateSkillText(dir: string, limit: number, expected?: string): string | null {
  try {
    const bytes = withTemplateFolder(dir, folder => readTemplateFile(folder, "SKILL.md", limit));
    if (!bytes || (expected !== undefined && createHash("sha256").update(bytes).digest("hex") !== expected)) return null;
    return bytes.toString("utf8");
  } catch { return null; }
}

export function writeTemplateFile(dir: TemplateDirectory, name: string, value: string | Uint8Array, durable = false): void {
  const target = join(dir.path, component(name)), tmp = join(dir.path, `.template-${randomUUID()}.tmp`);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try { writeFileSync(fd, value); if (durable) fsyncSync(fd); } finally { closeSync(fd); }
    renameWithRetry(tmp, target);
  } catch (error) {
    try { unlinkSync(tmp); } catch {}
    throw error;
  }
}

export function clearTemplateEntry(parent: TemplateDirectory, name: string): void {
  let remaining = 10_000;
  function remove(dir: TemplateDirectory, child: string, depth: number): void {
    const path = join(dir.path, component(child, true));
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return;
    if (--remaining < 0 || depth > 64) throw new Error("Template folder contains too many entries to remove.");
    if (!entry.isDirectory()) return unlinkSync(path);
    dir.within([child], inner => {
      const entries = opendirSync(inner.path);
      try { for (let next; (next = entries.readSync());) remove(inner, next.name, depth + 1); }
      finally { entries.closeSync(); }
    }, false, true);
    rmdirSync(path);
  }
  remove(parent, name, 0);
}

const INDEX_BYTES = 64 * 1024 * 1024;

export function readTemplateIndex(path: string): Buffer | null {
  if (!existsSync(path)) return null;
  const bytes = withTemplateFolder(dirname(path), dir => readTemplateFile(dir, basename(path), INDEX_BYTES));
  if (!bytes) throw new Error("Invalid template index file.");
  return bytes;
}

export function writeTemplateIndex(path: string, data: string): void {
  if (Buffer.byteLength(data) > INDEX_BYTES) throw new Error("Template index exceeds its byte limit.");
  withTemplateFolder(dirname(path), dir => writeTemplateFile(dir, basename(path), data, true), true);
}
