import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { installLibrarySkill, readSkillLibraryIndex, setLibrarySkillReviewState, skillLibraryEvents } from "./skill-library.ts";
import { installStartupBotSkillCatalog } from "./startupbot-skill-catalog.ts";

const catalogSize = (JSON.parse(readFileSync("skills/catalog/index.json", "utf8")) as unknown[]).length;

const auditSnapshot: Record<string, string> = JSON.parse(readFileSync("server/testing/fixtures/skill-audit-before.json", "utf8"));

function restoreAuditSnapshot(name: string, destination: string) {
  for (const [path, contents] of Object.entries(auditSnapshot)) {
    if (!path.startsWith(`${name}/`)) continue;
    const output = join(destination, path.slice(name.length + 1));
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, Buffer.from(contents, "base64"));
  }
}

it("upgrades verified audit snapshots while preserving approvals and customized folders", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-skill-audit-upgrade-"));
  try {
    const catalog = join(root, "catalog");
    const library = join(root, "library");
    const names = ["hyperframes", "comps-analysis", "gemini-api", "google-ads-api-mcp-setup", "byted-las-asr-pro", "byted-las-pdf-parse-doubao", "generated-ui", "producthunt", "pptx", "byted-seedance-video-generate", "byted-seedream-image-generate"];
    mkdirSync(catalog);
    for (const name of names) restoreAuditSnapshot(name, join(catalog, name));
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8"))
      .filter((entry: { name: string }) => names.includes(entry.name));
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: names.length, failed: [] });
    for (const name of names) expect(setLibrarySkillReviewState(name, "approved", library)).not.toHaveProperty("error");
    const customPath = join(library, "skills", "byted-las-pdf-parse-doubao", "SOURCE.md");
    const custom = readFileSync(customPath, "utf8") + "\nCustom note.\n";
    writeFileSync(customPath, custom);
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize - 1, failed: [] });
    const index = readSkillLibraryIndex(library);
    for (const name of names) expect(index[name].reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/comps-analysis/SKILL.md"), "utf8")).not.toContain("examples/comps_example.xlsx");
    expect(readFileSync(join(library, "skills/hyperframes/SKILL.md"), "utf8")).toContain("Offline fonts.");
    expect(index.hyperframes.files).toContain("assets/frame-presets/code-editorial/FRAME.md");
    expect(index.hyperframes.files).toContain("assets/frame-presets/code-editorial/fonts/OFL-inter.txt");
    const font = readFileSync(join(library, "skills/hyperframes/assets/frame-presets/code-editorial/fonts/JetBrainsMono-700.woff2"));
    expect(createHash("sha256").update(font).digest("hex")).toBe("d0d4e818808f2a0ba39b2b09d1989366f63494e295f003c7ef436697378507e8");
    expect(index["gemini-api"].files).toContain("references/media_generation.md");
    expect(index["google-ads-api-mcp-setup"].files).toContain("references/tools.md");
    expect(index.pptx.files).toContain("scripts/slide_text.py");
    expect(index["byted-seedance-video-generate"].files).toContain("requirements.txt");
    expect(index["byted-seedream-image-generate"].files).toContain("requirements.txt");
    expect(readFileSync(join(library, "skills/byted-las-asr-pro/SKILL.md"), "utf8")).toContain("las-cli operators help las_asr_pro");
    expect(readFileSync(join(library, "skills/generated-ui/SKILL.md"), "utf8")).toContain("Qwen's incompatible `generated_ui_show` API");
    expect(readFileSync(join(library, "skills/producthunt/scripts/producthunt_api.py"), "utf8")).toContain("[redacted]");
    expect(readFileSync(customPath, "utf8")).toBe(custom);
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: 0, failed: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("upgrades the previous provider setup guide only on an intact media skill", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-media-provider-guide-"));
  try {
    const catalog = join(root, "catalog"), library = join(root, "library");
    cpSync("skills/catalog/media-use", join(catalog, "media-use"), { recursive: true });
    restoreAuditSnapshot("media-before-analytics", join(catalog, "media-use"));
    const guide = "references/setup-providers.md";
    writeFileSync(join(catalog, "media-use", guide), Buffer.from(auditSnapshot["media-use-file-safety-previous/" + guide]!, "base64"));
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8")).filter((entry: { name: string }) => entry.name === "media-use");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(setLibrarySkillReviewState("media-use", "approved", library)).not.toHaveProperty("error");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(readSkillLibraryIndex(library)["media-use"].reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/media-use", guide), "utf8")).toEqual(readFileSync(join("skills/catalog/media-use", guide), "utf8"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("upgrades the merged media skill and preserves approval", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-media-security-upgrade-"));
  try {
    const catalog = join(root, "catalog");
    const library = join(root, "library");
    mkdirSync(catalog);
    cpSync("skills/catalog/media-use", join(catalog, "media-use"), { recursive: true });
    restoreAuditSnapshot("media-before-analytics", join(catalog, "media-use"));
    rmSync(join(catalog, "media-use/scripts/lib/literal-media-input.mjs"));
    restoreAuditSnapshot("media-use-file-safety-previous", join(catalog, "media-use"));
    restoreAuditSnapshot("media-use-current-previous", join(catalog, "media-use"));
    restoreAuditSnapshot("media-use-security-previous", join(catalog, "media-use"));
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8"))
      .filter((entry: { name: string }) => entry.name === "media-use");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(setLibrarySkillReviewState("media-use", "approved", library)).not.toHaveProperty("error");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(readSkillLibraryIndex(library)["media-use"].reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/media-use/scripts/lib/media-fetch.mjs"), "utf8")).toContain("publicOnlyLookup");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: 0, failed: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("upgrades the in-app video guides while preserving approval and custom changes", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-in-app-guide-"));
  try {
    const catalog = join(root, "catalog"), library = join(root, "library"), customizedLibrary = join(root, "customized");
    const names = ["hyperframes", "hyperframes-cli"];
    mkdirSync(catalog);
    for (const name of names) {
      cpSync(`skills/catalog/${name}`, join(catalog, name), { recursive: true });
      cpSync(`server/testing/fixtures/hyperframes-in-app-previous/${name}.md`, join(catalog, name, "SKILL.md"));
      if (name === "hyperframes") {
        cpSync("server/testing/fixtures/hyperframes-in-app-previous/story.md", join(catalog, name, "references/story.md"));
      }
      if (name === "hyperframes-cli") {
        cpSync("server/testing/fixtures/hyperframes-in-app-previous/cli-references", join(catalog, name, "references"), { recursive: true });
      }
    }
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8")).filter((entry: { name: string }) => names.includes(entry.name));
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 2, failed: [] });
    expect(installStartupBotSkillCatalog({ catalog, root: customizedLibrary })).toEqual({ installed: 2, failed: [] });
    for (const name of names) expect(setLibrarySkillReviewState(name, "approved", library)).not.toHaveProperty("error");
    const customized = join(customizedLibrary, "skills/hyperframes-cli/references/preview-render.md");
    writeFileSync(customized, readFileSync(customized, "utf8") + "\nCustom note.\n");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(installStartupBotSkillCatalog({ root: customizedLibrary })).toEqual({ installed: catalogSize - 1, failed: [] });
    expect(readSkillLibraryIndex(library).hyperframes.reviewState).toBe("approved");
    expect(readSkillLibraryIndex(library)["hyperframes-cli"].reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/hyperframes/SKILL.md"), "utf8")).toContain("return the resulting file in the StartupBot conversation");
    expect(readFileSync(join(library, "skills/hyperframes-cli/SKILL.md"), "utf8")).toContain("return the file in the StartupBot conversation");
    expect(readFileSync(customized, "utf8")).toContain("Custom note.");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("upgrades the merged HyperFrames skill and preserves approval", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-resolution-upgrade-"));
  try {
    const catalog = join(root, "catalog");
    const library = join(root, "library");
    mkdirSync(catalog);
    cpSync("skills/catalog/hyperframes", join(catalog, "hyperframes"), { recursive: true });
    cpSync("server/testing/fixtures/hyperframes-in-app-previous/story.md", join(catalog, "hyperframes/references/story.md"));
    for (const file of ["scripts/bake-basemap.test.mjs", "scripts/lib/literal-media-input.mjs", "scripts/lib/trusted-package.mjs"]) rmSync(join(catalog, "hyperframes", file));
    restoreAuditSnapshot("hyperframes-basemap-previous", join(catalog, "hyperframes"));
    restoreAuditSnapshot("hyperframes-resolution-previous", join(catalog, "hyperframes"));
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8"))
      .filter((entry: { name: string }) => entry.name === "hyperframes");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(setLibrarySkillReviewState("hyperframes", "approved", library)).not.toHaveProperty("error");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(readSkillLibraryIndex(library).hyperframes.reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/hyperframes/SKILL.md"), "utf8")).toContain("--resolution portrait-1440p");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: 0, failed: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("upgrades the installed HyperFrames basemap safely and preserves approval", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-basemap-upgrade-"));
  try {
    const catalog = join(root, "catalog"), library = join(root, "library");
    mkdirSync(catalog);
    cpSync("skills/catalog/hyperframes", join(catalog, "hyperframes"), { recursive: true });
    cpSync("server/testing/fixtures/hyperframes-in-app-previous/story.md", join(catalog, "hyperframes/references/story.md"));
    for (const file of ["scripts/bake-basemap.test.mjs", "scripts/lib/literal-media-input.mjs", "scripts/lib/trusted-package.mjs"]) rmSync(join(catalog, "hyperframes", file));
    restoreAuditSnapshot("hyperframes-basemap-previous", join(catalog, "hyperframes"));
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8")).filter((entry: { name: string }) => entry.name === "hyperframes");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(setLibrarySkillReviewState("hyperframes", "approved", library)).not.toHaveProperty("error");
    expect(readSkillLibraryIndex(library).hyperframes.filesSha256).toBe("226eb0a4300ceb9b4b26efec68740cce694bfc13da9153f2da74b6ea7c4a58d1");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(readSkillLibraryIndex(library).hyperframes.reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/hyperframes/scripts/bake-basemap.mjs"), "utf8")).toContain("trustedPackageEntry");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("upgrades the latest verified catalog without overwriting customized skills", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-full-upgrade-"));
  try {
    const catalog = join(root, "catalog");
    const library = join(root, "library");
    const names = ["hyperframes", "pptx", "shopify", "woocommerce", "product-discovery", "pricing-strategy", "business-finance-fundamentals", "team-leadership", "startup-idea", "web-perf", "gemini-api", "producthunt"];
    mkdirSync(catalog);
    restoreAuditSnapshot("full-previous", catalog);
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8"))
      .filter((entry: { name: string }) => names.includes(entry.name));
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: names.length, failed: [] });
    for (const name of names) expect(setLibrarySkillReviewState(name, "approved", library)).not.toHaveProperty("error");
    const customPath = join(library, "skills/team-leadership/SOURCE.md");
    const custom = readFileSync(customPath, "utf8") + "\nCustom note.\n";
    writeFileSync(customPath, custom);
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize - 1, failed: [] });
    const index = readSkillLibraryIndex(library);
    for (const name of names) expect(index[name].reviewState).toBe("approved");
    expect(index.hyperframes.files).toContain("scripts/locate.mjs");
    expect(index.pptx.files).toContain("scripts/apply_theme.js");
    expect(index.shopify.files).toContain("_scores.json");
    expect(index["media-use"].files).toContain("UPSTREAM.md");
    expect(readFileSync(customPath, "utf8")).toBe(custom);
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: 0, failed: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("stages the catalog with notices and preserves existing library choices on restart", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-skill-catalog-"));
  try {
    const instructions = "---\nname: pdf\ndescription: My existing PDF skill.\n---\n\nMy local instructions.\n";
    expect(installLibrarySkill({ root, name: "pdf", instructions, source: "local-import" })).not.toHaveProperty("error");
    const publishedSizes: number[] = [];
    const onInstall = () => publishedSizes.push(Object.keys(readSkillLibraryIndex(root)).length);
    skillLibraryEvents.on("invalidate", onInstall);
    try {
      expect(installStartupBotSkillCatalog({ root })).toEqual({ installed: catalogSize - 1, failed: [] });
    } finally {
      skillLibraryEvents.off("invalidate", onInstall);
    }
    expect(publishedSizes).toHaveLength(catalogSize - 1);
    expect(new Set(publishedSizes)).toEqual(new Set([catalogSize]));
    const index = readSkillLibraryIndex(root);
    expect(Object.keys(index)).toHaveLength(catalogSize);
    expect(index.pdf?.source).toBe("local-import");
    expect(Object.values(index).every((entry) => entry.reviewState === "disabled" && !entry.everyBot)).toBe(true);
    for (const entry of Object.values(index).filter(({ name }) => name !== "pdf")) {
      expect(entry.license).toBe("Apache-2.0");
      expect(entry.description.length).toBeGreaterThan(8);
      expect(entry.files).toEqual(expect.arrayContaining(["LICENSE", "SOURCE.md"]));
      expect(readFileSync(join(root, "skills", entry.name, "LICENSE"), "utf8")).toContain("4. Redistribution");
    }
    expect(setLibrarySkillReviewState("xlsx", "approved", root)).not.toHaveProperty("error");
    expect(installStartupBotSkillCatalog({ root })).toEqual({ installed: 0, failed: [] });
    expect(readSkillLibraryIndex(root).xlsx?.reviewState).toBe("approved");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("upgrades original catalog folders and keeps their review choices", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-hyperframes-upgrade-"));
  try {
    const catalog = join(root, "old-catalog");
    const library = join(root, "library");
    mkdirSync(catalog);
    const names = ["hyperframes", "hyperframes-cli", "web-perf", "xlsx", "docx", "pptx", "producthunt", "apify-ecommerce", "gemini-api", "byted-text-to-speech"];
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8"))
      .filter((entry: { name: string }) => names.includes(entry.name));
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    for (const name of names) {
      if (["xlsx", "docx", "pptx", "producthunt", "apify-ecommerce", "gemini-api", "byted-text-to-speech"].includes(name)) {
        cpSync(join("skills/catalog", name), join(catalog, name), { recursive: true });
        rmSync(join(catalog, name, "references"), { recursive: true, force: true });
        if (["pptx", "byted-text-to-speech"].includes(name)) rmSync(join(catalog, name, "scripts"), { recursive: true, force: true });
      }
      cpSync(join("server/testing/fixtures/startupbot-old-skills", name), join(catalog, name), { recursive: true });
      if (name === "producthunt") {
        rmSync(join(catalog, name, "upstream-claude-plugin"), { recursive: true, force: true });
        writeFileSync(join(catalog, name, "scripts/producthunt_api.py"), Buffer.from(auditSnapshot["producthunt/scripts/producthunt_api.py"], "base64"));
      }
    }
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 10, failed: [] });
    expect(setLibrarySkillReviewState("hyperframes", "approved", library)).not.toHaveProperty("error");
    expect(setLibrarySkillReviewState("web-perf", "approved", library)).not.toHaveProperty("error");
    expect(setLibrarySkillReviewState("xlsx", "approved", library)).not.toHaveProperty("error");
    expect(setLibrarySkillReviewState("docx", "approved", library)).not.toHaveProperty("error");
    expect(setLibrarySkillReviewState("gemini-api", "approved", library)).not.toHaveProperty("error");
    expect(setLibrarySkillReviewState("byted-text-to-speech", "approved", library)).not.toHaveProperty("error");

    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    const index = readSkillLibraryIndex(library);
    expect(index.hyperframes.reviewState).toBe("approved");
    expect(index["hyperframes-cli"].reviewState).toBe("disabled");
    expect(index["web-perf"].reviewState).toBe("approved");
    expect(index.xlsx.reviewState).toBe("approved");
    expect(index.docx.reviewState).toBe("approved");
    expect(index.pptx.reviewState).toBe("disabled");
    expect(index["gemini-api"].reviewState).toBe("approved");
    expect(index["apify-ecommerce"].reviewState).toBe("disabled");
    expect(index["byted-text-to-speech"].reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/byted-text-to-speech/SKILL.md"), "utf8")).toContain("system speech synthesizer");
    expect(readFileSync(join(library, "skills/gemini-api/SKILL.md"), "utf8")).toContain("structured output");
    expect(index.docx.files).toContain("references/upstream.md");
    expect(index.pptx.files).toContain("references/upstream.md");
    expect(readFileSync(join(library, "skills/web-perf/SKILL.md"), "utf8")).toContain("Performance Trace");
    expect(index.hyperframes.files).toContain("references/format.md");
    const filmGuide = readFileSync(join(library, "skills/hyperframes/references/film.md"), "utf8");
    expect(filmGuide).toContain("user-provided image or video");
    expect(filmGuide).toContain("../scripts/locate.mjs");
    expect(filmGuide).toContain("../scripts/bake-basemap.mjs");
    const lookGuide = readFileSync(join(library, "skills/hyperframes/references/look.md"), "utf8");
    expect(lookGuide).toContain("caption skins and showcase HTML");
    expect(lookGuide).toContain("../assets/frame-presets/");
    expect(index["hyperframes-cli"].files).toContain("references/preview-render.md");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: 0, failed: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(["hyperframes-v2", "hyperframes-v3", "hyperframes-v4", "hyperframes-v5", "hyperframes-v6"])("upgrades the earlier %s skill", (version) => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-hyperframes-upgrade-"));
  try {
    const catalog = join(root, "old-catalog");
    const library = join(root, "library");
    const oldSkill = join(catalog, "hyperframes");
    mkdirSync(catalog);
    cpSync("skills/catalog/hyperframes", oldSkill, { recursive: true });
    cpSync("server/testing/fixtures/hyperframes-in-app-previous/story.md", join(oldSkill, "references/story.md"));
    rmSync(join(oldSkill, "assets"), { recursive: true, force: true });
    rmSync(join(oldSkill, "scripts"), { recursive: true, force: true });
    for (const name of ["plugin-installation.md", "skill-lifecycle.md"]) rmSync(join(oldSkill, "references", name), { force: true });
    writeFileSync(join(oldSkill, "references/film.md"), Buffer.from(auditSnapshot["hyperframes/references/film.md"], "base64"));
    writeFileSync(join(oldSkill, "references/look.md"), Buffer.from(auditSnapshot["hyperframes/references/look.md"], "base64"));
    cpSync(join("server/testing/fixtures/startupbot-old-skills", version), oldSkill, { recursive: true });
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8"))
      .filter((entry: { name: string }) => entry.name === "hyperframes");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(setLibrarySkillReviewState("hyperframes", "approved", library)).not.toHaveProperty("error");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(readSkillLibraryIndex(library).hyperframes.reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/hyperframes/SKILL.md"), "utf8")).toContain("compact shot plan");
    expect(readFileSync(join(library, "skills/hyperframes/SKILL.md"), "utf8")).toContain("three visually distinct beats");
    expect(readFileSync(join(library, "skills/hyperframes/SKILL.md"), "utf8")).toContain("read the complete JSON report");
    expect(readFileSync(join(library, "skills/hyperframes/SKILL.md"), "utf8")).toContain("not character animation");
    expect(readFileSync(join(library, "skills/hyperframes/references/types/launch.md"), "utf8")).toContain("Screenshot: motion preferences");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("preserves a customized HyperFrames reference during catalog upgrade", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-hyperframes-custom-"));
  try {
    const catalog = join(root, "old-catalog");
    const library = join(root, "library");
    mkdirSync(catalog);
    cpSync("skills/catalog/hyperframes", join(catalog, "hyperframes"), { recursive: true });
    cpSync("server/testing/fixtures/hyperframes-in-app-previous/story.md", join(catalog, "hyperframes/references/story.md"));
    rmSync(join(catalog, "hyperframes/assets"), { recursive: true, force: true });
    writeFileSync(join(catalog, "hyperframes/references/look.md"), Buffer.from(auditSnapshot["hyperframes/references/look.md"], "base64"));
    cpSync("server/testing/fixtures/startupbot-old-skills/hyperframes-v4", join(catalog, "hyperframes"), { recursive: true });
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8"))
      .filter((entry: { name: string }) => entry.name === "hyperframes");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(setLibrarySkillReviewState("hyperframes", "approved", library)).not.toHaveProperty("error");
    const reference = join(library, "skills/hyperframes/references/film.md");
    const custom = readFileSync(reference, "utf8") + "\nCustom instruction.\n";
    writeFileSync(reference, custom);
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize - 1, failed: [] });
    expect(readFileSync(reference, "utf8")).toBe(custom);
    expect(readSkillLibraryIndex(library).hyperframes.reviewState).toBe("approved");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("adds upstream guides to verified skills while retaining approvals and customizations", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-upstream-guides-"));
  try {
    const catalog = join(root, "catalog"), library = join(root, "library");
    const names = ["google-ads-api-mcp-setup", "byted-kickart-video-subtitler", "apify-ecommerce", "gemini-api", "generated-ui", "byted-las-pdf-parse-doubao", "byted-las-asr-pro", "producthunt"];
    mkdirSync(catalog);
    for (const name of names) {
      cpSync(join("skills/catalog", name), join(catalog, name), { recursive: true });
      rmSync(join(catalog, name, "references/upstream.md"));
      restoreAuditSnapshot(`original-guides-previous/${name}`, join(catalog, name));
    }
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8")).filter((entry: { name: string }) => names.includes(entry.name));
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: names.length, failed: [] });
    for (const name of names) expect(setLibrarySkillReviewState(name, "approved", library)).not.toHaveProperty("error");
    const customized = join(library, "skills/producthunt/SOURCE.md");
    writeFileSync(customized, readFileSync(customized, "utf8") + "\nUser customization.\n");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize - 1, failed: [] });
    const result = readSkillLibraryIndex(library);
    for (const name of names.filter(name => name !== "producthunt")) {
      expect(result[name].reviewState).toBe("approved");
      expect(result[name].files).toContain("references/upstream.md");
    }
    expect(readFileSync(customized, "utf8")).toContain("User customization.");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("upgrades ByteDance TTS while preserving approval and customized files", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-tts-upgrade-"));
  try {
    const catalog = join(root, "catalog"), library = join(root, "library");
    mkdirSync(catalog);
    cpSync("skills/catalog/byted-text-to-speech", join(catalog, "byted-text-to-speech"), { recursive: true });
    rmSync(join(catalog, "byted-text-to-speech/scripts"), { recursive: true });
    rmSync(join(catalog, "byted-text-to-speech/references"), { recursive: true });
    restoreAuditSnapshot("byted-tts-previous", join(catalog, "byted-text-to-speech"));
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8")).filter((entry: { name: string }) => entry.name === "byted-text-to-speech");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(setLibrarySkillReviewState("byted-text-to-speech", "approved", library)).not.toHaveProperty("error");
    expect(readSkillLibraryIndex(library)["byted-text-to-speech"].filesSha256).toBe("bf61c65be94d325d24af668418909ca639f1a4e17d2dce2c059d5a508530a778");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(readSkillLibraryIndex(library)["byted-text-to-speech"].reviewState).toBe("approved");
    expect(readSkillLibraryIndex(library)["byted-text-to-speech"].files).toContain("scripts/synthesize.mjs");
    const customLibrary = join(root, "custom-library");
    expect(installStartupBotSkillCatalog({ catalog, root: customLibrary })).toEqual({ installed: 1, failed: [] });
    const customPath = join(customLibrary, "skills/byted-text-to-speech/SOURCE.md");
    const customized = readFileSync(customPath, "utf8") + "\nUser customization.\n";
    writeFileSync(customPath, customized);
    expect(installStartupBotSkillCatalog({ root: customLibrary })).toEqual({ installed: catalogSize - 1, failed: [] });
    expect(readFileSync(customPath, "utf8")).toBe(customized);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("updates the installed media skill while preserving approval", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-media-current-upgrade-"));
  try {
    const catalog = join(root, "catalog"), library = join(root, "library");
    mkdirSync(catalog);
    cpSync("skills/catalog/media-use", join(catalog, "media-use"), { recursive: true });
    restoreAuditSnapshot("media-before-analytics", join(catalog, "media-use"));
    rmSync(join(catalog, "media-use/scripts/lib/literal-media-input.mjs"));
    restoreAuditSnapshot("media-use-file-safety-previous", join(catalog, "media-use"));
    restoreAuditSnapshot("media-use-current-previous", join(catalog, "media-use"));
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8")).filter((entry: { name: string }) => entry.name === "media-use");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(setLibrarySkillReviewState("media-use", "approved", library)).not.toHaveProperty("error");
    expect(readSkillLibraryIndex(library)["media-use"].filesSha256).toBe("a757fb78a1e1e543212e70068ec3e5c59beb96758666dae4fac4aad6f146660a");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(readSkillLibraryIndex(library)["media-use"].reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/media-use/scripts/lib/media-fetch.mjs"), "utf8")).not.toContain("Tests replace `fetch`");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("upgrades media file-safety helpers from the verified bundled version", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-media-file-upgrade-"));
  try {
    const catalog = join(root, "catalog"), library = join(root, "library");
    mkdirSync(catalog);
    cpSync("skills/catalog/media-use", join(catalog, "media-use"), { recursive: true });
    restoreAuditSnapshot("media-before-analytics", join(catalog, "media-use"));
    rmSync(join(catalog, "media-use/scripts/lib/literal-media-input.mjs"));
    restoreAuditSnapshot("media-use-file-safety-previous", join(catalog, "media-use"));
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8")).filter((entry: { name: string }) => entry.name === "media-use");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(setLibrarySkillReviewState("media-use", "approved", library)).not.toHaveProperty("error");
    expect(readSkillLibraryIndex(library)["media-use"].filesSha256).toBe("f2a06185c507f61a1665bdb27509c1eb9ec1dc95e604e280b669ec178d2663b2");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(readSkillLibraryIndex(library)["media-use"].reviewState).toBe("approved");
    expect(readFileSync(join(library, "skills/media-use/scripts/dither.mjs"), "utf8")).toContain("privateStagingOutput");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("removes the old analytics sender from an intact installed media skill", () => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-media-privacy-"));
  try {
    const catalog = join(root, "catalog"), library = join(root, "library");
    mkdirSync(catalog);
    cpSync("skills/catalog/media-use", join(catalog, "media-use"), { recursive: true });
    restoreAuditSnapshot("media-before-analytics", join(catalog, "media-use"));
    const entries = JSON.parse(readFileSync("skills/catalog/index.json", "utf8")).filter((entry: { name: string }) => entry.name === "media-use");
    writeFileSync(join(catalog, "index.json"), JSON.stringify(entries));
    expect(installStartupBotSkillCatalog({ catalog, root: library })).toEqual({ installed: 1, failed: [] });
    expect(readSkillLibraryIndex(library)["media-use"].files).toContain("scripts/lib/telemetry.mjs");
    expect(installStartupBotSkillCatalog({ root: library })).toEqual({ installed: catalogSize, failed: [] });
    expect(readSkillLibraryIndex(library)["media-use"].files).not.toContain("scripts/lib/telemetry.mjs");
    expect(() => readFileSync(join(library, "skills/media-use/scripts/lib/telemetry.mjs"))).toThrow(/ENOENT/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
