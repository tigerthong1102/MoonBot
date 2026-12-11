import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { withWindowsTeamDirectory } from "./team-files-windows.ts";

test("Windows holds Team Files ancestors while allowing normal child I/O and releases them on return or throw", { skip: process.platform !== "win32" }, () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-pin-smoke-"));
  try {
    const top = join(root, "team");
    const moved = join(root, "moved");
    mkdirSync(join(top, "tài liệu"), { recursive: true });
    withWindowsTeamDirectory(root, ["team", "tài liệu"], dir => {
      assert.match(dir, /^\\\\\?\\Volume\{/i);
      assert.throws(() => renameSync(top, moved));
      writeFileSync(join(dir, "note.txt"), "verified fixture");
    });
    assert.equal(readFileSync(join(top, "tài liệu", "note.txt"), "utf8"), "verified fixture");
    renameSync(top, moved);
    assert.throws(() => withWindowsTeamDirectory(root, ["moved"], () => { throw new Error("fixture failure"); }), /fixture failure/);
    renameSync(moved, top);
    symlinkSync(top, join(root, "junction"), "junction");
    let called = false;
    const unexpected = () => { called = true; };
    assert.throws(() => withWindowsTeamDirectory(root, ["junction"], unexpected), { code: "ELOOP" });
    assert.throws(() => withWindowsTeamDirectory(join(root, "junction"), ["tài liệu"], unexpected), { code: "ELOOP" });
    assert.throws(() => withWindowsTeamDirectory(root, ["missing"], unexpected), { code: "ENOENT" });
    assert.throws(() => withWindowsTeamDirectory(root, [".."], unexpected));
    assert.equal(called, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
