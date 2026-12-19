import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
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
        fs.renameSync(join(path, scan.vanished), join(path, "engine-launches.json"));
      }
      return names;
    },
  };
});

const suffix = ".38773.b62c53fd-c1f6-40bf-aa02-5772b5023034.tmp";
const engine = "engine-launches.json" + suffix;
const temporary = [engine, "prepared-threads.json" + suffix, "listen-url.json.38773.tmp"];

it("exports the workspace even if the engine publishes its launch list after directory enumeration", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-runtime-export-")));
  const target = mkdtempSync(join(tmpdir(), "omb-runtime-stage-"));
  const password = "test workspace password";
  try {
    for (const name of temporary) writeFileSync(join(root, name), "[]");
    mkdirSync(join(root, "team-files"));
    writeFileSync(join(root, "team-files", engine), "user data");
    writeFileSync(join(root, "engine-launches.json.notes.tmp"), "ordinary file");
    scan.root = root;
    scan.vanished = engine;
    const archive = await createWorkspaceBackupSnapshot(root, { password, appVersion: "test" });
    expect(existsSync(join(root, "engine-launches.json"))).toBe(true);
    const staged = await stageWorkspaceBackup(target, archive.path, { password, currentAppVersion: "test" });
    const { data } = stagedWorkspaceData(target, staged.id);
    for (const name of [...temporary, "engine-launches.json"]) expect(existsSync(join(data, name))).toBe(false);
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
  for (const name of ["notes.json" + suffix, "engine-launches.json.notes.tmp", "listen-url.json.bak.tmp", "team-files/" + engine]) {
    expect(omittedFromWorkspaceBackup(name)).toBe(false);
  }
});
