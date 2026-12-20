// Modified for StartupBot.
// A Team Cloud's own templates: each a template folder at <dataDir>/team-files/templates/<slug>/, in the team's shared
// files, with who added it and when kept apart in share/team-library.json. Adding a template with a slug already there
// keeps the one it replaces as <slug>.previous/, and so does removing one.
// Security: a folder here is read back through the template folder reader and the package gate at every import, never
// trusted for having been written by this server; nothing outside templates/ is written or deleted.
import { randomBytes } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import type { TeamTemplate, TemplateScope } from "../shared/share-card.ts";
import type { ShareFolderFiles } from "../shared/share-folder.ts";
import { renameWithRetry } from "./atomic.ts";
import { readTemplateFolder, ShareError, writeTemplateContents } from "./share.ts";
import { clearTemplateEntry, readTemplateIndex, withTemplateFolder, writeTemplateIndex, type TemplateDirectory } from "./template-fs.ts";
import { TEAM_FILES_DIR, TEAM_FILES_TEMPLATES } from "./host/team-files.ts";

/** The team's shared files (server/host/team-files.ts). Its templates are one folder of it. */
export const teamTemplatesFolder = (dataDir: string): string => join(dataDir, TEAM_FILES_DIR, TEAM_FILES_TEMPLATES);

export const TEAM_TEMPLATE_SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_TEMPLATES = 500;
const GONE = "This template is no longer in the team's library.";

const entrySchema = z.object({
  name: z.string().min(1).max(100),
  scope: z.enum(["bot", "department"]),
  tagline: z.string().max(200),
  addedBy: z.string().max(200).optional(),
  addedAt: z.number().int().nonnegative(),
});
const fileSchema = z.object({ v: z.literal(1), templates: z.record(z.string().regex(TEAM_TEMPLATE_SLUG), entrySchema) });

const isFolder = (path: string) => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

export function createTeamTemplates(dataDir: string, now: () => number = Date.now) {
  const root = <T>(action: (dir: TemplateDirectory) => T, create = false) =>
    withTemplateFolder(dataDir, data => data.within([TEAM_FILES_DIR, TEAM_FILES_TEMPLATES], action, create), create);
  const present = (slug: string) => {
    try { return root(dir => dir.within([slug], () => true)); } catch { return false; }
  };
  const indexFile = join(dataDir, "share", "team-library.json");
  const read = (forWrite = false): Record<string, z.output<typeof entrySchema>> => {
    try {
      const bytes = readTemplateIndex(indexFile);
      return bytes ? fileSchema.parse(JSON.parse(bytes.toString("utf8"))).templates : {};
    } catch {
      if (forWrite) throw new ShareError("The team template registry could not be read.", 409);
      return {};
    }
  };
  const write = (templates: Record<string, z.output<typeof entrySchema>>) => {
    writeTemplateIndex(indexFile, JSON.stringify({ v: 1, templates }));
  };
  const validate = (slug: string) => {
    if (!TEAM_TEMPLATE_SLUG.test(slug)) throw new ShareError(GONE, 404);
  };
  /** The folder at `slug` moves to <slug>.previous/, replacing an older one there. */
  const keepPrevious = (dir: TemplateDirectory, slug: string) => {
    clearTemplateEntry(dir, `${slug}.previous`);
    renameWithRetry(join(dir.path, slug), join(dir.path, `${slug}.previous`));
  };

  return {
    list(): TeamTemplate[] {
      const stored = Object.entries(read());
      if (!stored.length) return [];
      let shown;
      try { shown = root(dir => stored.filter(([slug]) => isFolder(join(dir.path, slug)))); } catch { return []; }
      return shown
        .map(([slug, entry]) => ({ slug, ...entry }))
        .sort((a, b) => b.addedAt - a.addedAt);
    },

    /** Adds a template folder's files as <slug>, replacing one already there. */
    add(slug: string, files: ShareFolderFiles, about: { name: string; scope: TemplateScope; tagline: string; addedBy?: string }): { template: TeamTemplate; replaced: boolean } {
      validate(slug);
      const templates = read(true);
      if (!templates[slug] && Object.keys(templates).length >= MAX_TEMPLATES) throw new ShareError(`The team's library holds at most ${MAX_TEMPLATES} templates. Remove one first.`, 409);
      const replaced = root(dir => {
        const incoming = `.incoming-${randomBytes(16).toString("hex")}`;
        try {
          dir.within([incoming], dest => writeTemplateContents(dest, files), true);
          const target = join(dir.path, slug);
          const previous = isFolder(target);
          if (previous) keepPrevious(dir, slug);
          renameWithRetry(join(dir.path, incoming), target);
          return previous;
        } finally { clearTemplateEntry(dir, incoming); }
      }, true);
      const entry = { name: about.name.slice(0, 100), scope: about.scope, tagline: about.tagline.slice(0, 200), ...(about.addedBy ? { addedBy: about.addedBy.slice(0, 200) } : {}), addedAt: now() };
      write({ ...templates, [slug]: entry });
      return { template: { slug, ...entry }, replaced };
    },

    /** The template's files as they are on disk now, for the folder reader. */
    files(slug: string): ShareFolderFiles {
      validate(slug);
      if (!read()[slug]) throw new ShareError(GONE, 404);
      try { return root(dir => dir.within([slug], readTemplateFolder)); }
      catch (error) { if (error instanceof ShareError) throw error; throw new ShareError(GONE, 404); }
    },

    has(slug: string): boolean {
      return TEAM_TEMPLATE_SLUG.test(slug) && Boolean(read()[slug]) && present(slug);
    },

    /** Takes the template out of the library; its folder stays as <slug>.previous/. */
    remove(slug: string): void {
      validate(slug);
      const templates = read(true);
      if (!templates[slug]) throw new ShareError(GONE, 404);
      if (present(slug)) root(dir => keepPrevious(dir, slug));
      delete templates[slug];
      write(templates);
    },
  };
}
export type TeamTemplates = ReturnType<typeof createTeamTemplates>;
