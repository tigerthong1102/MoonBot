// Modified for StartupBot.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { engineRendererGuard } from "./verify-engine-payload.mjs";
import { afterEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const temporaryDirectories = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Every package the server loads at runtime through nativeRequire, which the bundle cannot include. */
function nativelyRequired() {
  const names = new Set();
  for (const file of readdirSync(join(root, "server"), { recursive: true })) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    for (const [, name] of readFileSync(join(root, "server", file), "utf8").matchAll(/nativeRequire\([^)]*\)\(\s*"([^"]+)"\s*\)/g)) names.add(name);
  }
  return [...names].sort();
}

describe("packaged native modules", () => {
  it("finds the Data engine, chart rendering and 1Password loads in the server", () => {
    expect(nativelyRequired()).toEqual(["@1password/sdk", "@duckdb/node-api", "@resvg/resvg-js"]);
  });

  it("declares every natively required package in the npm manifest at the app's exact pin", () => {
    const checkout = mkdtempSync(join(tmpdir(), "omb-npm-package-"));
    temporaryDirectories.push(checkout);
    const pins = Object.fromEntries(nativelyRequired().map((name, i) => [name, `9.9.${i}`]));
    writeFileSync(join(checkout, "package.json"), JSON.stringify({ version: "0.0.1", dependencies: { ...pins, "@anthropic-ai/claude-agent-sdk": "0.3.321", react: "19.0.0" } }));
    const claude = join(checkout, "node_modules", "@anthropic-ai", "claude-agent-sdk");
    mkdirSync(join(claude, "node_modules", "@anthropic-ai", "claude-agent-sdk-linux-x64"), { recursive: true });
    writeFileSync(join(claude, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", version: "0.3.321" }));
    writeFileSync(join(claude, "sdk.mjs"), "export const fixture = true;");
    writeFileSync(join(claude, "LICENSE.md"), "test licence");
    for (const file of ["dist-server/index.js", "dist-server/openmausbot.js", "dist/index.html", "LICENSE"]) {
      mkdirSync(join(checkout, file, ".."), { recursive: true });
      writeFileSync(join(checkout, file), "");
    }
    const notices = ["NOTICE", "THIRD_PARTY_NOTICES"];
    for (const file of notices) copyFileSync(join(root, file), join(checkout, file));
    mkdirSync(join(checkout, "scripts"));
    for (const file of ["build-npm-package.mjs", "verify-engine-payload.mjs"]) copyFileSync(join(root, "scripts", file), join(checkout, "scripts", file));
    execFileSync(process.execPath, [join(checkout, "scripts", "build-npm-package.mjs")], { stdio: "pipe" });
    const manifest = JSON.parse(readFileSync(join(checkout, "release", "npm", "package.json"), "utf8"));
    expect(manifest.dependencies).toEqual(pins);
    const published = join(checkout, "release", "npm");
    expect(existsSync(join(published, "vendor"))).toBe(false);
    expect(manifest.imports).toBeUndefined();
    const stale = join(checkout, "dist-server", "stale", "@cursor", "sdk");
    mkdirSync(stale, { recursive: true });
    expect(() => execFileSync(process.execPath, [join(checkout, "scripts", "build-npm-package.mjs")], { stdio: "pipe" })).toThrow(/External engine payload/);
    for (const file of notices) {
      expect(manifest.files).toContain(file);
      expect(readFileSync(join(published, file))).toEqual(readFileSync(join(root, file)));
    }
  });

  it.each(["@anthropic-ai/claude-agent-sdk", "@cursor/sdk"])("rejects a real Vite renderer build importing %s", async name => {
    const checkout = mkdtempSync(join(tmpdir(), "startupbot-renderer-package-"));
    temporaryDirectories.push(checkout);
    const sdk = join(checkout, "node_modules", name);
    mkdirSync(sdk, { recursive: true });
    writeFileSync(join(sdk, "package.json"), JSON.stringify({ name, type: "module", main: "./index.js" }));
    writeFileSync(join(sdk, "index.js"), "export const fixture = true;");
    writeFileSync(join(checkout, "main.js"), `import { fixture } from "${name}"; console.log(fixture);`);
    const config = { root: checkout, configFile: false, plugins: [engineRendererGuard], logLevel: "silent",
      build: { write: false, rollupOptions: { input: join(checkout, "main.js") } } };
    await expect(build(config)).rejects.toThrow(/External engine payload/);
    writeFileSync(join(checkout, "main.js"), "console.log('ordinary renderer');");
    await expect(build(config)).resolves.toBeDefined();
  });

  it("stages the native tree in the Podman image where the server looks for it", () => {
    const text = readFileSync(join(root, "deploy", "podman", "Containerfile"), "utf8");
    expect(text.indexOf("RUN node scripts/prepare-duckdb.mjs")).toBeGreaterThan(text.indexOf("COPY . ."));
    expect(text).toMatch(/^COPY --from=build \S+ \/src\/dist-native\/duckdb\/linux-x64 \.\/duckdb$/m);
    expect(text).toMatch(/^WORKDIR \/app$/m);
    expect(text).toMatch(/\bOMB_DUCKDB_DIR=\/app\/duckdb\b/);
  });
});
