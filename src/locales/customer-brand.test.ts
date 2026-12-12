import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const directory = new URL(".", import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, directory), "utf8")) as Record<string, string>;

describe("customer-facing StartupBot command examples", () => {
  it("uses the rebranded CLI in every translated catalog and records changed English source hashes", () => {
    const english = read("en.json");
    const hashes = JSON.parse(readFileSync(new URL("source-hashes.json", directory), "utf8")) as {
      locales: Record<string, Record<string, string>>;
    };
    const commandKeys = [
      "settings.experimental.browserWindows",
      "browser.notInstalled",
      "remote.serverPairing.chatOnly",
      "botAccess.browser.windowsUnavailable",
      "serverError.auth.browserNotSignedIn",
      "native.connect.tailnetSilentDevices",
      "cliLogin.bodyHere",
      "cliLogin.bodyElsewhere",
      "organization.licenseExpired",
      "vm.perBot.deleteHint",
      "grokMove.connector.where",
    ];

    for (const key of commandKeys) {
      expect(english[key].toLowerCase(), key).toContain("startupbot");
      const expectedHash = createHash("sha256").update(english[key]).digest("hex");
      for (const locale of Object.keys(hashes.locales)) {
        if (hashes.locales[locale][key]) expect(hashes.locales[locale][key], `${locale}:${key}`).toBe(expectedHash);
      }
    }

    for (const filename of readdirSync(directory).filter((file) => file.endsWith(".json") && file !== "source-hashes.json")) {
      const catalog = read(filename);
      for (const [key, value] of Object.entries(catalog)) {
        expect(value, `${filename}:${key}`).not.toMatch(/\b(?:open\s*maus(?:bot)?|maus\s*bot)\b/i);
        expect(value.toLowerCase(), `${filename}:${key}`).not.toMatch(/\bopenmausbot\s+(?:pair|serve|login|browser|account|server)\b/);
      }
    }
  });

  it("shows StartupBot in packaged skill labels while preserving stable skill and storage identities", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../skills/openmausbot-docs/manifest.json", directory), "utf8")) as {
      id: string; name: string; description: string; triggerTerms: string[];
    };
    const guide = readFileSync(new URL("../../skills/openmausbot-docs/SKILL.md", directory), "utf8");
    const wrapper = readFileSync(new URL("../../skills/wrap-api/SKILL.md", directory), "utf8");
    const phoneTools = readFileSync(new URL("../../skills/phone-harness/agents/openai.yaml", directory), "utf8");

    expect(manifest).toMatchObject({ id: "openmausbot-docs", name: "StartupBot Docs" });
    expect(manifest.description).toContain("StartupBot");
    expect(manifest.triggerTerms).toContain("openmausbot");
    expect(guide).toContain("# StartupBot, documented");
    expect(guide).toContain("~/.openmausbot/");
    expect(guide).toContain("github.com/milind-soni/OpenMausBot");
    expect(wrapper).toContain("computer StartupBot runs on");
    expect(phoneTools).toContain("StartupBot's bundled physical Android phone tools");
  });

  it("keeps native launcher and installer display labels branded", () => {
    const android = readFileSync(new URL("../../android/app/src/main/res/values/strings.xml", directory), "utf8");
    const androidVi = readFileSync(new URL("../../android/app/src/main/res/values-vi/strings.xml", directory), "utf8");
    const iosProject = readFileSync(new URL("../../ios/project.yml", directory), "utf8");
    const desktopInstaller = readFileSync(new URL("../../electron-builder.yml", directory), "utf8");
    expect(android).toContain('<string name="app_name">StartupBot</string>');
    expect(androidVi).toContain('<string name="app_name">StartupBot</string>');
    expect(iosProject.match(/CFBundleDisplayName: StartupBot/g)?.length).toBeGreaterThan(0);
    expect(desktopInstaller).toContain("productName: StartupBot");
  });
});
