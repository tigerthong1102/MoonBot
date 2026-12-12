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
    ];

    for (const key of commandKeys) {
      expect(english[key], key).toContain("startupbot");
      const expectedHash = createHash("sha256").update(english[key]).digest("hex");
      for (const locale of Object.keys(hashes.locales)) {
        if (hashes.locales[locale][key]) expect(hashes.locales[locale][key], `${locale}:${key}`).toBe(expectedHash);
      }
    }

    for (const filename of readdirSync(directory).filter((file) => file.endsWith(".json") && file !== "source-hashes.json")) {
      const catalog = read(filename);
      for (const [key, value] of Object.entries(catalog)) {
        expect(value.toLowerCase(), `${filename}:${key}`).not.toMatch(/\bopenmausbot\s+(?:pair|serve|login|browser|account|server)\b/);
      }
    }
  });
});
