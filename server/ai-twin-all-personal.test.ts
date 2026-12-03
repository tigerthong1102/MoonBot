import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAiTwinStore } from "./ai-twin.ts";

it("requires explicit consent, preserves it across current writes and fails closed after old-version edits", () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-personal-scope-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    let { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    expect(view.controls?.allPersonal).toBeUndefined();
    view = store.setAllPersonal({ id: view.twin!.id, revision: view.twin!.revision, enabled: true });
    expect(view.controls?.allPersonal).toBe(true);
    expect(() => store.setLearning({ id: view.twin!.id, revision: view.twin!.revision, thread: "source", enabled: false })).toThrow();
    view = store.update({ ...view.twin!, name: "Twin", style: "", paused: false });
    expect(createAiTwinStore(directory, "fixture").get().controls?.allPersonal).toBe(true);
    const path = join(directory, "ai-twin", "profile.json");
    const profile = JSON.parse(readFileSync(path, "utf8"));
    expect(profile.allPersonal).toBeUndefined();
    profile.twin.revision++;
    writeFileSync(path, JSON.stringify(profile), { mode: 0o600 });
    expect(store.get().controls?.allPersonal).toBeUndefined();
    view = store.get();
    view = store.setAllPersonal({ id: view.twin!.id, revision: view.twin!.revision, enabled: true });
    view = store.setAllPersonal({ id: view.twin!.id, revision: view.twin!.revision, enabled: false });
    expect(store.get().controls?.allPersonal).toBeUndefined();
    store.delete({ id: view.twin!.id, revision: view.twin!.revision });
    expect(store.get().twin).toBeNull();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("refuses a symlinked permission file", () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-personal-scope-link-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const scope = join(directory, "ai-twin", "personal-scope.json");
    const target = join(directory, "target.json");
    writeFileSync(target, JSON.stringify({ twin: view.twin!.id, revision: view.twin!.revision, enabled: true }), { mode: 0o600 });
    rmSync(scope);
    symlinkSync(target, scope);
    expect(store.get().controls?.allPersonal).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
