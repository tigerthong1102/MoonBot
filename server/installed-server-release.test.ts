import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startupbotRelease } from "../shared/startupbot-release.ts";
import { installedServerRelease } from "./installed-server-release.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it.each(["startupbot", "openmausbot"])("keeps the %s release identity when installing or restoring the same version", (name) => {
  const root = mkdtempSync(join(tmpdir(), "startupbot-package-"));
  roots.push(root);
  const manifest = join(root, "package.json");
  const info = { name, version: "1.0.0", bin: { [name]: "cli.js" }, repository: { url: "https://github.com/tigerthong1102/MoonBot.git" } };
  writeFileSync(manifest, JSON.stringify(info));
  mkdirSync(join(root, "dist-server"));
  for (const script of [join(root, "cli.js"), join(root, "dist-server", "openmausbot.js")]) {
    writeFileSync(script, "");
    expect(installedServerRelease(script)).toMatchObject({ packageName: name, version: "1.0.0",
      archiveUrl: `https://github.com/tigerthong1102/MoonBot/releases/download/v1.0.0/${name}-1.0.0.tgz` });
  }
  writeFileSync(manifest, JSON.stringify({ ...info, repository: { url: "https://example.test/unrelated" } }));
  expect(installedServerRelease(join(root, "cli.js"))).toBeNull();
});

it("keeps the 0.x release URL and gives new archives their StartupBot name", () => {
  expect(startupbotRelease("0.1.201")?.archiveUrl).toMatch(/\/openmausbot-0\.1\.201\.tgz$/);
  expect(startupbotRelease("1.0.0")?.archiveUrl).toMatch(/\/startupbot-1\.0\.0\.tgz$/);
  expect(startupbotRelease("1.0.0/other")).toBeNull();
});
