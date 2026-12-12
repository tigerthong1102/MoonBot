// Only the SSH E2E harness imports this. Production installation always uses the validated release URL.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startupbotRelease } from "../../shared/startupbot-release.mjs";

export const ARCHIVES_DIR = "/tmp/startupbot-ssh-archives";

/** Package the current branch's assembled server. Earlier fixture versions change only its two version manifests. */
export function prepareArchives(home, versions) {
  const assembled = fileURLToPath(new URL("../../release/npm/", import.meta.url));
  const stage = join(home, "package");
  const output = join(home, "archives");
  mkdirSync(output);
  cpSync(assembled, stage, { recursive: true });
  const manifestFile = join(stage, "package.json"), bundleFile = join(stage, "dist-server", "package.json");
  const originalManifest = readFileSync(manifestFile), originalBundle = readFileSync(bundleFile);
  const manifest = JSON.parse(originalManifest.toString()), bundle = JSON.parse(originalBundle.toString());
  assert.equal(manifest.name, "startupbot");
  assert.equal(manifest.bin?.startupbot, "cli.js");
  assert.equal(manifest.bin?.openmausbot, "cli.js");
  assert.equal(manifest.repository?.url, "https://github.com/tigerthong1102/MoonBot.git");
  assert.equal(bundle.version, manifest.version);
  assert.equal(versions.at(-1), manifest.version);
  for (const version of versions) {
    const release = startupbotRelease(version);
    assert.ok(release);
    const archive = basename(new URL(release.archiveUrl).pathname);
    const packageName = archive.split("-")[0];
    const fixture = { ...manifest, name: packageName, version, bin: packageName === "openmausbot" ? { openmausbot: "cli.js" } : manifest.bin };
    const current = version === manifest.version;
    writeFileSync(manifestFile, current ? originalManifest : JSON.stringify(fixture));
    writeFileSync(bundleFile, current ? originalBundle : JSON.stringify({ ...bundle, version }));
    const fileName = execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--silent", "--pack-destination", output], { cwd: stage, encoding: "utf8" }).trim();
    assert.equal(fileName, archive);
    const packed = JSON.parse(execFileSync("tar", ["-xOf", join(output, fileName), "package/package.json"], { encoding: "utf8" }));
    assert.deepEqual(packed, fixture);
    if (current) {
      for (const file of ["package.json", "dist-server/package.json", "cli.js", "dist-server/openmausbot.js", "dist-server/index.js", "dist/index.html"]) {
        const delivered = execFileSync("tar", ["-xOf", join(output, fileName), "package/" + file], { maxBuffer: 64 * 1024 * 1024 });
        const digest = data => createHash("sha256").update(data).digest("hex");
        assert.equal(digest(delivered), digest(readFileSync(join(assembled, file))), file);
      }
    }
  }
  return output;
}

/** Assert the origin and tag from the real SSH script before supplying the equivalent local archive to npm. */
export function withLocalArchives(client) {
  return { ...client, run(target, script, options) {
    if (script.includes("npm install")) {
      const version = /^VERSION='([^']+)'$/m.exec(script)?.[1];
      const release = startupbotRelease(version);
      assert.ok(release, "SSH script must identify an exact candidate release");
      const line = `ARCHIVE='${release.archiveUrl}'`;
      assert.ok(script.split("\n").includes(line), "SSH script must request the matching fork archive");
      assert.ok(script.includes('npm install --prefix "$APP.partial" "$ARCHIVE"'), "SSH npm must install the validated archive");
      assert.doesNotMatch(script, /npm view/);
      script = script.replace(line, `ARCHIVE='${ARCHIVES_DIR}/${basename(new URL(release.archiveUrl).pathname)}'`);
    }
    return client.run(target, script, options);
  } };
}
