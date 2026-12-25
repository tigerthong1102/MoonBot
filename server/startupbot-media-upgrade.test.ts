import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readSkillLibraryIndex, setLibrarySkillReviewState } from "./skill-library.ts";
import { installStartupBotSkillCatalog } from "./startupbot-skill-catalog.ts";
import { restoreAuditSnapshot } from "./testing/skill-audit-snapshot.ts";

it.each([
  { beforeMarker: false, digest: "91f897b71b5aaadb99333f32ef4c36a4b3ee3d2707ff22e84fdb7a8df836b298" },
  { beforeMarker: true, digest: "37321d9457c4b27a3e28d8a2af8ef5072220632f9494f9e072582fbc817d024e" },
].flatMap((source) => [false, true].map((edited) => ({ ...source, edited }))))(
  "updates the music probe only on an intact skill (beforeMarker=$beforeMarker, edited=$edited)",
  ({ beforeMarker, digest, edited }) => {
    const root = mkdtempSync(join(tmpdir(), "startupbot-music-probe-"));
    try {
      const old = join(root, "old"), current = join(root, "current"), library = join(root, "library");
      const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8"))
        .filter((entry: { name: string }) => entry.name === "media-use");
      for (const catalog of [old, current]) {
        mkdirSync(catalog);
        cpSync("skills/catalog/media-use", join(catalog, "media-use"), { recursive: true });
        writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
      }
      restoreAuditSnapshot("media-before-bgm", join(old, "media-use"));
      if (beforeMarker) restoreAuditSnapshot("media-before-marker", join(old, "media-use"));
      const install = (catalog: string) => installStartupBotSkillCatalog({ catalog, root: library });
      expect(install(old)).toEqual({ installed: 1, failed: [] });
      expect(readSkillLibraryIndex(library)["media-use"].filesSha256).toBe(digest);
      expect(setLibrarySkillReviewState("media-use", "approved", library)).not.toHaveProperty("error");
      const script = "media-use/audio/scripts/wait-bgm.mjs";
      const file = join(library, "skills", script);
      const custom = readFileSync(file, "utf8") + "\n// Local edit.\n";
      if (edited) writeFileSync(file, custom);
      expect(install(current)).toEqual({ installed: edited ? 0 : 1, failed: [] });
      expect(readFileSync(file, "utf8")).toBe(edited ? custom : readFileSync(join(current, script), "utf8"));
      expect(readSkillLibraryIndex(library)["media-use"].reviewState).toBe("approved");
      expect(install(current)).toEqual({ installed: 0, failed: [] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
