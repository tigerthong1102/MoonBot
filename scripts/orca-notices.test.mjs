import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { parse } from "yaml";
import { rendererNotices } from "./bundle-notices.mjs";
import { shipServerNotices } from "./distribution-notices.mjs";

const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const license = read("public/licenses/orca.txt");

it("keeps Lovecast's complete upstream MIT grant in the source tree and desktop resources", () => {
  const expected = JSON.parse(read("compliance/policy.json")).notices["public/licenses/orca.txt"];
  expect(createHash("sha256").update(license).digest("hex")).toBe(expected);
  expect(license).toContain("Copyright (c) 2026 Lovecast Inc.");
  expect(read("third_party/orca/LICENSE")).toBe(license);
  expect(read("NOTICE")).toContain("stablyai/orca");
  const { extraResources } = parse(read("electron-builder.yml"));
  expect(extraResources).toContainEqual({ from: "public/licenses/orca.txt", to: "licenses/Orca-MIT.txt" });
  expect(extraResources).toContainEqual({ from: "third_party/orca/LICENSE", to: "licenses/orca-LICENSE.txt" });
});

it("ships the full Orca license with both the renderer and the standalone server", () => {
  const notices = "licenses/THIRD_PARTY_NOTICES.txt";
  const emitted = new Map();
  rendererNotices.generateBundle.call({
    getModuleIds: () => [],
    emitFile: ({ fileName, source }) => emitted.set(fileName, source),
  });
  expect(emitted.get(notices)).toContain(license);
  const dir = mkdtempSync(join(tmpdir(), "orca-notices-"));
  try {
    shipServerNotices(dir);
    expect(readFileSync(join(dir, notices), "utf8")).toContain(license);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
