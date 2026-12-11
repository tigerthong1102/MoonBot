import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readFolderFromDisk, writeFolder } from "./share.ts";
import { clearTemplateEntry, readTemplateBatch, readTemplateFile, readTemplateSkillText, withTemplateFolder } from "./template-fs.ts";

const roots: string[] = [];
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "template-files-"));
  roots.push(dir);
  return dir;
};
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });

it("holds a nested template directory and its workspace ancestors for the callback", () => {
  const root = folder();
  const parts = ["workspaces", "fixture", "templates"];
  const parent = join(root, "workspaces", "fixture"), moved = join(root, "workspaces", "moved");
  withTemplateFolder(root, dir => {
    if (process.platform === "win32") expect(() => renameSync(parent, moved)).toThrow();
    writeFileSync(join(dir.path, "note.txt"), "fixture");
  }, true, parts);
  renameSync(parent, moved);
  expect(readFileSync(join(moved, "templates", "note.txt"), "utf8")).toBe("fixture");
  expect(() => withTemplateFolder(root, () => {}, false, [".."])).toThrow();
});

it("reads the declared nested files within one byte budget and refuses multiply linked files", () => {
  const root = folder();
  for (const dir of ["one", "two"]) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, "notes.txt"), dir);
  }
  linkSync(join(root, "one", "notes.txt"), join(root, "copy.txt"));
  withTemplateFolder(root, dir => {
    expect(readTemplateBatch(dir, ["one/notes.txt", "two/notes.txt", "copy.txt", "missing.txt"], 3)
      .map(value => value?.toString() ?? null)).toEqual([null, "two", null, null]);
    expect(() => readTemplateBatch(dir, ["two/notes.txt"], 2)).toThrow();
    expect(() => readTemplateBatch(dir, ["../other"], 10)).toThrow();
  });
  rmSync(join(root, "copy.txt"));
  withTemplateFolder(root, dir => {
    expect(readTemplateBatch(dir, ["one/notes.txt", "two/notes.txt"], 6).map(value => value?.toString())).toEqual(["one", "two"]);
    expect(() => readTemplateBatch(dir, ["one/notes.txt", "two/notes.txt"], 5)).toThrow();
    expect(readTemplateFile(dir, "one", 32)).toBe(null);
  });
});

it("refuses an unsupported directory at every ancestor and preserves the referenced folder on deletion", () => {
  const root = folder();
  mkdirSync(join(root, "ordinary", "child"), { recursive: true });
  writeFileSync(join(root, "ordinary", "child", "bot.md"), "fixture");
  symlinkSync(join(root, "ordinary"), join(root, "link"), "junction");
  expect(() => readFolderFromDisk(join(root, "link", "child"))).toThrow();
  expect(() => writeFolder(join(root, "link", "child"), { "bot.md": "other" })).toThrow();
  withTemplateFolder(root, dir => clearTemplateEntry(dir, "link"));
  expect(readFileSync(join(root, "ordinary", "child", "bot.md"), "utf8")).toBe("fixture");
});

it("writes and reads ordinary nested template references in a batch", () => {
  const root = folder(), paths = Array.from({ length: 30 }, (_, index) => `skills/report/references/note-${index}.txt`);
  writeFolder(root, Object.fromEntries(paths.map(path => [path, "fixture"])));
  withTemplateFolder(root, dir => expect(readTemplateBatch(dir, paths, 7 * paths.length)
    .map(value => value?.toString())).toEqual(paths.map(() => "fixture")));
});

it("exports only the registered instruction bytes, including when the skill was edited", () => {
  const root = folder(), raw = "# Ordinary fixture\n";
  const digest = createHash("sha256").update(raw).digest("hex");
  writeFileSync(join(root, "SKILL.md"), raw);
  expect(readTemplateSkillText(root, 100, digest)).toBe(raw);
  writeFileSync(join(root, "SKILL.md"), "# Draft changed\n");
  expect(readTemplateSkillText(root, 100, digest)).toBe(null);
});

it.runIf(process.platform !== "win32")("deletes native POSIX names alongside the generated template files", () => {
  const root = folder();
  mkdirSync(join(root, "template", "notes: 2026"), { recursive: true });
  writeFileSync(join(root, "template", "notes: 2026", "working\\copy"), "notes");
  withTemplateFolder(root, dir => clearTemplateEntry(dir, "template"));
  expect(readFolderFromDisk(root)).toEqual({});
});
