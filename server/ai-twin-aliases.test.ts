import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AI_TWIN_PRIVATE_DIR, createAiTwinStore, saveTwinLessonInput } from "./ai-twin.ts";

it("saves explicitly supplied aliases, resolves them locally and revokes delegated grants on editing", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    let { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const version = () => ({ id: view.twin!.id, revision: view.twin!.revision });
    view = store.saveLesson({ ...version(), question: "Chính sách hoàn tiền?", aliases: ["Bao giờ được hoàn tiền?"], answer: "Hai ngày.", saveAsLesson: true });
    const lesson = view.lessons![0]!;
    expect(store.lookupLesson({ ...version(), question: "BAO GIỜ ĐƯỢC HOÀN TIỀN！" })?.id).toBe(lesson.id);
    expect(store.roomReply("room", "Bao giờ được hoàn tiền?")).toBeUndefined();
    view = store.setDelegation({ ...version(), room: "room", lesson: lesson.id, enabled: true });
    expect(store.roomReply("room", "Bao giờ được hoàn tiền?")).toBeUndefined();
    expect(store.roomReply("room", "Chính sách hoàn tiền?")?.answer).toBe("Hai ngày.");
    view = store.saveLesson({ ...version(), lessonId: lesson.id, question: lesson.question, answer: "Ba ngày.", saveAsLesson: true });
    expect(view.lessons![0]!.aliases).toEqual(["Bao giờ được hoàn tiền?"]);
    expect(store.roomReply("room", "Bao giờ được hoàn tiền?")).toBeUndefined();
    expect(() => store.saveLesson({ ...version(), question: "Khác?", aliases: ["BAO GIỜ ĐƯỢC HOÀN TIỀN"], answer: "Khác", saveAsLesson: true })).toThrow("twin_lesson_duplicate");
    view = store.saveLesson({ ...version(), lessonId: lesson.id, question: lesson.question, aliases: [], answer: "Ba ngày.", saveAsLesson: true });
    expect(store.lookupLesson({ ...version(), question: "Bao giờ được hoàn tiền?" })).toBeNull();
    expect(createAiTwinStore(directory, "fixture").get().lessons![0]!.aliases).toBeUndefined();
    expect(readFileSync(join(directory, AI_TWIN_PRIVATE_DIR, "aliases.json"), "utf8")).not.toContain("Bao giờ được hoàn tiền");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("erases alias text when the Twin is deleted", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-delete-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Policy?", aliases: ["Other private wording?"], answer: "Fixture", saveAsLesson: true });
    store.delete({ id: saved.twin!.id, revision: saved.twin!.revision });
    expect(readFileSync(join(directory, AI_TWIN_PRIVATE_DIR, "aliases.json"), "utf8")).not.toContain("Other private wording");
    expect(store.get().twin).toBeNull();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("rejects duplicate and oversized alias lists", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const input = { id: view.twin!.id, revision: view.twin!.revision, question: "Policy?", answer: "Fixture", saveAsLesson: true as const };
    expect(() => store.saveLesson({ ...input, aliases: ["policy!"] })).toThrow("twin_lesson_duplicate");
    expect(saveTwinLessonInput.safeParse({ ...input, aliases: Array.from({ length: 9 }, (_, index) => `Alias ${index}`) }).success).toBe(false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it.each([
  ["Is invoice 10 paid?", "Is invoice 20 paid?"],
  ["Is the refund allowed?", "Why is the refund allowed?"],
  ["The refund is allowed?", "The refund is not allowed?"],
  ["Cancellation is allowed?", "Cancellation is  not allowed?"],
  ["Refund is allowed?", "What is  the reason refund is allowed?"],
  ["Shop có hoàn tiền?", "Shop không hoàn tiền?"],
  ["Shop có hoàn tiền?", "Shop không hoàn tiền!"],
])("keeps the existing quantity, reason and negation guards for aliases", (question, alias) => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-guard-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    expect(() => store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question, aliases: [alias], answer: "Fixture", saveAsLesson: true })).toThrow("twin_lesson_alias_conflict");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("accepts equivalent negation with extra whitespace and resolves its normalized form", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-spaces-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Refund is not allowed?",
      aliases: ["Refund is  not permitted?"], answer: "Fixture", saveAsLesson: true });
    expect(store.lookupLesson({ id: saved.twin!.id, revision: saved.twin!.revision, question: "Refund is not permitted?" })?.answer).toBe("Fixture");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("removes alias access when its source is revoked and abstains if the source returns with a conflicting alias", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-source-"));
  try {
    let live = true;
    const source = { thread: "fixture-thread", message: "fixture-message", digest: "a".repeat(64) };
    const store = createAiTwinStore(directory, "fixture", () => new Set(live ? [source.digest] : []));
    let { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const version = () => ({ id: view.twin!.id, revision: view.twin!.revision });
    view = store.saveLesson({ ...version(), question: "Câu hỏi gốc?", aliases: ["Câu thay thế?"], answer: "Đáp án cũ", saveAsLesson: true, example: source }, source);
    expect(store.lookupLesson({ ...version(), question: "Câu thay thế?" })?.answer).toBe("Đáp án cũ");
    live = false;
    expect(store.lookupLesson({ ...version(), question: "Câu thay thế?" })).toBeNull();
    view = store.saveLesson({ ...version(), question: "Câu khác?", aliases: ["Câu thay thế?"], answer: "Đáp án mới", saveAsLesson: true });
    live = true;
    expect(store.lookupLesson({ ...version(), question: "Câu thay thế?" })).toBeNull();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("keeps the old profile format readable and ignores stale aliases after an older app edits a lesson", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-legacy-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Payment policy?", aliases: ["Payment terms?"], answer: "Two days.", saveAsLesson: true });
    const file = join(directory, AI_TWIN_PRIVATE_DIR, "profile.json");
    const state = JSON.parse(readFileSync(file, "utf8"));
    expect(state.twin.lessons[0]).not.toHaveProperty("aliases");
    expect(createAiTwinStore(directory, "fixture").get().lessons![0]!.aliases).toEqual(["Payment terms?"]);
    const aliasFile = join(directory, AI_TWIN_PRIVATE_DIR, "aliases.json");
    const sidecar = JSON.parse(readFileSync(aliasFile, "utf8"));
    writeFileSync(aliasFile, JSON.stringify({ ...sidecar, revision: sidecar.revision + 1 }));
    expect(store.get().lessons![0]!.aliases).toBeUndefined();
    expect(store.lookupLesson({ id: saved.twin!.id, revision: saved.twin!.revision, question: "Payment policy?" })?.answer).toBe("Two days.");
    writeFileSync(aliasFile, JSON.stringify(sidecar));
    state.twin.lessons[0].answer = "Five days.";
    state.twin.revision++;
    writeFileSync(file, JSON.stringify(state));
    const current = store.get();
    expect(current.twin!.revision).toBe(saved.twin!.revision + 1);
    expect(current.lessons![0]!.answer).toBe("Five days.");
    expect(current.lessons![0]!.aliases).toBeUndefined();
    expect(store.lookupLesson({ id: current.twin!.id, revision: current.twin!.revision, question: "Payment terms?" })).toBeNull();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("rejects a readable-by-others alias file", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-mode-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Policy?", aliases: ["Which policy?"], answer: "Fixture", saveAsLesson: true });
    chmodSync(join(directory, AI_TWIN_PRIVATE_DIR, "aliases.json"), 0o644);
    expect(() => store.get()).toThrow("Invalid Twin file permissions");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
