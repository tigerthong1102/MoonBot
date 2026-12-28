import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { AI_TWIN_PRIVATE_DIR, createAiTwinStore, saveTwinLessonInput } from "./ai-twin.ts";
import { persistedTwinLesson } from "./ai-twin-lessons.ts";
import { twinQuestionsCompatible, twinRecallCandidateCompatible } from "./ai-twin-recall-guards.ts";

it("preserves translated and reformatted candidates without changing bounds or polarity", () => {
  expect(twinQuestionsCompatible("Is the temperature range 10 °C - 20 °C?", "Is the temperature range 10 °C to 20 °C?")).toBe(true);
  expect(twinQuestionsCompatible("Is the temperature range 10 °C - 20 °C?", "Is the temperature range 10 °C to -20 °C?")).toBe(false);
  expect(twinQuestionsCompatible("Shop không hoàn tiền cho khách?", "Doesn't the shop offer refunds to customers?")).toBe(true);
  expect(twinQuestionsCompatible("Shop không hoàn tiền cho khách?", "Does the shop offer refunds to customers?")).toBe(false);
  expect(twinQuestionsCompatible("Qual o prazo do reembolso no cartão?", "Em quanto tempo recebo o reembolso no cartão?")).toBe(true);
  expect(twinQuestionsCompatible("Qual o prazo do reembolso no cartão?", "Não recebo o reembolso no cartão?")).toBe(false);
  expect(twinQuestionsCompatible("Is the discount 10%?", "Is the discount 10 percent?")).toBe(true);
  expect(twinQuestionsCompatible("Is the discount 10%?", "Is the discount 10 percentage points?")).toBe(false);
});

it("recognizes reordered independent measures while retaining localized durations and arithmetic operators", () => {
  expect(twinRecallCandidateCompatible("Is delivery within 10 days?", "Shop giao hàng trong 10 ngày?")).toBe(true);
  expect(twinRecallCandidateCompatible("Is delivery within 10 days?", "Shop giao hàng trong 10 tháng?")).toBe(false);
  expect(twinRecallCandidateCompatible("Is delivery within 10 days?", "Entrega em 10 dias?")).toBe(true);
  expect(twinRecallCandidateCompatible("Is delivery within 10 business days?", "Shop giao hàng trong 10 ngày lịch?")).toBe(false);
  expect(twinRecallCandidateCompatible("Is the parcel limit 10 kg and 20 cm?", "Is the parcel limit 20 cm and 10 kg?")).toBe(true);
  expect(twinRecallCandidateCompatible("Is the parcel limit 10 kg and 20 cm?", "Is the parcel limit 20 kg and 10 cm?")).toBe(false);
  expect(twinQuestionsCompatible("No cancellations on Sundays?", "Are cancellations permitted on Sundays?")).toBe(false);
  expect(twinQuestionsCompatible("Chi phí 10 nghìn đồng?", "Chi phí 10 triệu đồng?")).toBe(false);
  expect(twinQuestionsCompatible("Bảo hành 10 ngày làm việc?", "Bảo hành 10 ngày lịch?")).toBe(false);
  expect(twinQuestionsCompatible("Shop bảo hành 10 ngày?", "Shop bảo hành 10 tháng?")).toBe(false);
  expect(twinQuestionsCompatible("Is the total 10 + 5?", "Is the total 10 - 5?")).toBe(false);
  expect(twinQuestionsCompatible("Is the total 10 × 5?", "Is the total 10 ÷ 5?")).toBe(false);
  expect(twinQuestionsCompatible("How much is 10 * (5 + 2)?", "How much is (10 * 5 + 2)?")).toBe(false);
  expect(twinQuestionsCompatible("Chi phí 10 CAD?", "Chi phí 10 AUD?")).toBe(false);
  expect(twinQuestionsCompatible("Do I pay JPY 10?", "Do I pay CNY 10?")).toBe(false);
  expect(twinQuestionsCompatible("Is the price 10 CAD?", "Is the price CAD 10?")).toBe(true);
  expect(twinQuestionsCompatible("10 CAD?", "10 cad?")).toBe(true);
  expect(twinQuestionsCompatible("Is the total (10 + 5) * 2?", "Is the total 10 + (5 * 2)?")).toBe(false);
  expect(twinQuestionsCompatible("Is the total 10 × 5?", "What is 10 * 5?")).toBe(true);
});

it("rejects cancellation statements that differ only by negation", () => {
  expect(twinQuestionsCompatible("Cancellation allowed on Sundays?", "No cancellation allowed on Sundays?")).toBe(false);
  expect(twinQuestionsCompatible("Cancellation allowed on Sundays?", "No cancellation allowed on Sundays.")).toBe(false);
  expect(twinQuestionsCompatible("Cancellation allowed on Sundays?", "No cancellations allowed on Sundays?")).toBe(false);
  expect(twinQuestionsCompatible("Is there a cancellation fee?", "Is there a no cancellation fee?")).toBe(false);
  expect(twinQuestionsCompatible("No cancellation allowed?", "Cancellation prohibited?")).toBe(true);
});

it("distinguishes permission from prohibition for cancellations", () => {
  expect(twinQuestionsCompatible("Is cancellation allowed?", "Is cancellation prohibited?")).toBe(false);
  expect(twinQuestionsCompatible("Are cancellations permitted?", "Are cancellations forbidden?")).toBe(false);
  expect(twinQuestionsCompatible("Is cancellation prohibited?", "Is cancellation forbidden?")).toBe(true);
});

const writes = vi.hoisted(() => ({ fail: false, beforeFailure: undefined as number | undefined }));

it("accepts equivalent singular and plural negative policy questions", () => {
  expect(twinQuestionsCompatible("Is there no refund?", "Are there no refunds?")).toBe(true);
  expect(twinQuestionsCompatible("Is there no delivery on Sunday?", "Are there no deliveries on Sunday?")).toBe(true);
  expect(twinQuestionsCompatible("Are there no refunds?", "Are refunds unavailable？")).toBe(true);
  expect(twinQuestionsCompatible("Are there no refunds on Sunday?", "Are refunds unavailable?")).toBe(false);
  expect(twinQuestionsCompatible("Are there no refunds?", "Are returns unavailable?")).toBe(false);
  expect(twinQuestionsCompatible("Are there no refunds?", "Are refunds available?")).toBe(false);
});

it("recognizes an unqualified combined policy without allowing a changed policy", () => {
  expect(twinQuestionsCompatible("Are there no refunds or returns?", "Are no refunds or returns available?")).toBe(true);
  expect(twinQuestionsCompatible("Are there no refunds or returns?", "Are no refunds or discounts available?")).toBe(false);
  expect(twinQuestionsCompatible("Are there no refunds or returns?", "Are no refunds and returns available?")).toBe(false);
  expect(twinQuestionsCompatible("Are there no refunds or returns?", "Are no refunds or returns available on Monday?")).toBe(false);
});

it("preserves a simple exclusion while withholding changed conditions", () => {
  expect(twinQuestionsCompatible("Are returns allowed without a receipt?", "Can I return without a receipt?")).toBe(true);
  expect(twinQuestionsCompatible("Can I return without proof of purchase?", "Can I return without proof of purchase")).toBe(true);
  expect(twinQuestionsCompatible("Are returns allowed without proof of purchase?", "Can I return without proof of purchase?")).toBe(true);
  expect(twinQuestionsCompatible("Are returns allowed without proof of purchase?", "Can I return without proof of payment?")).toBe(false);
  expect(twinQuestionsCompatible("Are returns allowed without a receipt?", "Can I return without tags?")).toBe(false);
  expect(twinQuestionsCompatible("Are returns allowed without a receipt?", "Can I return with tags without a receipt?")).toBe(false);
});

it.each([
  ["Is delivery on 2026-12-03?", "Will it arrive on 2026-12-03?"],
  ["Is account No. 10 active?", "Is account 10 active?"],
  ["Is the price 10 USD?", "Is the price USD 10?"],
  ["Is the price $10?", "Is the price 10$"],
  ["Giá là 10 VND?", "Giá là VND 10?"],
  ["Is No. 10 paid?", "Is number 10 paid?"],
  ["Was No. 10 active?", "Was number 10 active?"],
  ["Is ticket No. 10 active?", "Is ticket 10 active?"],
  ["Is ticket no. 10 active?", "Is ticket 10 active?"],
  ["Is ticket No 10 active?", "Is ticket 10 active?"],
  ["Is ticket No10 active?", "Is ticket 10 active?"],
  ["Is ticket No10A active?", "Is ticket 10A active?"],
  ["Is the amount USD10?", "Is the amount USD 10?"],
  ["Is ticket No. 10-20 active?", "Is ticket 10-20 active?"],
  ["Is ticket No. 10A active?", "Is ticket 10A active?"],
  ["Is ticket No. 10A active?", "Is ticket number 10A active?"],
  ["Is ticket 10A active?", "Is ticket ID 10A active?"],
  ["Is ticket 10A active?", "Is 10A still an active ticket?"],
  ["Is ticket No. 10A active?", "Is ticket #10A active?"],
  ["Is ticket #10A active?", "Is ticket#10A active?"],
  ["Is room No 10 available?", "Is room 10 available?"],
  ["Is policy No 10 active?", "Is policy 10 active?"],
  ["Is flight No 10 delayed?", "Is flight 10 delayed?"],
  ["Is booking No 10 active?", "Is booking 10 active?"],
  ["Is ticket No 10 paid and active?", "Is ticket 10 paid and active?"],
  ["Is shipping limited to 10kg?", "Is shipping limited to 10 kg?"],
  ["Is shipping limited to 10 kg?", "Is shipping limited to 10 kilograms?"],
  ["Is shipping limited to 10 kilograms?", "Is shipping limited to 10 kilos?"],
  ["Are there no 10kg parcels?", "Are there no 10 kg parcels?"],
  ["Is ticket No. 10-A active?", "Is ticket 10-A active?"],
  ["Are there no 2026 deliveries on Sunday?", "On Sunday, are there no 2026 deliveries?"],
  ["Are there no 2026 deliveries this week?", "This week, are there no 2026 deliveries?"],
  ["Are there no 2026 refunds for members?", "For members, are there no 2026 refunds?"],
  ["Are there no 10% discounts?", "Are there no 10 % discounts?"],
  ["Are there no 30-day refunds?", "Are there no 30 day refunds?"],
  ["Is the deadline 30 days?", "Is the deadline 30 day?"],
  ["Is the deadline 30-hour?", "Is the deadline 30 hours?"],
  ["Are there no 2026 refunds available?", "Are there no 2026 refunds?"],
  ["Are there no 2026 refunds left?", "Are there no 2026 refunds remaining?"],
  ["Are there no 2026 refunds today?", "Today, are there no 2026 refunds?"],
  ["Are there no 2026 refunds currently?", "Currently, are there no 2026 refunds?"],
])("retains matching identifiers with common formatting", (question, alias) => {
  expect(twinQuestionsCompatible(question, alias)).toBe(true);
});

it.each([
  ["Is the range 10 to − 20?", "Is the range 10 to -20?"],
  ["Khoảng từ 10 đến − 20?", "Khoảng từ 10 đến -20?"],
])("recognizes a separated negative sign after a range connector", (question, alias) => {
  expect(twinQuestionsCompatible(question, alias)).toBe(true);
});
vi.mock("./atomic.ts", async (load) => {
  const original = await load<typeof import("./atomic.ts")>();
  return { ...original, writeFileAtomic: (...args: Parameters<typeof original.writeFileAtomic>) => {
    if (writes.fail || (writes.beforeFailure !== undefined && writes.beforeFailure-- === 0)) throw new Error("fixture write failed");
    return original.writeFileAtomic(...args);
  } };
});

it("preserves the committed aliases when the profile write fails", async () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-atomic-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Policy?", aliases: ["Terms?"], answer: "Fixture", saveAsLesson: true });
    writes.fail = true;
    await expect(store.update({ id: saved.twin!.id, revision: saved.twin!.revision, name: "Changed", style: "", paused: false }, async () => true)).rejects.toThrow("fixture write failed");
    writes.fail = false;
    expect(createAiTwinStore(directory, "fixture").get().lessons![0]!.aliases).toEqual(["Terms?"]);
  } finally { writes.fail = false; rmSync(directory, { recursive: true, force: true }); }
});

it("migrates a verified sidecar with the next profile write without reviving removed aliases", async () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-migration-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Policy?", aliases: ["Terms?"], answer: "Fixture", saveAsLesson: true });
    const profile = join(directory, AI_TWIN_PRIVATE_DIR, "profile.json");
    const sidecar = join(directory, AI_TWIN_PRIVATE_DIR, "aliases.json");
    const old = JSON.parse(readFileSync(profile, "utf8"));
    const lesson = old.twin.lessons[0];
    delete lesson.aliases;
    const original = JSON.stringify(old);
    writeFileSync(profile, original, { mode: 0o600 });
    const fingerprint = createHash("sha256").update(JSON.stringify([lesson.id, lesson.question, lesson.answer, lesson.origin ?? null, lesson.allowProvider ?? false, lesson.updatedAt])).digest("hex");
    const legacy = JSON.stringify({ schemaVersion: 1, workspace: "fixture", twinId: saved.twin!.id, revision: saved.twin!.revision, entries: [{ lessonId: lesson.id, fingerprint, aliases: ["Terms?"] }] });
    writeFileSync(sidecar, legacy, { mode: 0o600 });
    expect(store.get().lessons![0]!.aliases).toEqual(["Terms?"]);
    const update = { id: saved.twin!.id, revision: saved.twin!.revision, name: "Changed", style: "", paused: false };
    writes.fail = true;
    await expect(store.update(update, async () => true)).rejects.toThrow("fixture write failed");
    writes.fail = false;
    expect(readFileSync(profile, "utf8")).toBe(original);
    expect(readFileSync(sidecar, "utf8")).toBe(legacy);
    writes.beforeFailure = 1;
    await expect(store.update(update, async () => true)).rejects.toThrow("fixture write failed");
    writes.beforeFailure = undefined;
    expect(existsSync(sidecar)).toBe(false);
    expect(store.get().twin).toMatchObject({ name: "Twin", revision: saved.twin!.revision });
    expect(store.get().lessons?.[0]?.aliases).toEqual(["Terms?"]);
    const updated = await store.update(update, async () => true);
    expect(updated.twin?.name).toBe("Changed");
    const restarted = createAiTwinStore(directory, "fixture");
    expect(existsSync(sidecar)).toBe(false);
    expect(restarted.get().lessons?.[0]?.aliases).toEqual(["Terms?"]);
    expect(restarted.lookupLesson({ id: updated.twin!.id, revision: updated.twin!.revision, question: "Terms?" })?.answer).toBe("Fixture");
    const cleared = restarted.saveLesson({ id: updated.twin!.id, revision: updated.twin!.revision, lessonId: lesson.id,
      question: lesson.question, answer: lesson.answer, aliases: [], saveAsLesson: true });
    writeFileSync(sidecar, legacy, { mode: 0o600 });
    expect(createAiTwinStore(directory, "fixture").lookupLesson({ id: cleared.twin!.id, revision: cleared.twin!.revision, question: "Terms?" })).toBeNull();
    const unrelated = JSON.stringify({ ...JSON.parse(legacy), twinId: randomUUID() });
    writeFileSync(sidecar, unrelated, { mode: 0o600 });
    await expect(restarted.update({ ...update, revision: cleared.twin!.revision }, async () => true)).rejects.toThrow("Twin alias migration required");
    expect(readFileSync(sidecar, "utf8")).toBe(unrelated);
  } finally { writes.fail = false; writes.beforeFailure = undefined; rmSync(directory, { recursive: true, force: true }); }
});

it("withholds ambiguous room replies even when only one of the legacy lessons is delegated", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-delegation-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: 1, question: "ما السعر؟", answer: "19 USD", saveAsLesson: true });
    const first = saved.lessons![0]!;
    store.setDelegation({ id: view.twin!.id, revision: saved.twin!.revision, room: "room", lesson: first.id, enabled: true });
    expect(store.roomReply("room", "ما السعر")?.answer).toBe("19 USD");
    const file = join(directory, AI_TWIN_PRIVATE_DIR, "profile.json");
    const legacy = JSON.parse(readFileSync(file, "utf8"));
    const other = { ...legacy.twin.lessons[0], id: randomUUID(), question: "ما السعر", answer: "29 USD" };
    legacy.twin.lessons.push(other);
    for (const grant of [false, true]) {
      if (grant) legacy.twin.controls.delegations.push({ room: "room", lesson: other.id });
      writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 });
      for (const question of ["ما السعر", "ما السعر؟"]) expect(store.roomReply("room", question)).toBeUndefined();
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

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
    expect(readFileSync(join(directory, AI_TWIN_PRIVATE_DIR, "profile.json"), "utf8")).not.toContain("Bao giờ được hoàn tiền");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("erases alias text when the Twin is deleted", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-delete-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Policy?", aliases: ["Other private wording?"], answer: "Fixture", saveAsLesson: true });
    store.delete({ id: saved.twin!.id, revision: saved.twin!.revision });
    expect(readFileSync(join(directory, AI_TWIN_PRIVATE_DIR, "profile.json"), "utf8")).not.toContain("Other private wording");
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
  ["Is coupon code USD10 valid?", "Is coupon code 10USD valid?"],
  ["Is the price $10?", "Is the price 10€?"],
  ["Is the price $10²?", "Is the price 102$?"],
  ["Is the deadline 30 days?", "Is the deadline 30 months?"],
  ["Is the deadline 30-day?", "Is the deadline 30-month?"],
  ["Is the amount $10?", "Is the amount €10?"],
  ["Is the amount 10$?", "Is the amount 10€?"],
  ["Is the balance -USD10?", "Is the balance +USD10?"],
  ["Is the balance $-10?", "Is the balance €-10?"],
  ["Is ticket No10A active?", "Is ticket 10 active?"],
  ["Is the balance -$10?", "Is the balance +$10?"],
  ["Is the range $10 - $20?", "Is the range $10 to -$20?"],
  ["Is ticket AB10 paid?", "Is ticket CD10 paid?"],
  ["Is ticket AB-10 paid?", "Is ticket CD-10 paid?"],
  ["Are returns allowed without a receipt?", "Are returns allowed with a receipt?"],
  ["Are returns allowed without a receipt with tags?", "Are returns allowed with a receipt without tags?"],
  ["Is the refund allowed?", "Why is the refund allowed?"],
  ["The refund is allowed?", "The refund is not allowed?"],
  ["Cancellation is allowed?", "Cancellation is  not allowed?"],
  ["Is cancellation allowed?", "No cancellation allowed?"],
  ["Are cancellations permitted?", "No cancellations are allowed ?"],
  ["Refund is allowed?", "What is  the reason refund is allowed?"],
  ["Should I refund this order?", "Should I not refund this order?"],
  ["Is the refund allowed?", "Isn’t the refund allowed?"],
  ["Was the invoice paid?", "Wasn’t the invoice paid?"],
  ["Are refunds allowed?", "Are there no refunds?"],
  ["Are there no 30-day refunds?", "Are there 30-day refunds?"],
  ["Are there no 10% discounts?", "Are there 10% discounts?"],
  ["Are there no 10-20% discounts?", "Are there no 10-20% refunds?"],
  ["Are there no 2026 refunds or discounts?", "Are there no 2026 refunds or returns?"],
  ["Are there no refunds or discounts?", "Are there no refunds or returns?"],
  ["Is shipping limited to 10kg?", "Is shipping limited to 10g?"],
  ["Are there no 30-day refunds?", "Are there no 30-day returns?"],
  ["No 30-day refunds", "30-day refunds"],
  ["Are no refunds allowed?", "Are refunds allowed with no receipt?"],
  ["Are there fees?", "Are there no fees?"],
  ["Is it not free?", "Is there no charge?"],
  ["Is shipping not free?", "Is there no shipping fee?"],
  ["Is the no-fee plan available?", "Is the no-fee plan not available?"],
  ["Are there no refunds?", "Is it not true that there are no refunds?"],
  ["Is there no tax?", "Is the purchase not tax exempt?"],
  ["Is the balance 10?", "Is the balance − 10?"],
  ["Is delivery 10-20 days?", "Is delivery 10 to -20 days?"],
  ["Is ticket No. 10A active?", "Is ticket 10B active?"],
  ["Is ticket No. 10AB active?", "Is ticket No. 10CD active?"],
  ["Is ticket#10A active?", "Is ticket#10B active?"],
  ["Is ticket 10-A active?", "Is ticket 10-B active?"],
  ["Is the temperature range 10 °C - 20 °C?", "Is the temperature range 10 °C to -20 °C?"],
  ["Is the width 10 cm - 20 cm?", "Is the width 10 cm to -20 cm?"],
  ["Is the width 10 cm - 20 cm?", "Is the width 10 to − 20 cm?"],
  ["Is the range 10 degrees Celsius - 20 degrees Celsius?", "Is the range 10 degrees Celsius to -20 degrees Celsius?"],
  ["Is the fee range 10% of balance - 20% of balance?", "Is the fee range 10% of balance to -20% of balance?"],
  ["Is the temperature 10 ºF - 20 ºF?", "Is the temperature 10 ºF to -20 ºF?"],
  ["Is invoice No 10 paid?", "Is invoice No 10 not paid?"],
  ["Có shop nào nhận đổi trả?", "Không shop nào nhận đổi trả?"],
  ["Can I transfer from account 10 to account 20?", "Can I transfer from account 20 to account 10?"],
  ["Shop có hoàn tiền?", "Shop không hoàn tiền?"],
  ["Shop có hoàn tiền?", "Shop không hoàn tiền!"],
  ["Shop có giao hàng?", "Shop không giao hàng?"],
  ["Aceita devoluções?", "Não aceita devoluções?"],
  ["Aceita devoluções?", "Nunca aceita devoluções?"],
  ["Aceita devoluções?", "Por que aceita devoluções?"],
  ["Is the refund allowed?", "What’s the reason the refund is allowed?"],
])("keeps the existing quantity, reason and negation guards for aliases", (question, alias) => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-guard-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    expect(() => store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question, aliases: [alias], answer: "Fixture", saveAsLesson: true })).toThrow("twin_lesson_alias_conflict");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("allows equivalent range formatting and invoice number abbreviations", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-numbers-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Is invoice No. 10 paid?", aliases: ["Is invoice 10 paid?"], answer: "Yes.", saveAsLesson: true });
    expect(() => store.saveLesson({ id: saved.twin!.id, revision: saved.twin!.revision, question: "Is delivery 10 - 20 days?", aliases: ["Is delivery 10 to 20 days?"], answer: "Yes.", saveAsLesson: true })).not.toThrow();
    expect(() => store.saveLesson({ id: saved.twin!.id, revision: saved.twin!.revision + 1, question: "Is the discount 10% - 20%?", aliases: ["Is the discount 10% to 20%?"], answer: "Yes.", saveAsLesson: true })).not.toThrow();
    expect(() => store.saveLesson({ id: saved.twin!.id, revision: saved.twin!.revision + 2, question: "Is the weight 10 kg - 20 kg?", aliases: ["Is the weight 10 kg to 20 kg?"], answer: "Yes.", saveAsLesson: true })).not.toThrow();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("preserves positive phrases with no and Vietnamese sentence-final không", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-positive-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Is the trial free?", aliases: ["Can I try it at no charge?"], answer: "Yes.", saveAsLesson: true });
    expect(store.lookupLesson({ id: saved.twin!.id, revision: saved.twin!.revision, question: "Can I try it at no charge?" })?.answer).toBe("Yes.");
    expect(() => store.saveLesson({ id: saved.twin!.id, revision: saved.twin!.revision, question: "Shop có nhận thẻ?", aliases: ["Shop nhận thẻ không?"], answer: "Có.", saveAsLesson: true })).not.toThrow();
    expect(() => store.saveLesson({ id: saved.twin!.id, revision: saved.twin!.revision + 1, question: "Shop có giao hàng không?", aliases: ["Shop có giao hàng không ạ?", "Shop có giao hàng không anh?", "Shop có giao hàng không shop?", "Shop có giao hàng không anh ạ?", "Shop có giao hàng không anh ơi?"], answer: "Có.", saveAsLesson: true })).not.toThrow();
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

it("preserves aliases in the profile and makes old strict lesson readers fail closed", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-legacy-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const saved = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Payment policy?", aliases: ["Payment terms?"], answer: "Two days.", saveAsLesson: true });
    const file = join(directory, AI_TWIN_PRIVATE_DIR, "profile.json");
    const state = JSON.parse(readFileSync(file, "utf8"));
    expect(state.twin.lessons[0].aliases).toEqual(["Payment terms?"]);
    expect(persistedTwinLesson.safeParse(state.twin.lessons[0]).success).toBe(false);
    expect(createAiTwinStore(directory, "fixture").get().lessons![0]!.aliases).toEqual(["Payment terms?"]);
    expect(store.lookupLesson({ id: saved.twin!.id, revision: saved.twin!.revision, question: "Payment terms?" })?.answer).toBe("Two days.");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("rejects a readable-by-others profile file", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-alias-mode-"));
  try {
    const store = createAiTwinStore(directory, "fixture");
    const { view } = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "Policy?", aliases: ["Which policy?"], answer: "Fixture", saveAsLesson: true });
    chmodSync(join(directory, AI_TWIN_PRIVATE_DIR, "profile.json"), 0o644);
    expect(() => store.get()).toThrow("Invalid Twin file permissions");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
