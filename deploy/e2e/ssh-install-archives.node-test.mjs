import assert from "node:assert/strict";
import test from "node:test";
import { installScript } from "../../electron/server-install-plan.mjs";
import { ARCHIVES_DIR, withLocalArchives } from "./ssh-install-archives.mjs";

test("the disposable SSH transport substitutes an archive only after checking the production target", () => {
  const calls = [];
  const capture = withLocalArchives({ run: (_target, script) => calls.push(script) });
  const source = installScript({ version: "2.1.0", platform: "linux-x64" });
  const original = "https://github.com/tigerthong1102/MoonBot/releases/download/v2.1.0/openmausbot-2.1.0.tgz";
  assert.ok(source.includes(original));
  assert.ok(!source.includes(ARCHIVES_DIR));
  for (const changed of [
    source.replace(original, "https://example.test/another.tgz"),
    source.replace(original, original.replace("download/v2.1.0", "download/v2.1.1")),
    source.replace('"$ARCHIVE" --no-audit', '"another-package" --no-audit'),
  ]) assert.throws(() => capture.run("fixture", changed));
  assert.equal(calls.length, 0);
  capture.run("fixture", source);
  assert.equal(calls[0], source.replace(original, ARCHIVES_DIR + "/openmausbot-2.1.0.tgz"));
});
