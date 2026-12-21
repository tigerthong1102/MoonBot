// Modified for StartupBot.
// The files beside a stored skill's SKILL.md, read for a template. Security: only the files its record lists, and only
// while they still hash as they came in; never a walk of the folder, where a run may have left a cache, a lockfile or an
// .env beside the skill.
import { createHash } from "node:crypto";
import { lstatSync, opendirSync } from "node:fs";
import { join } from "node:path";
import { addSkillFileDigest, SKILL_FOLDER_LIMITS, skillFilePathProblem } from "./skill-folder.ts";
import { librarySkillDirectory, readSkillLibraryIndex, skillsLibraryRoot } from "./skill-library.ts";
import { isSkillReferencePath, MAX_SKILL_REFERENCES, skillReferencesSha256, STAGED_SKILL_REFERENCE_MAX_BYTES } from "./skill-storage.ts";
import { readManifest, skillDirectory } from "./skills.ts";
import { readTemplateBatch, withTemplateFolder } from "./template-fs.ts";

/** The files, or null when they no longer match what came in. */
export type StoredSkillFiles = Array<{ path: string; content: string | Uint8Array }> | null;

function listedFiles(dir: string | null, paths: readonly string[] | undefined, sha256: string | undefined): StoredSkillFiles {
  if (!paths?.length) return [];
  if (!dir || !sha256 || paths.length > SKILL_FOLDER_LIMITS.files || paths.some(path => skillFilePathProblem(path))) return null;
  try {
    return withTemplateFolder(dir, folder => {
      const sorted = [...paths].sort(), bytes = readTemplateBatch(folder, sorted, SKILL_FOLDER_LIMITS.bytes);
      const modes = new Map<string, boolean>(), groups = new Map<string, string[]>();
      for (const path of sorted) {
        const split = path.lastIndexOf("/"), parent = path.slice(0, Math.max(0, split));
        const names = groups.get(parent) ?? [];
        names.push(path.slice(split + 1));
        groups.set(parent, names);
      }
      for (const [parent, names] of groups) folder.within(parent ? parent.split("/") : [], dir => {
        for (const name of names) modes.set(parent ? parent + "/" + name : name, (lstatSync(join(dir.path, name)).mode & 0o100) !== 0);
      });
      const hash = createHash("sha256"), files = [];
      for (const [index, path] of sorted.entries()) {
        const content = bytes[index];
        if (!content || content.length > SKILL_FOLDER_LIMITS.fileBytes) return null;
        addSkillFileDigest(hash, path, modes.get(path) === true, content);
        files.push({ path, content });
      }
      return hash.digest("hex") === sha256 ? files : null;
    });
  } catch { return null; }
}

/** A bot's own skill: an import's files, or a learned skill's reviewed references. */
export function ownSkillFiles(botId: string, name: string, expected?: string): StoredSkillFiles {
  const entry = readManifest(botId)[name];
  if (expected !== undefined && entry?.sha256 !== expected) return null;
  if (!entry) return [];
  if (entry.files?.length) return listedFiles(skillDirectory(botId, name, entry), entry.files, entry.filesSha256);
  if (!entry.referencesSha256) return [];
  const directory = skillDirectory(botId, name, entry);
  if (!directory) return null;
  try {
    return withTemplateFolder(directory, dir => dir.within(["references"], refs => {
      const names: string[] = [], entries = opendirSync(refs.path);
      try {
        for (let file; (file = entries.readSync());) {
          if (names.length >= MAX_SKILL_REFERENCES || !file.isFile() || !isSkillReferencePath("references/" + file.name)) return null;
          names.push(file.name);
        }
      } finally { entries.closeSync(); }
      const bytes = readTemplateBatch(refs, names, MAX_SKILL_REFERENCES * STAGED_SKILL_REFERENCE_MAX_BYTES), files = [];
      for (const [index, name] of names.entries()) {
        const content = bytes[index];
        if (!content || content.length > STAGED_SKILL_REFERENCE_MAX_BYTES) return null;
        files.push({ path: "references/" + name, content });
      }
      return skillReferencesSha256(files) === entry.referencesSha256 ? files : null;
    }));
  } catch { return null; }
}

/** A skill of the organization's library on this server. */
export function librarySkillFiles(name: string, root: string = skillsLibraryRoot(), expected?: string): StoredSkillFiles {
  const entry = readSkillLibraryIndex(root)[name];
  if (expected !== undefined && entry?.sha256 !== expected) return null;
  return entry ? listedFiles(librarySkillDirectory(root, name), entry.files, entry.filesSha256) : [];
}
