import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { backupEntryStat } from "./workspace-backup-policy.ts";
import { createWorkspaceBackupSnapshot, omittedFromWorkspaceBackup, stagedWorkspaceData, stageWorkspaceBackup } from "./workspace-backup.ts";

const scan = vi.hoisted(() => ({ root: "", vanished: "" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    readdirSync(path: string, ...options: unknown[]) {
      if (path !== scan.root || options.length) return Reflect.apply(fs.readdirSync, fs, [path, ...options]);
      const names = fs.readdirSync(path);
      if (names.includes(scan.vanished)) {
        fs.renameSync(join(path, scan.vanished), join(path, scan.vanished.slice(0, -suffix.length)));
      }
      return names;
    },
  };
});

const suffix = ".38773.b62c53fd-c1f6-40bf-aa02-5772b5023034.tmp";
const engine = "engine-launches.json" + suffix;
const registry = "registry-history.json" + suffix;
const temporary = [engine, registry, "prepared-threads.json" + suffix, "listen-url.json.38773.tmp"];

it.each([engine, registry])("exports the workspace even if %s is renamed after directory enumeration", async (pending) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-runtime-export-")));
  const target = mkdtempSync(join(tmpdir(), "omb-runtime-stage-"));
  const password = "test workspace password";
  const folder = engine.replace(".38773.", ".38774.");
  try {
    expect(() => backupEntryStat(join(root, "notes.tmp"), "notes.tmp")).toThrow(expect.objectContaining({ code: "ENOENT" }));
    for (const name of temporary) writeFileSync(join(root, name), "[]");
    writeFileSync(join(root, "registry-history.json.notes.tmp"), "user notes");
    mkdirSync(join(root, folder));
    writeFileSync(join(root, folder, "keep"), "user folder");
    mkdirSync(join(root, "team-files"));
    writeFileSync(join(root, "team-files", engine), "user data");
    writeFileSync(join(root, "engine-launches.json.notes.tmp"), "ordinary file");
    scan.root = root;
    scan.vanished = pending;
    const archive = await createWorkspaceBackupSnapshot(root, { password, appVersion: "test" });
    const published = pending.slice(0, -suffix.length);
    expect(existsSync(join(root, published))).toBe(true);
    const staged = await stageWorkspaceBackup(target, archive.path, { password, currentAppVersion: "test" });
    const { data } = stagedWorkspaceData(target, staged.id);
    for (const name of [...temporary, published]) expect(existsSync(join(data, name))).toBe(false);
    expect(readFileSync(join(data, "registry-history.json.notes.tmp"), "utf8")).toBe("user notes");
    expect(readFileSync(join(data, folder, "keep"), "utf8")).toBe("user folder");
    expect(readFileSync(join(data, "team-files", engine), "utf8")).toBe("user data");
    expect(readFileSync(join(data, "engine-launches.json.notes.tmp"), "utf8")).toBe("ordinary file");
  } finally {
    scan.root = "";
    rmSync(root, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
});

it("omits only the runtime writers' root file patterns from backup and Cloud send inventories", () => {
  for (const name of temporary) expect(omittedFromWorkspaceBackup(name)).toBe(true);
  for (const name of ["notes.json" + suffix, "engine-launches.json.notes.tmp", "listen-url.json.bak.tmp", "team-files/" + engine, "team-files/" + registry, "registry-history.json.notes.tmp"]) {
    expect(omittedFromWorkspaceBackup(name)).toBe(false);
  }
});

it.skipIf(process.platform === "win32")("keeps matching symlinks subject to normal backup link checks", () => {
  const root = mkdtempSync(join(tmpdir(), "omb-runtime-link-"));
  try {
    const link = join(root, engine);
    symlinkSync("missing-target", link);
    expect(backupEntryStat(link, engine)?.isSymbolicLink()).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
