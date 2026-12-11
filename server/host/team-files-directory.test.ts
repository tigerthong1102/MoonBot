import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { expect, it } from "vitest";
import { withTeamDirectory } from "./team-files-directory.ts";

it.runIf(process.platform === "win32")("resolves LocalApplicationData inside the disposable Windows profile", () => {
  const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Console]::Write([Environment]::GetFolderPath('LocalApplicationData'))";
  const actual = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8" });
  expect(actual).not.toBe("");
  expect(relative(join(homedir(), "AppData", "Local"), actual)).toBe("");
});

it("keeps the selected directory identity until the operation finishes", () => {
  const root = mkdtempSync(join(tmpdir(), "team-directory-"));
  try {
    mkdirSync(join(root, "selected", "nested"), { recursive: true });
    withTeamDirectory(root, ["selected", "nested"], directory => {
      if (process.platform === "win32") {
        expect(() => renameSync(join(root, "selected"), join(root, "previous"))).toThrow();
      } else {
        renameSync(join(root, "selected"), join(root, "previous"));
        mkdirSync(join(root, "selected", "nested"), { recursive: true });
      }
      writeFileSync(join(directory, "receipt"), "reviewed");
    });
    const original = process.platform === "win32" ? "selected" : "previous";
    expect(readFileSync(join(root, original, "nested", "receipt"), "utf8")).toBe("reviewed");
    if (original === "previous") expect(existsSync(join(root, "selected", "nested", "receipt"))).toBe(false);
    renameSync(join(root, original), join(root, "finished"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
