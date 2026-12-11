import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { withTeamDirectory } from "./team-files-directory.ts";
import { renameTeamEntryNoReplace } from "./team-files-rename.ts";

test("a pinned move preserves an occupied destination and transports files and directories on success", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-no-replace-"));
  try {
    for (const dir of ["source", "destination", "source/folder", "destination/folder"]) mkdirSync(join(root, dir));
    writeFileSync(join(root, "source", "file"), "first");
    writeFileSync(join(root, "destination", "file"), "second");
    writeFileSync(join(root, "source", "folder", "note"), "retained");
    withTeamDirectory(root, ["source"], source => withTeamDirectory(root, ["destination"], destination => {
      for (const name of ["file", "folder"]) {
        assert.throws(() => renameTeamEntryNoReplace(join(source, name), join(destination, name)), { code: "EEXIST" });
        renameTeamEntryNoReplace(join(source, name), join(destination, name + " moved"));
      }
      assert.throws(() => renameTeamEntryNoReplace(join(source, "missing"), join(destination, "new")), { code: "ENOENT" });
    }));
    assert.equal(readFileSync(join(root, "destination", "file"), "utf8"), "second");
    assert.equal(readFileSync(join(root, "destination", "file moved"), "utf8"), "first");
    assert.equal(readFileSync(join(root, "destination", "folder moved", "note"), "utf8"), "retained");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
