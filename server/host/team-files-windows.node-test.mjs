import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createTeamFiles } from "./team-files.ts";
import { windowsTeamDirectoryUsage, withWindowsTeamDirectory } from "./team-files-windows.ts";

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

test("production Team Files preserves contents and ownership through upload, open, rename and recursive removal", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "startupbot-team-files-lifecycle-"));
  const owner = { person: "fixture-owner", admin: false };
  const member = { person: "fixture-member", admin: false };
  try {
    const files = createTeamFiles({ dataDir });
    files.folder("reports", owner);
    files.folder("reports/December", owner);
    const content = Buffer.from("verified fixture", "utf8");
    const result = await files.upload("reports/December", "note.txt", Readable.from([content]), content.length, owner);
    assert.equal(result.owner, owner.person);
    assert.equal(files.used(), content.length);
    const opened = files.open("reports/December/note.txt");
    const chunks = [];
    for await (const chunk of files.stream(opened.fd)) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), content);
    assert.throws(() => files.rename("reports/December/note.txt", "report.txt", member), { code: "forbidden" });
    files.rename("reports/December/note.txt", "reports/December/final.txt", owner);
    files.rename("reports/December", "reports/Archive", owner);
    assert.deepEqual(files.list("reports/Archive", owner).entries.map(({ name, owner }) => ({ name, owner })),
      [{ name: "final.txt", owner: owner.person }]);
    files.remove("reports", owner);
    assert.deepEqual(files.list("", owner).entries, []);
    assert.equal(files.used(), 0);
    assert.equal(files.activity().at(-1)?.action, "deleted");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Windows quota totals nested regular files and skips junctions", { skip: process.platform !== "win32" }, () => {
  const dataDir = mkdtempSync(join(tmpdir(), "startupbot-quota-"));
  try {
    const root = join(dataDir, "team-files");
    let expected = 0;
    for (let branch = 1; branch <= 12; branch++) {
      let directory = join(root, String(branch));
      for (let depth = 1; depth <= 8; depth++) {
        directory = join(directory, "nested");
        mkdirSync(directory, { recursive: true });
        const size = branch * depth * 257;
        writeFileSync(join(directory, "payload.bin"), Buffer.alloc(size));
        expected += size;
      }
    }
    const outside = join(dataDir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "excluded.bin"), Buffer.alloc(65536));
    symlinkSync(outside, join(root, "junction"), "junction");
    assert.equal(windowsTeamDirectoryUsage(root), expected);
    assert.equal(createTeamFiles({ dataDir }).used(), expected);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
