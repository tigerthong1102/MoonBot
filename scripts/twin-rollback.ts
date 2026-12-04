import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { AI_TWIN_PRIVATE_DIR, TWIN_MAX_FILE_BYTES, aliasFingerprint, readOwnedTwinFile, twinDiskState } from "../server/ai-twin.ts";
import { writeFileAtomic } from "../server/atomic.ts";
import { twinLessonKey } from "../server/ai-twin-lessons.ts";

function readProfile(dataDirectory: string) {
  const dir = join(dataDirectory, AI_TWIN_PRIVATE_DIR);
  if (!lstatSync(dir).isDirectory()) throw new Error("Invalid Twin directory");
  if (readOwnedTwinFile(join(dir, "aliases.json")) !== undefined) {
    throw new Error("Finish the pending Twin alias migration before exporting.");
  }
  const content = readOwnedTwinFile(join(dir, "profile.json"));
  if (content === undefined) throw new Error("Missing Twin profile");
  return twinDiskState.parse(JSON.parse(content));
}

function syncDirectory(dir: string) {
  if (process.platform === "win32") return;
  const fd = openSync(dir, constants.O_DIRECTORY | constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export function exportTwinRollback(dataDirectory: string, parent: string, archiveDirectory?: string) {
  const state = readProfile(dataDirectory);
  const lessons = state.twin?.lessons ?? [];
  if (state.schemaVersion === 1) for (const lesson of lessons) delete lesson.origin;
  const archive = archiveDirectory ? readProfile(archiveDirectory) : undefined;
  if (archive && (archive.workspace !== state.workspace || archive.owner !== state.owner)) throw new Error("Different Twin workspace");
  if (archive && (state.schemaVersion === 3 || lessons.some(lesson => lesson.aliases !== undefined))) throw new Error("Expected a previous-version profile");
  const sameTwin = archive?.twin?.id === state.twin?.id && archive?.twin?.creationId === state.twin?.creationId && archive?.creationEpoch === state.creationEpoch;
  if (sameTwin && archive?.twin && state.twin && state.twin.revision < archive.twin.revision) throw new Error("Previous-version profile predates the archive");
  const byId = new Map((sameTwin ? archive?.twin?.lessons ?? [] : []).map(lesson => [lesson.id, lesson]));
  const counts = new Map<string, number>();
  const count = (text: string) => {
    const key = twinLessonKey(text);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  for (const lesson of lessons) {
    count(lesson.question);
    const old = byId.get(lesson.id);
    if (old && aliasFingerprint(lesson) === aliasFingerprint(old)) old.aliases?.forEach(count);
  }
  let restored = 0;
  const preserved = archive?.twin?.lessons?.reduce((n, lesson) => n + (lesson.aliases?.length ?? 0), 0) ?? 0;
  for (const lesson of lessons) {
    delete lesson.aliases;
    const old = byId.get(lesson.id);
    if (!old?.aliases || aliasFingerprint(lesson) !== aliasFingerprint(old)) continue;
    const aliases = old.aliases.filter(alias => counts.get(twinLessonKey(alias)) === 1);
    if (aliases.length) {
      lesson.aliases = aliases;
      restored += aliases.length;
    }
  }
  state.schemaVersion = 2;
  delete state.migratedAliasDigest;
  const output = JSON.stringify(state);
  if (Buffer.byteLength(output) > TWIN_MAX_FILE_BYTES) throw new Error("Twin profile exceeds the supported size");
  const root = mkdtempSync(join(resolve(parent), "twin-export-"));
  try {
    const dir = join(root, AI_TWIN_PRIVATE_DIR);
    mkdirSync(dir, { mode: 0o700 });
    writeFileAtomic(join(dir, "profile.json"), output, { mode: 0o600 });
    if (readOwnedTwinFile(join(dir, "profile.json")) !== output) throw new Error("Twin export verification failed");
    syncDirectory(dir);
    syncDirectory(root);
    syncDirectory(resolve(parent));
    return { root, restored, withheld: preserved - restored };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, source, parent, archive, ...extra] = process.argv.slice(2);
  if (!source || !parent || extra.length || (mode === "downgrade" ? !!archive : mode !== "upgrade" || !archive)) {
    throw new Error("Usage: twin-rollback.ts downgrade DATA_DIR OUTPUT_PARENT | upgrade OLD_DATA_DIR OUTPUT_PARENT ORIGINAL_DATA_DIR");
  }
  console.log(JSON.stringify(exportTwinRollback(source, parent, archive)));
}
