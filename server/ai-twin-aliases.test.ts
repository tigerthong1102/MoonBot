import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAiTwinStore, saveTwinLessonInput } from "./ai-twin.ts";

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
])("keeps the existing quantity, reason and negation guards for aliases", (question, alias) => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-guard-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    expect(() => store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question, aliases: [alias], answer: "Fixture", saveAsLesson: true })).toThrow("twin_lesson_alias_conflict");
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
