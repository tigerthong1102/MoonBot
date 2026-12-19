// Modified for StartupBot.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";
import { locales } from "../src/locales/index.ts";

const retired = /\b(?:OpenMausBot|MausBot|Mausbot|SupaMaus|Supamaus)\b/;
const exceptions: Record<string, readonly string[]> = {
  // Persisted desktop-entry ownership marker and launcher folder used by earlier releases.
  "electron/app-install/launchers.mjs": ["X-OpenMausBot-LocalApp"],
  "electron/app-install/installer.mjs": ["MausBot Apps"],
  // Pairing records use this exact label for the separate Chrome extension.
  "electron/extension-grants.mjs": ["MausBot (Chrome)"],
  "shared/extension-login.ts": ["MausBot (Chrome)"],
  // Existing cache ownership must match the complete marker before reusing the directory.
  "server/bot-box/tool-caches.ts": ["Signature: 8a477f597d28d172789f06886806bc55\n# Made by OpenMausBot for its bots' tool caches (OMB_CACHE_ROOT). Everything here is downloaded again when missing.\n"],
  "electron/cloud-sync.mjs": ["MausBot"],
  "electron/cloud-sync-mark.mjs": [";OpenMausBot;"],
  "electron/desktop-server-auth.cjs": ["X-OpenMausBot-Desktop-Owner"],
  "electron/open-at-login.mjs": ["X-OpenMausBot-Lending=true"],
  "server/browser-engine-release.ts": ["https://github.com/milind-soni/OpenMausBot/releases/download/browser-engine-v0.36.0-omb.1/agent-browser-win32-x64-0.36.0-omb.1.exe"],
  "server/model-manifest/manifest.ts": ["https://raw.githubusercontent.com/milind-soni/OpenMausBot/main/server/model-manifest/model-manifest.json"],
  "src/lib/computer-messages.ts": ["The existing container was not created by OpenMausBot; recreate it"],
  "packages/phone-protocol/src/startupbot-brand.ts": ["MausBot", "OpenMausBot"],
  "packages/phone-protocol/src/phone-secret-envelope.ts": ["OpenMausBot phone credential v1"],
};

describe("StartupBot product text", () => {
  it("keeps retired product names out of all locale values, preserving translation keys", () => {
    const found: string[] = [];
    for (const [locale, catalog] of Object.entries(locales)) {
      for (const [key, value] of Object.entries(catalog)) {
        if (/OpenMausBot|MausBot|Mausbot|SupaMaus|Supamaus/.test(String(value))) found.push(`${locale}:${key}`);
      }
    }
    expect(found).toEqual([]);
  });

  it("permits old names only in bounded compatibility, attribution and OSS dependency literals", () => {
    const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" }).split("\n")
      .filter(file => (/^(?:src|server|electron|companion|relay|shared|packages\/phone-protocol\/src)\//.test(file) || file === "scripts/mcp-server.ts" ||
        ["skills/publish-to-netlify/deploy.mjs", "skills/wrap-api/mcp-stdio.mjs", "scripts/doctor.mjs",
          "scripts/generate-cua-sbom.mjs", "scripts/cua-linux-release.mjs", "cloudflare/control-plane/src/auth.ts", "cloudflare/control-plane/src/email.ts", "apps/ai-pilot/cloudflare-pilot-handoff.mjs"].includes(file))
        && /\.(?:[cm]?js|tsx?)$/.test(file) && !/(?:\.test\.|\.node-test\.|\/testing\/|\/test\/|\.d\.[cm]?ts$)/.test(file));
    const found: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (!retired.test(source) && !/\\[ux]/.test(source)) continue;
      const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
          const text = node.text;
          if (retired.test(text) && !exceptions[file]?.includes(text)) {
            const modulePath = (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)) && node.parent.moduleSpecifier === node;
            const attribution = /(?:copyright|licensed under|OpenMausBot-(?:LICENSE|NOTICE))/i.test(text);
            if (!modulePath && !attribution) found.push(`${file}:${ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1}: ${text}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }
    expect(found).toEqual([]);
  });

  it("identifies requests from the packager, skills and Git broker as StartupBot", () => {
    const agents = [
      ["scripts/cua-linux-release.mjs", "StartupBot-packager"],
      ["skills/publish-to-netlify/deploy.mjs", "StartupBot publish-to-netlify skill"],
      ["skills/wrap-api/mcp-stdio.mjs", "StartupBot wrap-api"],
      ["server/bot-box/broker-github.ts", "git/2.0 (startupbot-broker)"],
    ];
    for (const [file, userAgent] of agents) expect(readFileSync(file, "utf8")).toContain(userAgent);
  });

  it("labels the Linux Cua reports without relicensing MPL components", () => {
    const notices = readFileSync("third_party/cua-driver/THIRD_PARTY_NOTICES.md", "utf8");
    const html = readFileSync("third_party/cua-driver/THIRD_PARTY_LICENSES.html", "utf8");
    const generator = readFileSync("scripts/generate-cua-sbom.mjs", "utf8");
    for (const source of [notices, generator]) {
      expect(source).toContain("The MPL-2.0 components retain their own license.");
      expect(source).not.toMatch(retired);
    }
    expect(html).toContain("<title>StartupBot — Cua Driver third-party licenses</title>");
    expect(generator).toContain("<title>StartupBot — Cua Driver third-party licenses</title>");
  });

  it("uses StartupBot distribution and support metadata while retaining author attribution", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(pkg.homepage).toBe("https://startupbot.ai");
    expect(pkg.repository.url).toBe("https://github.com/tigerthong1102/MoonBot.git");
    expect(pkg.desktopName).toBe("ai.startupbot.desktop");
    expect(pkg.author.name).toBe("StartupBot");
    expect(readFileSync("NOTICE", "utf8")).toContain("Copyright 2026 Milind Soni");
    expect(readFileSync("src/lib/steel-body.ts", "utf8")).not.toContain("assets/mausbot-steel");
    expect(readFileSync("src/lib/analytics.ts", "utf8")).not.toContain("phc_m2hP39");
  });
});
