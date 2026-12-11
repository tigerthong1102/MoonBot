import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync, linkSync } from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { build as bundle } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import { buildWindowsTeamHelper, stageWindowsTeamHelper } from "./package-windows-team-helper.mjs";

const require = createRequire(import.meta.url);
let scratch;
function fixture() {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "team-helper-package-")));
  const build = join(scratch, "build"), installed = join(scratch, "installed");
  mkdirSync(build);
  mkdirSync(installed);
  const compiled = join(scratch, "compiled.exe");
  writeFileSync(compiled, "compiled fixture");
  buildWindowsTeamHelper(build, compiled);
  const load = directory => require(join(directory, "team-directory-pin.cjs"));
  linkSync(join(build, "team-directory-pin.cjs"), join(installed, "team-directory-pin.cjs"));
  return { build, installed, load };
}
afterEach(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

describe("packaged Windows directory helper", () => {
  it("binds the standalone and installed executables to the exact bytes at their own locations", async () => {
    const { build, installed, load } = fixture();
    const pristine = readFileSync(join(build, "team-directory-pin.cjs"));
    const unsigned = load(build)();
    expect(unsigned).toBe(join(build, "team-directory-pin.exe"));
    await stageWindowsTeamHelper(build, installed, path => {
      expect(readFileSync(path, "utf8")).toBe("compiled fixture");
      writeFileSync(path, "compiled fixture with signature");
    });
    expect(readFileSync(join(build, "team-directory-pin.cjs"))).toEqual(pristine);
    const verified = load(installed);
    const target = verified();
    expect(target).toBe(join(installed, "team-directory-pin.exe"));
    expect(readFileSync(target, "utf8")).toBe("compiled fixture with signature");
    writeFileSync(target, readFileSync(unsigned));
    expect(() => verified()).toThrow(/integrity check/);
    rmSync(target);
    expect(() => verified()).toThrow(/ENOENT/);
  });

  it("uses the verified sibling for the packaged bounded read and denies changed bytes before launch", async () => {
    const { build } = fixture();
    await bundle({
      entryPoints: ["server/host/team-files-windows.ts"], outfile: join(build, "pins.mjs"),
      bundle: true, format: "esm", platform: "node", define: { __STARTUPBOT_BUNDLED_WINDOWS_PINS__: "true" },
    });
    writeFileSync(join(build, "probe.mjs"), `
      import assert from "node:assert/strict";
      import childProcess from "node:child_process";
      import { syncBuiltinESMExports } from "node:module";
      import { fileURLToPath } from "node:url";
      import { writeFileSync } from "node:fs";
      const helper = fileURLToPath(new URL("./team-directory-pin.exe", import.meta.url));
      let calls = 0;
      childProcess.execFileSync = (program, args) => {
        assert.equal(program, helper);
        assert.deepEqual(args, ["read"]);
        calls++;
        return Buffer.from([1, 0, 0, 0, 65]);
      };
      syncBuiltinESMExports();
      const { readWindowsTeamFiles } = await import("./pins.mjs");
      const read = () => readWindowsTeamFiles("fixture", ["note"], 32);
      assert.equal(read()[0].toString(), "A");
      writeFileSync(helper, "changed");
      assert.throws(read, /integrity check/);
      assert.equal(calls, 1);
    `);
    execFileSync(process.execPath, [join(build, "probe.mjs")], { cwd: scratch });
  });

  it("rejects a changed build before signing and propagates a signer failure", async () => {
    const { build, installed } = fixture();
    const target = join(build, "team-directory-pin.exe");
    writeFileSync(target, "changed fixture");
    const failSigning = () => { throw new Error("signer unavailable"); };
    await expect(stageWindowsTeamHelper(build, installed, failSigning)).rejects.toThrow(/does not match/);
    writeFileSync(target, "compiled fixture");
    await expect(stageWindowsTeamHelper(build, installed, failSigning)).rejects.toThrow("signer unavailable");
    await stageWindowsTeamHelper(build, installed, () => {});
    expect(readFileSync(join(installed, "team-directory-pin.exe"), "utf8")).toBe("compiled fixture");
  });
});
