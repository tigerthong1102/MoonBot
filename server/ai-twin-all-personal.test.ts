import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as atomic from "./atomic.ts";
import { aliasFingerprint, createAiTwinStore } from "./ai-twin.ts";

it("requires explicit consent, preserves it across current writes and fails closed after old-version edits", async () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-personal-scope-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    let { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    expect(view.controls?.allPersonal).toBeUndefined();
    view = store.setAllPersonal({ id: view.twin!.id, revision: view.twin!.revision, enabled: true });
    expect(view.controls?.allPersonal).toBe(true);
    expect(() => store.setLearning({ id: view.twin!.id, revision: view.twin!.revision, thread: "source", enabled: false })).toThrow();
    view = await store.update({ ...view.twin!, name: "Twin", style: "", paused: false }, async () => true);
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

it("preserves the old revision if preparing the scope fails", () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-personal-scope-failure-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const write = atomic.writeFileAtomic;
    const spy = vi.spyOn(atomic, "writeFileAtomic").mockImplementation((path, ...args) => {
      if (String(path).endsWith("personal-scope.json")) throw new Error("fixture write failure");
      return write(path, ...args);
    });
    try { expect(() => store.setAllPersonal({ id: view.twin!.id, revision: view.twin!.revision, enabled: true })).toThrow(); }
    finally { spy.mockRestore(); }
    const afterFailure = store.get();
    expect(afterFailure.twin!.revision).toBe(view.twin!.revision);
    expect(afterFailure.controls?.allPersonal).toBeUndefined();
    const profilePath = join(directory, "ai-twin", "profile.json");
    const profile = JSON.parse(readFileSync(profilePath, "utf8"));
    profile.twin.revision++;
    writeFileSync(profilePath, JSON.stringify(profile), { mode: 0o600 });
    expect(store.get().controls?.allPersonal).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("does not commit deletion if revoking the scope fails", () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-personal-delete-failure-"));
  try {
    const onWrite = vi.fn();
    const store = createAiTwinStore(directory, "fixture", undefined, onWrite);
    let { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    view = store.setAllPersonal({ id: view.twin!.id, revision: view.twin!.revision, enabled: true });
    onWrite.mockClear();
    const write = atomic.writeFileAtomic;
    const spy = vi.spyOn(atomic, "writeFileAtomic").mockImplementation((path, ...args) => {
      if (String(path).endsWith("personal-scope.json")) throw new Error("fixture scope failure");
      return write(path, ...args);
    });
    try { expect(() => store.delete({ id: view.twin!.id, revision: view.twin!.revision })).toThrow("fixture scope failure"); }
    finally { spy.mockRestore(); }
    expect(store.get().twin?.id).toBe(view.twin!.id);
    expect(store.get().controls?.allPersonal).toBe(true);
    expect(onWrite).not.toHaveBeenCalled();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("keeps both the old profile and grant if the commit rename fails", () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-personal-profile-failure-"));
  try {
    const onWrite = vi.fn();
    const store = createAiTwinStore(directory, "fixture", undefined, onWrite);
    let { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    view = store.setAllPersonal({ id: view.twin!.id, revision: view.twin!.revision, enabled: true });
    onWrite.mockClear();
    const spy = vi.spyOn(atomic, "renameWithRetry").mockImplementation(() => { throw new Error("fixture rename failure"); });
    try { expect(() => store.delete({ id: view.twin!.id, revision: view.twin!.revision })).toThrow("fixture rename failure"); }
    finally { spy.mockRestore(); }
    expect(store.get().twin).toEqual(view.twin);
    expect(store.get().controls?.allPersonal).toBe(true);
    expect(onWrite).not.toHaveBeenCalled();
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
    rmSync(scope, { force: true });
    symlinkSync(target, scope);
    expect(store.get().controls?.allPersonal).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("does not write the scope file for unrelated edits without an active grant", async () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-personal-unrelated-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const write = atomic.writeFileAtomic;
    const spy = vi.spyOn(atomic, "writeFileAtomic").mockImplementation((path, ...args) => {
      if (String(path).endsWith("personal-scope.json")) throw new Error("fixture scope failure");
      return write(path, ...args);
    });
    try {
      const updated = await store.update({ ...view.twin!, name: "Renamed", style: "", paused: false }, async () => true);
      expect(updated.twin?.name).toBe("Renamed");
      store.delete({ id: updated.twin!.id, revision: updated.twin!.revision });
      expect(store.get().twin).toBeNull();
    } finally { spy.mockRestore(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("keeps a failed grant inactive after restart and an old writer publishes identical profile bytes", () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-personal-atomic-restart-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    let candidate = "";
    const spy = vi.spyOn(atomic, "renameWithRetry").mockImplementation(staged => {
      candidate = readFileSync(staged, "utf8");
      throw new Error("interrupted before commit");
    });
    try {
      expect(() => store.setAllPersonal({ id: view.twin!.id, revision: view.twin!.revision, enabled: true })).toThrow("interrupted before commit");
    } finally { spy.mockRestore(); }
    expect(createAiTwinStore(directory, "fixture").get()).toEqual(view);
    atomic.writeFileAtomic(join(directory, "ai-twin", "profile.json"), candidate, { mode: 0o600 });
    expect(createAiTwinStore(directory, "fixture").get().controls?.allPersonal).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("retires a legacy grant that cannot prove which profile bytes the owner approved", () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-personal-legacy-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Original", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const profilePath = join(directory, "ai-twin", "profile.json");
    const scope = join(directory, "ai-twin", "personal-scope.json");
    atomic.writeFileAtomic(scope, JSON.stringify({ twin: view.twin!.id, revision: view.twin!.revision, enabled: true }), { mode: 0o600 });
    const profile = JSON.parse(readFileSync(profilePath, "utf8"));
    profile.twin.name = "Edited by older client";
    atomic.writeFileAtomic(profilePath, JSON.stringify(profile), { mode: 0o600 });
    const restarted = createAiTwinStore(directory, "fixture").get();
    expect(restarted.twin?.name).toBe("Edited by older client");
    expect(restarted.controls?.allPersonal).toBeUndefined();
    expect(JSON.parse(readFileSync(scope, "utf8"))).toEqual({});
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("keeps consent bound to the migrated profile if the following revocation fails", () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-alias-scope-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const created = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() }).view;
    const saved = store.saveLesson({ ...created.twin!, question: "Payment terms?", answer: "Within 30 days.", saveAsLesson: true });
    const granted = store.setAllPersonal({ ...saved.twin!, enabled: true });
    const lesson = JSON.parse(readFileSync(join(directory, "ai-twin", "profile.json"), "utf8")).twin.lessons[0];
    const twin = granted.twin!;
    writeFileSync(join(directory, "ai-twin", "aliases.json"), JSON.stringify({
      schemaVersion: 1, workspace: "fixture", twinId: twin.id, revision: twin.revision,
      entries: [{ lessonId: lesson.id, fingerprint: aliasFingerprint(lesson), aliases: ["Terms?"] }],
    }), { mode: 0o600 });
    const rename = atomic.renameWithRetry;
    const failure = vi.spyOn(atomic, "renameWithRetry").mockImplementationOnce(rename).mockImplementationOnce(() => { throw new Error("interrupted"); });
    try { expect(() => store.setAllPersonal({ ...twin, enabled: false })).toThrow("interrupted"); }
    finally { failure.mockRestore(); }
    const restarted = createAiTwinStore(directory, "fixture");
    expect(restarted.get().controls?.allPersonal).toBe(true);
    expect(restarted.get().twin?.revision).toBe(twin.revision);
    expect(JSON.parse(readFileSync(join(directory, "ai-twin", "profile.json"), "utf8"))).toMatchObject({ schemaVersion: 3 });
    expect(restarted.lookupLesson({ id: twin.id, revision: twin.revision, question: "Terms?" })?.answer).toBe("Within 30 days.");
    restarted.setAllPersonal({ ...twin, enabled: false });
    expect(createAiTwinStore(directory, "fixture").get().controls?.allPersonal).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
