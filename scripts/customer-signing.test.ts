import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { parse } from "yaml";

describe("customer installers", () => {
  it("requires platform signing and keeps customer builds distinct from internal builds", () => {
    const customer = parse(readFileSync("electron-builder.customer.yml", "utf8"));
    expect(customer.extends).toBe("./electron-builder.yml");
    expect(customer.forceCodeSigning).toBe(true);
    expect(customer.dmg.sign).toBe(true);
    expect(customer.mac.identity).not.toBe("-");
    expect(customer.extraMetadata.name).toBe("startupbot");
    expect(customer.extraMetadata.version).toBeUndefined();
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(version).toMatch(/^[1-9]\d*\.\d+\.\d+$/);
  });

  it("uses one product version for desktop, Android and every iOS application target", () => {
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(parse(readFileSync("electron-builder.internal.yml", "utf8")).extraMetadata.version).toBeUndefined();
    const android = readFileSync("android/app/build.gradle.kts", "utf8");
    expect(android.match(/private val appVersionName = "([^"]+)"/)?.[1]).toBe(version);
    const ios = parse(readFileSync("ios/project.yml", "utf8"));
    expect(ios.settings.base.MARKETING_VERSION).toBe(version);
    for (const name of ["StartupBot", "StartupBotWidgets", "StartupBotShareExtension"]) {
      expect(ios.targets[name].settings.base.MARKETING_VERSION).toBeUndefined();
      expect(ios.targets[name].settings.base.CURRENT_PROJECT_VERSION).toBeUndefined();
    }
  });

  it("leaves Android Platform Tools to the operator on all desktop platforms", () => {
    const base = parse(readFileSync("electron-builder.yml", "utf8"));
    for (const platform of [base, base.mac, base.win, base.linux]) {
      expect(platform.extraResources).not.toContainEqual(expect.objectContaining({ to: "android-platform-tools" }));
    }
    expect(JSON.parse(readFileSync("package.json", "utf8")).scripts["package:prepare"]).not.toContain("build:android-tools");
  });

  it.skipIf(process.platform !== "darwin")("rejects an intact unsigned DMG", () => {
    const fixture = mkdtempSync(join(tmpdir(), "startupbot-signing-"));
    try {
      const source = join(fixture, "source");
      mkdirSync(source);
      writeFileSync(join(source, "example.txt"), "unsigned fixture");
      const dmg = join(fixture, "example.dmg");
      execFileSync("hdiutil", ["create", "-quiet", "-size", "8m", "-fs", "HFS+", "-srcfolder", source, dmg]);
      execFileSync("hdiutil", ["verify", dmg], { stdio: "ignore" });
      const result = spawnSync("bash", ["scripts/customer-mac.sh", "verify", dmg, "AB12345678"], { encoding: "utf8" });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/not signed/i);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(process.platform !== "win32")("rejects an EXE without the publisher signature", () => {
    const fixture = mkdtempSync(join(tmpdir(), "startupbot-signing-"));
    try {
      const file = join(fixture, "StartupBot-setup.exe");
      writeFileSync(file, "unsigned fixture");
      const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", "scripts/customer-windows.ps1", "verify", "-Thumbprint", "A".repeat(40), "-Installer", file], { encoding: "utf8" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Expected a trusted signature");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("desktop update manifests", () => {
  const version = JSON.parse(readFileSync("package.json", "utf8")).version;
  const publisher = "CN=Test Publisher";
  for (const platform of ["darwin", "win32"]) {
    for (const arch of ["arm64", "x64"]) {
      it(`binds ${platform}-${arch} to the expected feed, file and bytes`, () => {
        const root = mkdtempSync(join(tmpdir(), "startupbot-update-manifest-"));
        try {
          const mac = platform === "darwin";
          const channel = `stable-${arch}`;
          const feed = mac ? "https://startupbot.ai/updates/macos/" : "https://github.com/tigerthong1102/MoonBot/releases/latest/download";
          const file = `StartupBot-${version}-${arch}${mac ? ".zip" : "-setup.exe"}`;
          const manifest = join(root, channel + (mac ? "-mac.yml" : ".yml"));
          const bytes = Buffer.from("signed fixture");
          const entry = { url: file, sha512: createHash("sha512").update(bytes).digest("base64"), size: bytes.length };
          writeFileSync(join(root, file), bytes);
          writeFileSync(manifest, JSON.stringify({ version, files: [entry, { url: "other" }] }));
          const config = (url: string, name = publisher) => writeFileSync(join(root, "app-update.yml"),
            JSON.stringify({ provider: "generic", channel, url, publisherName: name }));
          const verify = () => spawnSync(process.execPath, ["scripts/desktop-update-manifest.mjs", root, platform, arch, root],
            { encoding: "utf8", env: { ...process.env, STARTUPBOT_SIGNED_PUBLISHER: publisher } });
          config("https://example.invalid/");
          expect(verify().stderr).toContain("differs from the release channel");
          if (!mac) {
            config(feed, "CN=Other");
            expect(verify().stderr).toContain("publisher differs");
          }
          config(feed);
          const ok = verify();
          expect(ok.status, ok.stderr).toBe(0);
          expect(parse(readFileSync(manifest, "utf8"))).toEqual({ version, files: [entry], path: file, sha512: entry.sha512 });
          writeFileSync(join(root, file), Buffer.alloc(bytes.length));
          expect(verify().stderr).toContain("does not match the signed artifact");
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }, 30_000);
    }
  }
});
