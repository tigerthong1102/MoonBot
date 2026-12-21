// Modified for StartupBot.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { cliCommand, cliPrefix, quoteCliArgument } from "./cli-invocation.ts";

describe("cliPrefix", () => {
  it("quotes explicit arguments for the active shell", () => {
    expect(quoteCliArgument("/a path/o'k")).toBe(process.platform === "win32" ? "'/a path/o''k'" : "'/a path/o'\\''k'");
  });
  it("uses the exact archive for a recognized cached package and never resolves a legacy prefix through npm", () => {
    const root = mkdtempSync(join(tmpdir(), "startupbot-cli-"));
    try {
      const pkg = join(root, "_npx", "1", "node_modules", "openmausbot");
      mkdirSync(pkg, { recursive: true });
      const wrapper = join(pkg, "cli.js");
      writeFileSync(wrapper, "");
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "openmausbot", version: "1.2.3", bin: { openmausbot: "cli.js" }, repository: { url: "https://github.com/tigerthong1102/MoonBot.git" } }));
      const local = cliCommand("pair", {}, wrapper);
      expect(local).toContain("node '");
      expect(local).toContain("cli.js' pair");
      expect(local).not.toMatch(/--package=|github/);
      const archive = "https://github.com/tigerthong1102/MoonBot/releases/download/v1.2.3/openmausbot-1.2.3.tgz";
      writeFileSync(join(root, "_npx", "1", "package-lock.json"), JSON.stringify({ packages: { "node_modules/openmausbot": { version: "1.2.3", resolved: archive } } }));
      expect(cliCommand("pair", {}, wrapper)).toBe("npx --package=https://github.com/tigerthong1102/MoonBot/releases/download/v1.2.3/openmausbot-1.2.3.tgz openmausbot pair");
      expect(cliCommand("pair", { OMB_CLI_PREFIX: "npx openmausbot" }, "/missing")).toBe("startupbot pair");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("prints commands the way the CLI was started", () => {
    expect(cliPrefix({}, "/home/me/.npm/_npx/1a2b/node_modules/openmausbot/dist-server/openmausbot.js")).toBe("startupbot");
    expect(cliPrefix({ npm_command: "exec" }, "/repo/node_modules/vitest/vitest.mjs"), "another tool run by npx").toBe("startupbot");
    expect(cliPrefix({ npm_lifecycle_event: "omb" }, "/repo/server/openmausbot.ts")).toBe("pnpm startupbot");
    expect(cliPrefix({ npm_lifecycle_event: "startupbot" })).toBe("pnpm startupbot");
    expect(cliPrefix({ OMB_CLI_PREFIX: "docker compose exec omb openmausbot" }, "/app/dist-server/openmausbot.js")).toBe("docker compose exec omb openmausbot");
    expect(cliPrefix({}, "/usr/lib/node_modules/openmausbot/dist-server/openmausbot.js")).toBe("startupbot");
    expect(cliCommand("pair", {}, "C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\9\\node_modules\\openmausbot\\x.js")).toBe("startupbot pair");
    expect(cliCommand("login", { OMB_CLI_PREFIX: "$& $' $$ $`" })).toBe("$& $' $$ $` login");
  });
});
