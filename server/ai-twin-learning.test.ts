import { expect, it } from "vitest";
import { hasAmbiguousTwinAnswerQuestion, hasInlineTwinAnswer, recentTwinStyle, twinEvidenceHash, twinLearningSample, twinLearningText, twinLearningView, twinSourceRows, twinSupplementalEvidence, type TwinLearningRow } from "./ai-twin-learning.ts";
import { addHeldSecretScrubber } from "../shared/redact.ts";
import { twinSourceIndex } from "./ai-twin-lesson-sources.ts";

const sample = (message: string, text: string, ts: number, thread = "private"): TwinLearningRow => ({ thread, message, text, ts });

it("does not suggest a credential answer from inline or parent questions", () => {
  for (const rows of [
    [sample("pair", "Q: What is my password?\nA: swordfish", 1)],
    [sample("question", "Mật khẩu của tôi là gì?", 1), { ...sample("reply", "swordfish", 2), replyToId: "question" }],
  ]) expect(twinLearningView([], [], rows).examples).toEqual([]);
});

it("excludes recognizable PIN and Basic credentials from learning samples", () => {
  for (const text of ["My PIN is 1234", '{"pin":"1234"}', "Basic dXNlcjpwYXNz"]) expect(twinLearningSample(text, true)).toBeUndefined();
  expect(twinLearningSample("Pin this document for later.", true)).toBe("Pin this document for later.");
});

it("checks long whitespace-heavy questions without matching an answer", () => {
  expect(hasInlineTwinAnswer(`Q: ${" ".repeat(100_000)}unfinished`)).toBe(false);
});

it("pauses a same-line FAQ that cannot be safely parsed", () => {
  const view = twinLearningView([], [], [sample("old", "Q: When is payment due?\nA: Friday.", 1), sample("new", "Q: When is payment due? A: Monday.", 2)]);
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("does not mistake an option followed by a comma for an answer label", () => {
  const view = twinLearningView([], [], [sample("choice", "Q: Should I choose plan A, B or C?\nA: B.", 1)]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples).toHaveLength(1);
});

it("keeps correction words at the start of a question as prose", () => {
  const view = twinLearningView([], [], [sample("question", "Q: Actually, when is payment due?\nA: Friday.", 1)]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples).toHaveLength(1);
});

it.each(["When paying by card, is there a fee?", "If paying by cash, is there any fee?"])("learns a standalone payment question: %s", text => {
  expect(hasAmbiguousTwinAnswerQuestion(text)).toBe(false);
  const view = twinLearningView([], [], [sample("question", `Q: ${text}\nA: No.`, 1)]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples).toHaveLength(1);
});

it.each([
  "If paying by bank transfer, is there a fee?",
  "When we pay via wire transfer, are there any fees?",
  "If I pay with my credit card, is there any fee?",
  "Nếu thanh toán bằng chuyển khoản, bạn có mất phí không?",
  "Khi mình chuyển khoản ngân hàng, mình có tốn phí không ạ?",
])("retains a reviewed answer after an independent payment-method question: %s", text => {
  const parent = sample("q", "When is payment due?", 1);
  const answer = { ...sample("a", "Friday afternoon.", 2), replyToId: "q" };
  const followup = { ...sample("followup", text, 3), replyToId: "a" };
  const view = twinLearningView([], [], [parent, answer, followup], { thread: "private", message: "a" });
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples).toContainEqual(expect.objectContaining({ message: "a" }));
});

it.each(["\n", "\n\n"])("pauses ambiguous answer-like labels inside a question with separator %j", separator => {
  const view = twinLearningView([], [], [sample("question", `Q: For plan A: what is the monthly fee?${separator}A: $20.`, 1)]);
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("pauses ambiguous answer-like question prose even when its answer is a separate reply", () => {
  const question = sample("question", "Q: For plan A: what is the monthly fee?", 1);
  const answer = { ...sample("answer", "A: Twenty dollars.", 2), replyToId: "question" };
  const view = twinLearningView([], [], [question, answer]);
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("pauses an inline answer followed by a competing answer line", () => {
  const view = twinLearningView([], [], [sample("old", "Q: Payment deadline\nA: Friday.", 1), sample("new", "Q: Payment deadline A: Monday.\nA: Tuesday.", 2)]);
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it.each([
  "When is payment due? A: Monday.",
  "When is payment due? — A: Monday.",
  "When is payment due? Correction: Monday.",
  "Q: When is payment due?\u2028A: Friday. Correction: Monday.",
  "Q: When is payment due?\nA: Friday\nbefore noon. Correction: Monday.",
  "Q: Who approves? Q: When is payment due?\nA: Monday.",
  "FAQ: Q: When is payment due?\nA: Monday.",
  "FAQ — Q: When is payment due?\nA: Monday.",
  "FAQ:Q: When is payment due?\nA: Monday.",
  "Billing: Q: When is payment due?\nA: Monday.",
])("pauses additional conflicting inline evidence: %s", text => {
  const view = twinLearningView([], [], [sample("old", "Q: When is payment due?\nA: Friday.", 1), sample("new", text, 2)]);
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("pauses a correction embedded in an unlabeled reply", () => {
  const question = sample("question", "Q: When is payment due?", 1);
  const answer = { ...sample("answer", "Friday. Correction: Monday.", 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, answer]).incompleteSources).toContain("private");
});

it("pauses a reply with a correction followed by a question", () => {
  const question = sample("question", "When is payment due?", 1);
  const old = { ...sample("old", "Friday afternoon.", 2), replyToId: "question" };
  const answer = { ...sample("answer", "Friday. Correction: Monday. OK?", 3), replyToId: "question" };
  expect(twinLearningView([], [], [question, old, answer]).incompleteSources).toContain("private");
});

it("pauses a correction after a dash followed by a question", () => {
  const question = sample("question", "When is payment due?", 1);
  const answer = { ...sample("answer", "Friday — Correction: Monday. OK?", 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, answer]).incompleteSources).toContain("private");
});

it("pauses a correction after a semicolon followed by a question", () => {
  const question = sample("question", "When is payment due?", 1);
  const answer = { ...sample("answer", "Friday; Correction: Monday. OK?", 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, answer]).incompleteSources).toContain("private");
});

it("pauses a correction without spacing after punctuation", () => {
  const question = sample("question", "When is payment due?", 1);
  const answer = { ...sample("answer", "Friday;Correction: Monday. OK?", 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, answer]).incompleteSources).toContain("private");
});

it.each(["Friday—Correction: Monday. OK?", "Friday. Actually, Monday. OK?"])("pauses a correction with a follow-up question: %s", text => {
  const question = sample("question", "When is payment due?", 1);
  const old = { ...sample("old", "Friday afternoon.", 2), replyToId: "question" };
  const answer = { ...sample("answer", text, 3), replyToId: "question" };
  const view = twinLearningView([], [], [question, old, answer]);
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("pauses a corrected statement beginning with a question word", () => {
  const question = sample("question", "When is payment due?", 1);
  const answer = { ...sample("answer", "Friday. Actually, when the invoice arrives. OK?", 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, answer]).incompleteSources).toContain("private");
});

it.each(["can", "should"])("keeps a genuine follow-up question beginning with %s", word => {
  const question = sample("question", "When is payment due?", 1);
  const followup = { ...sample("followup", `Thanks. Actually, ${word} we pay by card?`, 2), replyToId: "question" };
  const answer = { ...sample("answer", "Yes, cards are accepted.", 3), replyToId: "followup" };
  expect(twinLearningView([], [], [question, followup, answer]).incompleteSources).toBeUndefined();
});

it.each([
  "Sounds good. Actually, Monday?",
  "Sounds good. Actually, payment is due Monday, not Friday; OK?",
  "Sounds good. Actually, can we pay by card? Payment is due Monday, not Friday, OK?",
  "Sounds good. Actually, can you update the deadline — payment is due Monday, not Friday, OK?",
])("does not keep stale answers after an ambiguous correction: %s", text => {
  const question = sample("question", "When is payment due?", 1);
  const answer = { ...sample("answer", "Friday afternoon.", 2), replyToId: "question" };
  const correction = { ...sample("correction", text, 3), replyToId: "question" };
  expect(twinLearningView([], [], [question, answer, correction]).incompleteSources).toContain("private");
});

it("keeps a follow-up question containing an abbreviation", () => {
  const question = sample("question", "When is payment due?", 1);
  const followup = { ...sample("followup", "Thanks. Actually, can we pay in U.S. dollars?", 2), replyToId: "question" };
  const answer = { ...sample("answer", "Yes, dollars are accepted.", 3), replyToId: "followup" };
  expect(twinLearningView([], [], [question, followup, answer]).incompleteSources).toBeUndefined();
});

it("does not treat a hyphenated term as another answer label", () => {
  const view = twinLearningView([], [], [sample("adapter", "Q: Which adapter?\nA: USB-A: use the black cable.", 1)]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples).toHaveLength(1);
});

it.each(["FAQ — Q: Payment deadline\nA: Monday.", "FAQ:Q: Payment deadline\nA: Monday."])("pauses a prefixed FAQ without a question mark: %s", text => {
  const view = twinLearningView([], [], [sample("old", "Q: Payment deadline\nA: Friday.", 1), sample("new", text, 2)]);
  expect(view.incompleteSources).toContain("private");
});

it("pauses an embedded answer label in an unlabeled reply", () => {
  const question = sample("question", "Q: When is payment due?", 1);
  const answer = { ...sample("answer", "Friday afternoon. A: Monday.", 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, answer]).incompleteSources).toContain("private");
});

it("pauses a correction to a standalone question beginning with a correction word", () => {
  const question = sample("question", "Actually, when is payment due?", 1);
  const answer = { ...sample("answer", "Friday. Correction: Monday.", 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, answer]).incompleteSources).toContain("private");
});

it("pauses a correction to a correction-prefixed question following a status", () => {
  const status = sample("status", "We discussed shipping.", 1);
  const question = { ...sample("question", "Actually, when is payment due?", 2), replyToId: "status" };
  const answer = { ...sample("answer", "Friday. Correction: Monday.", 3), replyToId: "question" };
  expect(twinLearningView([], [], [status, question, answer]).incompleteSources).toContain("private");
});

it("pauses nested correction-prefixed questions when ancestry is ambiguous", () => {
  const old = sample("old", "Q: When is payment due?\nA: Friday.", 1);
  const first = sample("first", "We discussed shipping.", 2);
  const second = { ...sample("second", "The report is ready.", 3), replyToId: "first" };
  const question = { ...sample("question", "Actually, when is payment due?", 4), replyToId: "second" };
  const answer = { ...sample("answer", "A: Monday afternoon.", 5), replyToId: "question" };
  expect(twinLearningView([], [], [old, first, second, question, answer]).incompleteSources).toContain("private");
});

it("pauses an unlabeled answer before a headed FAQ in a reply", () => {
  const question = sample("question", "When is payment due?", 1);
  const old = { ...sample("old", "Friday afternoon.", 2), replyToId: "question" };
  const reply = { ...sample("reply", "Billing FAQ\nMonday afternoon.\nQ: Who approves?\nA: Finance.", 3), replyToId: "question" };
  expect(twinLearningView([], [], [question, old, reply]).incompleteSources).toContain("private");
});

it.each([
  "The deadline is Monday. Can you confirm?",
  "Payment is due Monday at 5 p.m. Can you confirm?",
  "Payment is due Monday at 5 p.m. OK?",
  "Payment is due Monday at 5 p.m. Please confirm?",
  "Payment is due Monday at 5 p.m. agreed?",
  "Payment is due Monday, is that clear?",
  "Payment is due Monday, OK?",
  "Payment is due Monday,OK?",
  "Payment is due Monday, agreed?",
  "Payment is due Monday, isn't it?",
  "Payment is due Monday, what do you think?",
  "Payment is due Monday, sound good?",
  "Payment is due Monday, thoughts?",
  "Hạn thanh toán là thứ Hai, được không?",
  "Hạn thanh toán là thứ Hai được không?",
  "Hạn thanh toán là thứ Hai được không ạ?",
  "Hạn thanh toán là thứ Hai phải không?",
  "Hạn thanh toán là thứ Hai, được chứ?",
  "Hạn thanh toán là thứ Hai, ổn không?",
  "Hạn thanh toán chuyển sang thứ Hai, được chứ?",
  "Hạn thanh toán dời sang thứ Hai được không?",
  "Thứ Hai được không?",
  "Tôi chuyển hạn sang thứ Hai được không?",
  "If paying by card payment moves to Monday, can you confirm?",
  "When paying by card payment is due Monday, thoughts?",
  "If paying by bank transfer, is there a fee now that payment is due Monday?",
  "If we pay via wire transfer the due date is Monday, is there a fee?",
  "Nếu chuyển khoản thì hạn thanh toán là thứ Hai, bạn có mất phí không?",
  "When paying by card, payment is due Monday, thoughts?",
  "When paying by card, is there a fee now that payment is due Monday?",
  "When paying by card payment is due Monday: can you confirm? Can we proceed?",
  "Hạn thanh toán là thứ Hai, có được không?",
  "Tôi chuyển hạn sang thứ Hai nhé?",
  "Payment is due Monday, isn’t it?",
  "Hạn thanh toán là thứ Hai, bạn xác nhận nhé?",
  "Monday?",
  "Thứ Hai?",
  "Thanks, Monday?",
  "Tomorrow?",
  "Next Monday?",
  "Monday afternoon\nCan you confirm?",
  "Monday afternoon — can you confirm?",
  "Payment is due Monday - can you confirm?",
  "Payment is due Monday: can you confirm?",
  "Payment is due Monday: what do you think?",
  "If paying by card the deadline is Monday, can you confirm?",
  "When paying by card the deadline is Monday, OK? Can you confirm?",
  "Payment is due Monday—can you confirm?",
  "Payment is due Monday—what do you think?",
  "Payment is due Monday, confirm?",
  "For this invoice payment is due Monday, can you confirm?",
  "Payment is due Monday, yes?",
  "Monday at 5 pm?",
  "Monday afternoon, can you confirm?",
])("withholds a conflicting statement followed by a question: %s", text => {
  const question = sample("question", "When is payment due?", 1);
  const old = { ...sample("old", "Friday afternoon.", 2), replyToId: "question" };
  const reply = { ...sample("reply", text, 3), replyToId: "question" };
  const view = twinLearningView([], [], [question, old, reply]);
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it.each(["When is payment due? Monday.", "When is payment due? Payment is due Monday. Can you notify finance?", "When is payment due? Payment is due Monday, correct?"])("withholds conflicting answers written on the same line as an unlabelled question: %s", text => {
  const original = sample("original", "Q: When is payment due?\nA: Friday.", 1);
  const later = sample("later", text, 2);
  const view = twinLearningView([], [], [original, later], { thread: "private", message: "original" });
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("keeps an unrelated question followed by an acknowledgment", () => {
  const original = sample("original", "Q: When is payment due?\nA: Friday.", 1);
  const followup = sample("followup", "Can you send the invoice? Thanks!", 2);
  const view = twinLearningView([], [], [original, followup]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(entry => entry.message === "original")).toBe(true);
});

it("does not treat a URL query string as an answer", () => {
  const original = sample("original", "Q: When is payment due?\nA: Friday.", 1);
  const link = sample("link", "See https://example.com/search?q=invoice", 2);
  expect(twinLearningView([], [], [original, link]).incompleteSources).toBeUndefined();
});

it("withholds a URL-only inline answer as conflicting evidence", () => {
  const original = sample("original", "Q: Where is the form?\nA: In the office.", 1);
  const update = sample("update", "Where is the form? https://example.com/new", 2);
  const view = twinLearningView([], [], [original, update], { thread: "private", message: "original" });
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("detects dash-separated corrections to an inline answer", () => {
  const original = sample("original", "Q: When is payment due?\nA: Friday.", 1);
  const correction = { ...sample("correction", "Correction — Monday.", 2), replyToId: "original" };
  const view = twinLearningView([], [], [original, correction], { thread: "private", message: "original" });
  expect(view.examples).toEqual([]);
  expect(view.conflictingQuestions ?? view.incompleteSources).toBeDefined();
});

it("withholds a dash-separated correction embedded in a reply", () => {
  const original = sample("original", "Q: When is payment due?\nA: Friday.", 1);
  const correction = { ...sample("correction", "Sorry. Correction — Monday.", 2), replyToId: "original" };
  const view = twinLearningView([], [], [original, correction], { thread: "private", message: "original" });
  expect(view.examples).toEqual([]);
  expect(view.conflictingQuestions ?? view.incompleteSources).toBeDefined();
});

it("does not treat emphatic punctuation as an answer", () => {
  const original = sample("original", "Q: When is payment due?\nA: Friday.", 1);
  const request = sample("request", "Can you check this?!", 2);
  expect(twinLearningView([], [], [original, request]).incompleteSources).toBeUndefined();
});

it("keeps an independently answered follow-up question", () => {
  const original = sample("original", "Q: When is payment due?\nA: Friday.", 1);
  const question = { ...sample("question", "When does shipping start?", 2), replyToId: "original" };
  const answer = { ...sample("answer", "A: Monday morning.", 3), replyToId: "question" };
  const view = twinLearningView([], [], [original, question, answer]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(entry => entry.question === "When does shipping start?")).toBe(true);
});

it.each(["Correction: The invoice is payable Monday afternoon.", "Answer: Monday afternoon."])("withholds an inline answer after an explicit reply to an intermediate follow-up: %s", text => {
  const original = sample("original", "Q: When is payment due?\nA: Friday.\nThe bank closes early.", 1);
  const followup = { ...sample("followup", "The invoice is payable Friday afternoon.", 2), replyToId: "original" };
  const correction = { ...sample("correction", text, 3), replyToId: "followup" };
  const view = twinLearningView([], [], [original, followup, correction], { thread: "private", message: "original" });
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("does not save a correction-prefixed question as an answer", () => {
  const question = sample("question", "When is payment due?", 1);
  const followup = { ...sample("followup", "Actually, can we pay by card?", 2), replyToId: "question" };
  const view = twinLearningView([], [], [question, followup]);
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("keeps a standalone question containing a decimal fee", () => {
  const question = sample("question", "When is payment due?", 1);
  const followup = { ...sample("followup", "Can we pay the 2.5% processing fee?", 2), replyToId: "question" };
  const view = twinLearningView([], [], [question, followup]);
  expect(view.incompleteSources).toBeUndefined();
});

it("keeps an acknowledged follow-up question", () => {
  const question = sample("question", "When is payment due?", 1);
  const followup = { ...sample("followup", "Thanks, can we pay by card?", 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, followup]).incompleteSources).toBeUndefined();
});

it("keeps a greeting followed by a question", () => {
  const question = sample("question", "When is payment due?", 1);
  const followup = { ...sample("followup", "Hi, can we pay by card?", 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, followup]).incompleteSources).toBeUndefined();
});

it.each(["Can Dr. Smith pay by card?", "Can we pay at example.com?", "Can we pay at 5 p.m. Eastern time?", "Can we pay\nby card?", "Can we pay\nvia bank transfer?", "Can we pay\nthe fee by card?", "Can we pay on Monday–Wednesday?", "Can we pay by card, please?", "Can we pay by card? Can we get a receipt?", "Can we pay by card? Is there a 2.5% fee?", "Which payment methods do you accept?", "Have you received my invoice?", "Was my payment received?", "For this invoice, can we pay by card?", "Hi Alex, can we pay by card?", "Chuyển khoản được không?", "Bạn nhận chuyển khoản không?", "Ngày mai bạn có nhận chuyển khoản không?"])("keeps a formatted follow-up question: %s", text => {
  const question = sample("question", "When is payment due?", 1);
  const followup = { ...sample("followup", text, 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, followup]).incompleteSources).toBeUndefined();
});

it("does not treat a correction word inside a standalone question as a correction", () => {
  expect(hasInlineTwinAnswer("What, actually, is the deadline?")).toBe(false);
  const parent = sample("parent", "Please provide an update.", 1);
  const question = { ...sample("question", "What, actually, is the deadline?", 2), replyToId: "parent" };
  const answer = { ...sample("answer", "Friday afternoon.", 3), replyToId: "question" };
  const view = twinLearningView([], [], [parent, question, answer]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(example => example.message === "answer")).toBe(true);
});

it("preserves ordinary prefixed and follow-up questions", () => {
  expect(hasInlineTwinAnswer("One more question: When is payment due?")).toBe(false);
  const parent = sample("parent", "When is payment due?", 1);
  const question = { ...sample("question", "Thanks. Actually, who approves the invoice?", 2), replyToId: "parent" };
  const answer = { ...sample("answer", "The finance team.", 3), replyToId: "question" };
  const view = twinLearningView([], [], [parent, question, answer]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(example => example.message === "answer")).toBe(true);
});

it("does not pause unrelated status replies containing a correction word", () => {
  const status = sample("status", "The report is ready.", 1);
  const followup = { ...sample("followup", "Thanks. Actually, please send the report.", 2), replyToId: "status" };
  const view = twinLearningView([], [], [status, followup, sample("faq", "Q: Who approves?\nA: Finance.", 3)]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(example => example.message === "faq")).toBe(true);
});

it("does not pause nested status replies containing a correction word", () => {
  const start = sample("start", "Work is underway.", 1);
  const status = { ...sample("status", "The report is ready.", 2), replyToId: "start" };
  const followup = { ...sample("followup", "Thanks. Actually, please send the report.", 3), replyToId: "status" };
  const view = twinLearningView([], [], [start, status, followup, sample("faq", "Q: Who approves?\nA: Finance.", 4)]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(example => example.message === "faq")).toBe(true);
});

it("does not treat a leading correction word in an answer as another answer", () => {
  const view = twinLearningView([], [], [sample("answer", "Q: When is payment due?\nA: Actually, Monday.", 1)]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples).toHaveLength(1);
});

it.each(["Q: When is payment due?\u2028A: Monday.", "Q: When is payment due?\u2029A: Monday."])("withholds contradictions in alternate FAQ formatting: %s", (text) => {
  const view = twinLearningView([], [], [sample("old", "Q: When is payment due?\nA: Friday.", 1), sample("new", text, 2)]);
  expect(view.conflictingQuestions).toContain("When is payment due?");
  expect(view.examples).toEqual([]);
});

it.each([
  "Q: Who approves? A: Finance. Q: When is payment due? A: Monday.",
  "Billing FAQ\nQ: Who approves? A: Finance.\u00a0Q: When is payment due? A: Monday.",
  "Q: When is payment due? A: Friday. Correction: Monday.",
  "Q: When is payment due? Correction: Monday.",
  "Q: When is payment due?A: Monday.",
  "Q: When is payment due A: Monday. Any questions?",
])("pauses ambiguous FAQ pairs bundled on one line: %s", text => {
  const prior = sample("old", "Q: When is payment due?\nA: Friday.", 1);
  const bundle = sample("new", text, 2);
  const view = twinLearningView([], [], [prior, bundle]);
  expect(view.incompleteSources).toContain("private");
  expect(view.examples).toEqual([]);
});

it("screens normalized text for a held credential without exposing it", () => {
  const secret = "mật-khẩu-fixture";
  const remove = addHeldSecretScrubber(text => text.replaceAll(secret, "[held]"));
  try {
    const line = { id: "m", at: 1, role: "user", kind: "text", text: `Stored value ${secret.normalize("NFD")}` } as const;
    expect(twinLearningText(line, undefined, true)).toBe("\u0000");
  } finally { remove(); }
});

it("uses the same normalized style for the learning panel and preview", () => {
  const rows = Array.from({ length: 3 }, (_, i) => sample(`style-${i}`, "Chúng tôi thanh toán".normalize("NFD"), i));
  expect(twinLearningView([], [], rows).style).toEqual(recentTwinStyle(rows));
});

it("does not follow an acknowledgment as an answer ancestor", () => {
  const question = sample("question", "When is payment due?", 1);
  const answer = { ...sample("answer", "Friday afternoon.", 2), replyToId: "question" };
  const thanks = { ...sample("thanks", "Thanks!", 3), replyToId: "question" };
  const followup = { ...sample("followup", "Actually, I meant thanks to the other team.", 4), replyToId: "thanks" };
  const result = twinLearningView([], [], [question, answer, thanks, followup]);
  expect(result.conflictingQuestions).toBeUndefined();
  expect(result.incompleteSources).toContain("private");
  expect(result.examples).toEqual([]);
});

it("recognizes a correction to a multiline answer without pausing unrelated sources", () => {
  const question = sample("question", "When is payment due?", 1);
  const answer = { ...sample("answer", "Friday afternoon.\nPlease notify accounting.", 2), replyToId: "question" };
  const correction = { ...sample("correction", "Correction: Monday afternoon.", 3), replyToId: "answer" };
  const unrelated = sample("unrelated", "Q: Who approves?\nA: Finance.", 4, "other");
  const view = twinLearningView([], [], [question, answer, correction, unrelated]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.conflictingQuestions).toContain("When is payment due?");
  expect(view.examples.some(entry => entry.message === "unrelated")).toBe(true);
});

it("does not attribute a headed FAQ or Portuguese thanks to the parent question", () => {
  const question = sample("question", "When will the shipment arrive?", 1);
  const answer = { ...sample("answer", "Friday afternoon.", 2), replyToId: "question" };
  const faq = { ...sample("faq", "Shipping FAQ\nQ: Who signs for delivery?\nA: The receptionist.", 3), replyToId: "question" };
  const thanks = { ...sample("thanks", "Obrigada!", 4), replyToId: "question" };
  const view = twinLearningView([], [], [question, answer, faq, thanks]);
  expect(view.conflictingQuestions).toBeUndefined();
  expect(view.examples.some(entry => entry.message === "answer")).toBe(true);
  expect(twinEvidenceHash("/srv/reports.")).not.toBe(twinEvidenceHash("/srv/reports"));
  expect(twinEvidenceHash("^report.")).not.toBe(twinEvidenceHash("^report"));
  expect(twinEvidenceHash("Q: Which path?\nA: A:\\reports")).not.toBe(twinEvidenceHash("Q: Which path?\nA: \\reports"));
  const bundle = sample("bundle", "Q: First?\nA: Yes.\nQ: Second?\nA: No.", 5);
  const independent = { ...faq, replyToId: "bundle" };
  expect(twinLearningView([], [], [question, answer, bundle, independent]).incompleteSources).toBeUndefined();
});

it("pauses explicit corrections before supplemental FAQ pairs", () => {
  const old = sample("old", "Q: When is payment due?\nA: Friday.", 1);
  const correction = { ...sample("correction", "Correction: Payment is due Monday.\nQ: Who approves?\nA: Finance.", 2), replyToId: "old" };
  expect(twinLearningView([], [], [old, correction]).incompleteSources).toContain("private");
  expect(twinLearningView([], [], [old, correction], { thread: "private", message: "old" }).examples).toEqual([]);
  const plain = { ...correction, text: "Monday morning.\nQ: Who approves?\nA: Finance." };
  expect(twinLearningView([], [], [old, plain]).incompleteSources).toContain("private");
  expect(twinLearningView([], [], [old, plain], { thread: "private", message: "old" }).examples).toEqual([]);
  const unanswered = { ...correction, text: "Monday morning.\nQ: Who approves?" };
  expect(twinLearningView([], [], [old, unanswered]).incompleteSources).toContain("private");
  expect(twinLearningView([], [], [old, unanswered], { thread: "private", message: "old" }).examples).toEqual([]);
  const headed = { ...correction, text: "Billing FAQ\nCorrection: Monday afternoon.\nQ: Who approves?\nA: Finance." };
  expect(twinLearningView([], [], [old, headed]).incompleteSources).toContain("private");
  expect(twinLearningView([], [], [old, headed], { thread: "private", message: "old" }).examples).toEqual([]);
});

it("uses original text length for source eligibility across Unicode normalization", () => {
  const shrinks = sample("shrinks", "a".repeat(10) + "e\u0301", 1);
  const expands = sample("expands", "a".repeat(10) + "\u0344", 2);
  const view = twinLearningView([], [], [shrinks, expands]);
  expect(view.examples.map(entry => entry.message)).toEqual(["shrinks"]);
  const shortQuestion = sample("short-question", "a".repeat(9) + "\u0344?", 3);
  const shortReply = { ...sample("short-reply", "A sufficiently detailed answer.", 4), replyToId: "short-question" };
  expect(twinLearningView([], [], [shortQuestion, shortReply]).examples.some(entry => entry.message === "short-reply")).toBe(false);
  const longQuestion = sample("long-question", "a".repeat(9) + "e\u0301?", 5);
  const longReply = { ...sample("long-reply", "A sufficiently detailed answer.", 6), replyToId: "long-question" };
  expect(twinLearningView([], [], [longQuestion, longReply]).examples.some(entry => entry.message === "long-reply")).toBe(true);
});

it("separates unanswered questions between FAQ pairs", () => {
  const first = sample("first", "Q: When?\nA: Friday.\nQ: Who approves?\nQ: Where?\nA: London.", 1);
  const second = sample("second", "Q: When?\nA: Friday.", 2, "other");
  const view = twinLearningView([], [], [first, second]);
  expect(view.conflictingQuestions).toBeUndefined();
  expect(view.examples.some(entry => entry.question === "When?" && entry.text === "Friday.")).toBe(true);
  const leading = sample("leading", "Q: Who approves?\nQ: Where?\nA: London.", 3);
  const unrelated = sample("unrelated", "Q: When?\nA: Friday.", 4, "other");
  const result = twinLearningView([], [], [leading, unrelated]);
  expect(result.incompleteSources).toBeUndefined();
  expect(result.examples.some(entry => entry.message === "unrelated")).toBe(true);
});

it("detects corrections to inline pairs and ignores acknowledgements", () => {
  const parent = sample("p", "Q: When is the invoice due?\nA: Friday.", 1);
  const correction = { ...sample("c", "A: Monday.", 2), replyToId: "p" };
  expect(twinLearningView([], [], [parent, correction]).conflictingQuestions).toEqual(["When is the invoice due?"]);
  const thanks = { ...sample("t", "Thanks!", 3), replyToId: "p" };
  expect(twinLearningView([], [], [parent, thanks]).conflictingQuestions).toBeUndefined();
  expect(twinEvidenceHash("  A: same secret answer")).toBe(twinEvidenceHash("A: same secret answer"));
  expect(twinLearningView([], [], [sample("no", "Q: Có duyệt không?\nA: Không.", 1), sample("yes", "Q: Có duyệt không?\nA: Vâng.", 2)]).conflictingQuestions).toEqual(["Có duyệt không?"]);
  const booleanQuestion = sample("boolean", "Có duyệt không?", 1);
  const yes = { ...sample("yes", "Vâng.", 3), replyToId: "boolean" };
  expect(twinLearningView([], [], [booleanQuestion, sample("no", "Q: Có duyệt không?\nA: Không.", 2), yes]).conflictingQuestions).toEqual(["Có duyệt không?"]);
});

it("recognizes a correction to protected inline evidence without exposing its answer", () => {
  const privateAnswer = "Friday; email fixture@example.test for details.";
  const parent = { ...sample("p", "Q: When is payment due?\nA: \u0000", 1), evidenceOnly: true as const, evidenceHash: twinEvidenceHash(privateAnswer) };
  const correction = { ...sample("c", "A: Monday afternoon.", 2), replyToId: "p" };
  const result = twinLearningView([], [], [parent, correction]);
  expect(result.incompleteSources).toEqual(["private"]);
  expect(result.examples).toEqual([]);
  expect(JSON.stringify(result)).not.toContain("fixture@example.test");
  const repeat = { ...sample("repeat", "A: Friday afternoon.", 3), replyToId: "p" };
  const protectedSame = { ...parent, evidenceHash: twinEvidenceHash("Friday afternoon.") };
  expect(twinLearningView([], [], [protectedSame, repeat]).examples).toEqual([]);
  const privateLabel = "Q: Email người@vídụ.vn?\nA: \u0000";
  const first = { ...sample("first", privateLabel, 3), evidenceOnly: true as const, evidenceHash: twinEvidenceHash("One") };
  const second = { ...sample("second", privateLabel, 4), evidenceOnly: true as const, evidenceHash: twinEvidenceHash("Two") };
  const hidden = twinLearningView([], [], [first, second]);
  expect(hidden.incompleteSources).toEqual(["private"]);
  expect(JSON.stringify(hidden)).not.toContain("người@vídụ.vn");
});

it("withholds an answer when a correction replies to that answer", () => {
  const question = sample("q", "When is the invoice due?", 1);
  const answer = { ...sample("a", "Friday afternoon.", 2), replyToId: "q" };
  const correction = { ...sample("c", "A: Monday morning.", 3), replyToId: "a" };
  const result = twinLearningView([], [], [question, answer, correction]);
  expect(result.conflictingQuestions).toEqual([question.text]);
  expect(result.examples).toEqual([]);
  const uncertainAnswer = { ...sample("a", "A: Should we use Friday instead?", 2), replyToId: "q" };
  expect(twinLearningView([], [], [question, uncertainAnswer, correction]).conflictingQuestions).toEqual([question.text]);
  const protectedText = "A: Contact fixture@example.test for Monday.";
  const safe = twinLearningText({ id: "c", at: 3, role: "user", kind: "text", text: protectedText, replyToId: "a" }, { id: "a", at: 2, role: "user", kind: "text", text: answer.text }, true)!;
  const protectedCorrection = { ...sample("c", safe, 3), replyToId: "a", evidenceOnly: true as const, evidenceHash: twinEvidenceHash(protectedText) };
  expect(twinLearningView([], [], [question, answer, protectedCorrection]).conflictingQuestions).toEqual([question.text]);
  const namedCorrection = { ...sample("c", "Correction: payment is due Monday.", 3), replyToId: "a" };
  expect(twinLearningView([], [], [question, answer, namedCorrection]).conflictingQuestions).toEqual([question.text]);
  const commaCorrection = { ...sample("c", "Actually, payment is due Monday.", 3), replyToId: "a" };
  expect(twinLearningView([], [], [question, answer, commaCorrection]).conflictingQuestions).toEqual([question.text]);
});

it("shows a safe question for conflicting short answers without hiding unrelated suggestions", () => {
  const question = sample("q", "When is the invoice due?", 1);
  const friday = { ...sample("friday", "Friday.", 2), replyToId: "q" };
  const monday = { ...sample("monday", "Monday.", 3), replyToId: "q" };
  const other = sample("other", "Q: Who approves?\nA: The finance team.", 4);
  const result = twinLearningView([], [], [question, friday, monday, other]);
  expect(result.conflictingQuestions).toEqual([question.text]);
  expect(result.incompleteSources).toBeUndefined();
  expect(result.examples).toEqual([expect.objectContaining({ message: "other" })]);
});

it("ignores unlabeled follow-ups to answered pairs and recognizes prose punctuation", () => {
  const pair = sample("a", "Q: When is the invoice due?\nA: Friday afternoon.", 1);
  const followup = { ...sample("b", "Please add this to the calendar.", 2), replyToId: "a" };
  const same = sample("c", "Q: When is the invoice due?\nA: Friday afternoon", 3);
  const result = twinLearningView([], [], [pair, followup, same]);
  expect(result.conflictingQuestions).toBeUndefined();
  expect(result.examples).toEqual([expect.objectContaining({ question: "When is the invoice due?" })]);
  expect(twinEvidenceHash("$1.00")).not.toBe(twinEvidenceHash("$1.00."));
  expect(twinEvidenceHash("Payment is due in 30 days.")).toBe(twinEvidenceHash("Payment is due in 30 days"));
  const acknowledgment = { ...sample("thanks", "Thanks for checking.", 4), replyToId: "q" };
  const acknowledged = twinLearningView([], [], [sample("q", "When is the invoice due?", 1), acknowledgment, pair]);
  expect(acknowledged.conflictingQuestions).toBeUndefined();
  expect(acknowledged.examples.some(example => example.message === "thanks")).toBe(false);
  for (const text of ["Thank you very much!", "Cảm ơn bạn!", "Thanks for the update!"]) {
    const thanks = { ...sample("thanks", text, 4), replyToId: "q" };
    expect(twinLearningView([], [], [sample("q", "When is the invoice due?", 1), thanks, pair]).conflictingQuestions).toBeUndefined();
  }
  const calendar = { ...sample("calendar", "Please put it on my calendar.", 5), replyToId: "a" };
  const calendarReply = { ...sample("done", "A: The calendar event has been added.", 6), replyToId: "calendar" };
  expect(twinLearningView([], [], [pair, calendar, calendarReply]).conflictingQuestions).toBeUndefined();
});

it("handles unanswered labels and separates multiple inline answers", () => {
  const original = sample("old", "Q: When is the invoice due?\nA: Friday afternoon.", 1);
  const incomplete = sample("p", "Q: When is the invoice due?\nA:", 2);
  const reply = { ...sample("reply", "Monday afternoon.", 3), replyToId: "p" };
  expect(twinLearningView([], [], [original, incomplete, reply]).conflictingQuestions).toEqual(["When is the invoice due?"]);
  const bundled = sample("bundled", "Q: When is the invoice due?\nA: Friday afternoon.\nQ: Who approves?\nA: The accounts team.", 4);
  expect(twinLearningView([], [], [original, bundled]).conflictingQuestions).toBeUndefined();
  const prior = sample("prior", "Q: Who approves?\nA: The sales team.", 5);
  const view = twinLearningView([], [], [prior, bundled], { thread: "private", message: "prior" });
  expect(view.examples).toEqual([]);
  expect(view.conflictingQuestions).toEqual(["Who approves?"]);
  const heading = sample("heading", "Frequently asked questions\nQ: Who approves?\nA: The accounts team.", 6, "other");
  expect(twinLearningView([], [], [prior, heading], { thread: "private", message: "prior" }).examples).toEqual([]);
  expect(twinLearningView([], [], [prior, heading], { thread: "other", message: "heading" }).examples).toEqual([]);
  expect(twinLearningView([], [], [prior, heading]).examples.some(item => item.message === "heading")).toBe(false);
  const singleCorrection = { ...sample("single-correction", "Correction: The finance team.", 7, "other"), replyToId: "heading" };
  const unrelated = sample("unrelated", "Q: When to ship?\nA: Tomorrow morning.", 8);
  const corrected = twinLearningView([], [], [heading, singleCorrection, unrelated]);
  expect(corrected.incompleteSources).toBeUndefined();
  expect(corrected.examples).toContainEqual(expect.objectContaining({ message: "unrelated" }));
  const spaced = sample("spaced", "Q: When is the invoice due?\nA: Friday.\n\u00a0Q: Who approves?\n\n\u00a0A: The accounts team.", 5);
  expect(twinLearningView([], [], [prior, spaced], { thread: "private", message: "prior" }).examples).toEqual([]);
  expect(twinLearningView([], [], [prior, spaced]).conflictingQuestions).toEqual(["Who approves?"]);
  const protectedBundle = "Q: When is the invoice due?\nA: Email fixture@example.test.\nQ: Who approves?\nA: The accounts team.";
  const protectedRow = { ...sample("protected", "Q: When is the invoice due?\nA: \u0000", 6), evidenceOnly: true as const, evidenceHash: twinEvidenceHash(protectedBundle) };
  const protectedEvidence = twinSupplementalEvidence(protectedRow, protectedBundle);
  const protectedView = twinLearningView([], [], [prior, protectedRow, ...protectedEvidence], { thread: "private", message: "prior" });
  expect(protectedView.examples).toEqual([]);
  expect(protectedView.conflictingQuestions).toEqual(["Who approves?"]);
  expect(JSON.stringify(protectedEvidence)).not.toContain("fixture@example.test");
  const oversized = protectedBundle + "\nQ: More?\nA: More.".repeat(129);
  const limited = twinLearningView([], [], [prior, ...twinSupplementalEvidence(protectedRow, oversized)]);
  expect(limited.examples).toEqual([]);
  expect(limited.incompleteSources).toEqual(["private"]);
  const ambiguous = { ...sample("correction", "Correction: Monday.", 7), replyToId: "bundled" };
  expect(twinLearningView([], [], [original, bundled, ambiguous]).incompleteSources).toEqual(["private"]);
  const unfinished = sample("unfinished", "Q: First?\nA: Yes.\nQ: Second?\nA:", 8);
  const answer = { ...sample("answer", "A: Monday.", 9), replyToId: "unfinished" };
  expect(twinLearningView([], [], [unfinished, answer]).incompleteSources).toEqual(["private"]);
  const noAnswerLabel = sample("unlabeled", "Q: First?\nA: Yes.\nQ: Second?", 8);
  const replyToUnlabeled = { ...sample("reply-unlabeled", "A: Monday.", 9), replyToId: "unlabeled" };
  expect(twinLearningView([], [], [noAnswerLabel, replyToUnlabeled]).incompleteSources).toEqual(["private"]);
  const raw = "Q: First?\nA: A complete answer.\nQ: Second?\nA: A line\nQ: This is a literal label.";
  const extra = twinSupplementalEvidence(sample("source", raw, 8), raw);
  const repeated = sample("repeated", "Q: Second?\nA: A line\nQ: This is a literal label.", 9);
  expect(twinLearningView([], [], [repeated, ...extra]).conflictingQuestions).toBeUndefined();
});

it("retains standalone suggestions in replies without a question chain", () => {
  const update = sample("update", "The shipment has arrived.", 1);
  const rule = { ...sample("rule", "Notify the customer after delivery.", 2), replyToId: "update" };
  expect(twinLearningView([], [], [update, rule]).examples).toContainEqual(expect.objectContaining({ message: "rule" }));
});

it("bounds processing of a very long protected answer", () => {
  const text = "Q: Due date?\nA: " + "a".repeat(200_000);
  expect(twinLearningText({ id: "long", at: 1, role: "user", kind: "text", text }, undefined, true)).toBe("\u0000");
  expect(twinLearningText({ id: "long", at: 1, role: "user", kind: "text", text: "Long notes ".repeat(300) }, undefined, true)).toBeUndefined();
});

it("pauses suggestions when supplemental evidence exceeds the request budget", () => {
  const text = Array.from({ length: 120 }, (_, index) => `Q: ${index}?\nA: Yes.`).join("\n");
  const rows = Array.from({ length: 35 }, (_, index) => sample(`bundle-${index}`, text, index));
  const view = twinLearningView([], [], rows);
  expect(view.examples).toEqual([]);
  expect(view.incompleteSources).toEqual(["private"]);
});

it("surfaces established question and answer pairs across the granted history", () => {
  const history = Array.from({ length: 200 }, (_, index) => sample("message-" + index, "Writing style observed in a newer owner message.", index + 10));
  const question = sample("question", "Ai duyệt yêu cầu xuất hàng?", 2);
  const reply = { ...sample("reply", "Trưởng bộ phận kho duyệt yêu cầu xuất hàng.", 3), replyToId: question.message };
  const correction = sample("correction", "Câu hỏi： AI DUYỆT YÊU CẦU XUẤT HÀNG?\nTrả lời： Quản lý ca duyệt yêu cầu xuất hàng.", 4);
  const otherQuestion = sample("other-question", "When does warehouse inventory start?", 5);
  const otherReply = { ...sample("other-reply", "It starts at nine in the morning.", 6), replyToId: otherQuestion.message };
  const unpaired = { ...sample("unpaired", "Only the payroll team can approve it.", 7, "elsewhere"), replyToId: question.message };
  const view = twinLearningView([], [], [...history, question, reply, correction, otherQuestion, otherReply, unpaired]);
  expect(view.examples.slice(0, 1)).toEqual([
    { thread: "private", message: "other-reply", question: otherQuestion.text, text: otherReply.text },
  ]);
  expect(view.examples).not.toContainEqual(expect.objectContaining({ message: "correction" }));
  expect(view.examples).not.toContainEqual(expect.objectContaining({ message: "reply" }));
  expect(view.examples).not.toContainEqual(expect.objectContaining({ message: "unpaired", question: expect.any(String) }));
  expect(view.examples).toHaveLength(2);
  expect(view.style?.samples).toBe(120);
});

it("suggests repeated owner statements once while retaining distinct corrections", () => {
  const rows = [
    sample("old", "Kỳ thanh toán là 30 ngày.", 1),
    sample("repeat", "Kỳ thanh toán là 30 ngày.", 2),
    sample("correction", "Kỳ thanh toán là 45 ngày.", 3),
    sample("negation", "Kỳ thanh toán không phải 45 ngày.", 4),
    sample("linebreak", "Kỳ thanh toán\nlà 30 ngày.", 5),
  ];
  const examples = twinLearningView([], [], rows).examples;
  expect(examples.map(example => example.message)).toEqual(["linebreak", "negation", "correction", "repeat"]);
});

it("withholds conflicting answers without hiding consistent question and answer pairs", () => {
  const rows = [
    sample("a", "Q: Hạn thanh toán?\nA: 30 ngày.", 1),
    sample("b", "Q: Hạn thanh toán?\nA: 45 ngày.", 2),
    sample("c", "Q: Ai duyệt?\nA: Quản lý.", 3),
    sample("d", "Q: Ai duyệt?\nA: Quản lý.", 4),
  ];
  const view = twinLearningView([], [], rows);
  expect(view.conflictingQuestions).toEqual(["Hạn thanh toán?"]);
  expect(view.examples).toEqual([
    { thread: "private", message: "d", question: "Ai duyệt?", text: "Quản lý." },
  ]);
});

it("withholds an old short answer when a later answer exceeds the lesson limit", () => {
  const view = twinLearningView([], [], [
    sample("old", "Q: Hạn thanh toán?\nA: 30 ngày.", 1),
    sample("new", "Q: Hạn thanh toán?\nA: " + "x".repeat(751), 2),
  ]);
  expect(view.examples).toEqual([]);
  expect(view.conflictingQuestions).toEqual(["Hạn thanh toán?"]);
});

it("validates a reviewed source outside the display limit and normalizes line endings", () => {
  const rows = Array.from({ length: 13 }, (_, i) => sample(`message-${i}`, `Q: Question ${i}?\nA: Answer ${i}.`, i));
  const target = { thread: "private", message: "message-0" };
  expect(twinLearningView([], [], rows).examples.some(entry => entry.message === target.message)).toBe(false);
  expect(twinLearningView([], [], rows, target).examples).toEqual([expect.objectContaining(target)]);
  const same = [sample("first", "Q: Ai duyệt?\nA: Dòng một.\r\nDòng hai.", 1), sample("second", "Q: Ai duyệt?\nA: Dòng một.\nDòng hai.", 2)];
  expect(twinLearningView([], [], same).conflictingQuestions).toBeUndefined();
});

it("keeps an older reviewed source when a newer source agrees, including at the length limit", () => {
  const answer = "x".repeat(374) + "\n" + "y".repeat(375);
  const old = sample("old", `Q: Question?\nA: ${answer}`, 1, "one");
  const newer = sample("new", `Q: Question?\nA: ${answer.replace("\n", "\r\n")}`, 2, "two");
  const rows = [old, newer];
  expect(twinLearningView([], [], rows).examples).toEqual([expect.objectContaining({ thread: "two", message: "new", text: answer })]);
  expect(twinLearningView([], [], rows, { thread: "one", message: "old" }).examples).toHaveLength(1);
  expect(twinLearningView([], [], rows).conflictingQuestions).toBeUndefined();
});

it("counts short replies and overlong equivalent questions as conflict evidence", () => {
  const question = sample("q", "When is the invoice due?", 1);
  const old = { ...sample("old", "It is on Friday.", 2), replyToId: "q" };
  const correction = { ...sample("new", "Monday.", 3), replyToId: "q" };
  const view = twinLearningView([], [], [question, old, correction]);
  expect(view.conflictingQuestions).toEqual([question.text]);
  expect(view.examples.some(entry => entry.message === "old" || entry.message === "new")).toBe(false);
  const longQuestion = "A".repeat(250);
  const longView = twinLearningView([], [], [sample("a", `Q: ${longQuestion}\nA: First answer.`, 1),
    sample("b", `Q: ${longQuestion}?\nA: Other answer.`, 2)]);
  expect(longView.examples).toEqual([]);
  expect(longView.conflictingQuestions).toHaveLength(1);
});

it("withholds an answer when a short parent has a short or overlong correction", () => {
  const question = sample("question", "Due date?", 1);
  const old = sample("old", "Q: Due date?\nA: Friday.", 2);
  const short = { ...sample("short", "Monday.", 3), replyToId: "question" };
  const long = { ...sample("long", "\u0000", 4), replyToId: "question", evidenceOnly: true as const, evidenceHash: twinEvidenceHash("Monday. " + "x".repeat(2_001)) };
  for (const correction of [short, long]) {
    const view = twinLearningView([], [], [question, old, correction]);
    expect(view.examples).toEqual([]);
    expect(view.conflictingQuestions).toEqual(["Due date?"]);
  }
  const inline = { ...sample("inline", "Q: Due date?\nA: \u0000", 5), evidenceOnly: true as const, evidenceHash: twinEvidenceHash("Monday " + "x".repeat(2_001)) };
  expect(twinLearningView([], [], [old, inline]).conflictingQuestions).toEqual(["Due date?"]);
  expect(twinSourceRows([inline])).toEqual([]);
  const other = { ...inline, message: "other", evidenceHash: twinEvidenceHash("Tuesday " + "x".repeat(2_001)) };
  expect(twinLearningView([], [], [inline, other]).incompleteSources).toEqual(["private"]);
  const acknowledgement = sample("ack", "Noted.", 1);
  const explicit = { ...sample("explicit", "Q: Due date?\nA: Friday.", 2), replyToId: "ack" };
  expect(twinLearningView([], [], [acknowledgement, explicit]).examples).toEqual([expect.objectContaining({ message: "explicit" })]);
  const reply = { ...sample("reply", "Invoices are due on Friday.", 3), replyToId: "question" };
  expect(twinLearningView([], [], [question, reply]).examples).toEqual([]);
});

it("uses the same indented Q&A format for ordinary suggestions and protected evidence", () => {
  const old = sample("old", "Q: Due date?\n  A: Friday.", 1);
  const correctionText = "Q: Due date?\n  A: Monday; contact fixture@example.test.";
  const line = { id: "new", at: 2, role: "user", kind: "text", text: correctionText } as const;
  const safe = twinLearningText(line, undefined, true)!;
  const correction = { ...sample("new", safe, 2), evidenceOnly: true as const, evidenceHash: twinEvidenceHash(correctionText) };
  const result = twinLearningView([], [], [old, correction]);
  expect(result.examples).toEqual([]);
  expect(result.conflictingQuestions).toEqual(["Due date?"]);
});

it("detects conflicts between labeled inline and linked answers", () => {
  const inline = sample("inline", "Q: When is the invoice due?\nA: Friday.", 1, "one");
  const parent = sample("parent", "Q: When is the invoice due?", 2, "two");
  const reply = { ...sample("reply", "A: Monday.", 3, "two"), replyToId: "parent" };
  const view = twinLearningView([], [], [inline, parent, reply]);
  expect(view.conflictingQuestions).toEqual(["When is the invoice due?"]);
  expect(view.examples).toEqual([]);
  expect(twinLearningView([], [], [inline, parent, reply], { thread: "one", message: "inline" }).examples).toEqual([]);
  const noMark = { ...parent, text: "Q: When is the invoice due" };
  const withoutMark = twinLearningView([], [], [inline, noMark, reply]);
  expect(withoutMark.conflictingQuestions).toEqual(["When is the invoice due"]);
  expect(withoutMark.examples).toEqual([]);
});

it("checks an edited lesson question against conflicts beyond the display limit", () => {
  const source = sample("source", "A standalone owner statement.", 0);
  const conflicts = Array.from({ length: 13 }, (_, i) => [
    sample(`old-${i}`, `Q: Topic ${i}?\nA: First answer.`, 10 + i * 2),
    sample(`new-${i}`, `Q: Topic ${i}?\nA: Other answer.`, 11 + i * 2),
  ]).flat();
  const rows = [source, ...conflicts];
  expect(twinLearningView([], [], rows).conflictingQuestions).not.toContain("Topic 0?");
  expect(twinLearningView([], [], rows, { thread: "private", message: "source", question: "Topic 0?" }).examples).toEqual([]);
});

it("does not offer a linked heading containing a conflicting FAQ", () => {
  const parent = sample("parent", "Please explain the approval policy?", 1, "one");
  const reply = { ...sample("reply", "FAQ\nQ: Who approves?\nA: Finance.", 2, "one"), replyToId: "parent" };
  const other = sample("other", "Q: Who approves?\nA: Sales.", 3, "two");
  const view = twinLearningView([], [], [parent, reply, other]);
  expect(view.conflictingQuestions).toContain("Who approves?");
  expect(view.examples.some(entry => entry.message === "reply")).toBe(false);
  expect(twinLearningView([], [], [parent, reply, other], { thread: "one", message: "reply" }).examples).toEqual([]);
});

it("pauses a source when a plain reply could answer an unfinished bundled FAQ", () => {
  const old = sample("old", "Q: Who approves shipments?\nA: The sales team.", 1, "one");
  const bundle = sample("bundle", "Q: When?\nA: Friday.\nQ: Who approves shipments?\nA:", 2, "two");
  const reply = { ...sample("reply", "The finance team.", 3, "two"), replyToId: "bundle" };
  const rows = [old, bundle, reply];
  expect(twinLearningView([], [], rows).incompleteSources).toContain("two");
  expect(twinLearningView([], [], rows).examples).toEqual([]);
  expect(twinLearningView([], [], rows, { thread: "one", message: "old" }).examples).toEqual([]);
});

it("pauses a headed unanswered FAQ and ignores acknowledgments to complete bundles", () => {
  const old = sample("old", "Q: When is the invoice due?\nA: Friday afternoon.", 1, "one");
  const heading = sample("heading", "Invoice FAQ\nQ: When is the invoice due?\nA:", 2, "two");
  const reply = { ...sample("reply", "Monday morning.", 3, "two"), replyToId: "heading" };
  expect(twinLearningView([], [], [old, heading, reply]).incompleteSources).toContain("two");
  expect(twinLearningView([], [], [old, heading, reply], { thread: "one", message: "old" }).examples).toEqual([]);
  const noAnswer = { ...heading, text: "Billing FAQ\nQ: When is the invoice due?" };
  expect(twinLearningView([], [], [old, noAnswer, reply]).incompleteSources).toContain("two");
  const bundle = sample("bundle", "Q: A?\nA: First.\nQ: B?\nA: Second.", 4, "two");
  const thanks = { ...sample("thanks", "Thanks for checking.", 5, "two"), replyToId: "bundle" };
  const view = twinLearningView([], [], [old, bundle, thanks]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(entry => entry.message === "old")).toBe(true);
  const followup = { ...sample("followup", "Could you send the invoice?", 6, "two"), replyToId: "bundle" };
  expect(twinLearningView([], [], [old, bundle, followup]).incompleteSources).toBeUndefined();
});

it("recognizes decomposed protected answer labels", () => {
  const parent = sample("parent", "Q: Due date?\nA: Friday afternoon.", 1);
  const raw = "Trả lời: Monday, contact fixture@example.test.".normalize("NFD");
  const line = { id: "reply", at: 2, role: "user", kind: "text", text: raw, replyToId: "parent" } as const;
  const message = { id: "parent", at: 1, role: "user", kind: "text", text: parent.text } as const;
  expect(twinLearningText(line, message, true)).toBe("A: \u0000");
});

it("recognizes decomposed Vietnamese labels and separates a trailing unanswered question", () => {
  const first = sample("first", "Hỏi: Ai duyệt?\nĐáp: Kế toán.", 1, "one");
  const second = sample("second", "Hỏi: Ai duyệt?\nĐáp: Bán hàng.".normalize("NFD"), 2, "two");
  const conflict = twinLearningView([], [], [first, second]);
  expect(conflict.conflictingQuestions).toContain("Ai duyệt?");
  expect(conflict.examples).toEqual([]);
  const trailing = sample("trailing", "Q: When is it due?\nA: Monday.\nQ: Who approves?", 1);
  const agreement = sample("agreement", "Q: When is it due?\nA: Monday.", 2, "other");
  const view = twinLearningView([], [], [trailing, agreement]);
  expect(view.conflictingQuestions).toBeUndefined();
  expect(view.examples[0]?.text).toBe("Monday.");
});

it("detects conflicts in FAQ messages with carriage-return line endings", () => {
  const first = sample("first", "Q: When is payment due?\nA: Friday.", 1, "one");
  const second = sample("second", "Q: When is payment due?\rA: Monday.", 2, "two");
  const view = twinLearningView([], [], [first, second]);
  expect(view.conflictingQuestions).toContain("When is payment due?");
  expect(view.examples).toEqual([]);
});

it("withholds an unlabeled question followed by an answer", () => {
  const old = sample("old", "Q: When is payment due?\nA: Friday.", 1, "one");
  const other = sample("other", "When is payment due?\nA: Monday morning.", 2, "two");
  const view = twinLearningView([], [], [old, other]);
  expect(view.incompleteSources).toContain("two");
  expect(view.examples).toEqual([]);
  expect(twinLearningView([], [], [old, other], { thread: "one", message: "old" }).examples).toEqual([]);
  for (const text of ["FAQ\nWhen is payment due?\nA: Monday.", "When is payment due?\nCorrection: Monday.", "Q: When is payment due?\nCorrection: Monday."]) {
    const candidate = { ...other, text };
    expect(twinLearningView([], [], [old, candidate]).incompleteSources).toContain("two");
    expect(twinLearningView([], [], [old, candidate], { thread: "one", message: "old" }).examples).toEqual([]);
  }
  const plain = { ...other, text: "When is payment due?\nMonday" };
  expect(twinLearningView([], [], [old, plain]).incompleteSources).toContain("two");
  expect(twinLearningView([], [], [old, plain], { thread: "one", message: "old" }).examples).toEqual([]);
});

it.each(["Correction: Monday.", "A: Monday."])("withholds inline questions with a second answer: %s", second => {
  const row = sample("mixed", `Q: When is payment due?\nA: Friday.\n${second}`, 1);
  expect(twinLearningView([], [], [row]).incompleteSources).toContain("private");
  expect(twinLearningView([], [], [row], { thread: "private", message: "mixed" }).examples).toEqual([]);
  const question = sample("question", "When is payment due?", 1);
  const reply = { ...sample("reply", `A: Friday.\n${second}`, 2), replyToId: "question" };
  expect(twinLearningView([], [], [question, reply]).incompleteSources).toContain("private");
  expect(twinLearningView([], [], [question, reply], { thread: "private", message: "reply" }).examples).toEqual([]);
  const heading = { ...sample("heading", `Billing FAQ\nQ: When is payment due?\nA: Friday.\n${second}`, 3), replyToId: "question" };
  expect(twinLearningView([], [], [question, heading]).incompleteSources).toContain("private");
});

it("does not mistake comma-separated answer text for an answer label", () => {
  const row = sample("options", "Q: Which options are supported?\nA: A, B and C.", 1);
  const view = twinLearningView([], [], [row]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples).toContainEqual(expect.objectContaining({ question: "Which options are supported?", text: "A, B and C." }));
});

it("preserves actually as prose in answers and as a standalone question", () => {
  const prose = sample("prose", "Q: Is shipping free?\nA: Actually, shipping costs five dollars.", 1);
  expect(twinLearningView([], [], [prose]).examples).toContainEqual(expect.objectContaining({ message: "prose" }));
  const old = sample("old", "Q: Actually, when is payment due?\nA: Friday.", 2, "one");
  const question = sample("question", "Actually, when is payment due?", 3, "two");
  const reply = { ...sample("reply", "Monday afternoon.", 4, "two"), replyToId: "question" };
  const view = twinLearningView([], [], [old, question, reply]);
  expect(view.conflictingQuestions).toContain("Actually, when is payment due?");
  expect(view.examples).toEqual([]);
  const unrelated = sample("unrelated", "We discussed shipping.", 5, "two");
  const linkedQuestion = { ...question, replyToId: "unrelated" };
  const linkedView = twinLearningView([], [], [old, unrelated, linkedQuestion, reply]);
  expect(linkedView.conflictingQuestions).toContain("Actually, when is payment due?");
  expect(twinLearningView([], [], [old, unrelated, linkedQuestion, reply], { thread: "one", message: "old" }).examples).toEqual([]);
  const inline = sample("inline", "Q: Is shipping free?\nA: Actually, shipping costs five dollars.", 6, "one");
  const parent = sample("parent", "Is shipping free?", 7, "two");
  const linked = { ...sample("linked", "Actually, shipping costs five dollars.", 8, "two"), replyToId: "parent" };
  expect(twinLearningView([], [], [inline, parent, linked]).conflictingQuestions).toBeUndefined();
});

it("pauses multiline linked questions before accepting contradictory answers", () => {
  const old = sample("old", "Q: When is the invoice due?\nA: Friday.", 1, "one");
  const question = sample("question", "When is the\ninvoice due?", 2, "two");
  const reply = { ...sample("reply", "Monday afternoon.", 3, "two"), replyToId: "question" };
  const rows = [old, question, reply];
  expect(twinLearningView([], [], rows).incompleteSources).toContain("two");
  expect(twinLearningView([], [], rows).examples).toEqual([]);
  expect(twinLearningView([], [], rows, { thread: "one", message: "old" }).examples).toEqual([]);
  const labeled = { ...question, text: "Q: When is the\ninvoice due" };
  const labeledReply = { ...reply, text: "A: Monday afternoon." };
  expect(twinLearningView([], [], [old, labeled, labeledReply]).incompleteSources).toContain("two");
  expect(twinLearningView([], [], [old, labeled, labeledReply], { thread: "one", message: "old" }).examples).toEqual([]);
  const wrappedPair = sample("wrapped", "Q: When is the\ninvoice due?\nA: Monday.", 3, "two");
  expect(twinLearningView([], [], [old, wrappedPair]).incompleteSources).toContain("two");
  expect(twinLearningView([], [], [old, wrappedPair], { thread: "one", message: "old" }).examples).toEqual([]);
  const bundled = sample("bundled", "Q: Who approves?\nA: Finance.\nQ: When is the\ninvoice due?\nA: Monday.", 4, "two");
  expect(twinLearningView([], [], [old, bundled]).incompleteSources).toContain("two");
  expect(twinLearningView([], [], [old, bundled], { thread: "one", message: "old" }).examples).toEqual([]);
  const blank = { ...bundled, text: "Q: Who approves?\nA: Finance.\nQ: When is the\n\ninvoice due?\nA: Monday." };
  expect(twinLearningView([], [], [old, blank]).incompleteSources).toContain("two");
  const thanks = { ...reply, text: "Thanks!" };
  expect(twinLearningView([], [], [old, question, thanks]).incompleteSources).toBeUndefined();
});

it("retains unrelated examples when safe secondary questions conflict", () => {
  const first = sample("first", "Q: Due date?\nA: Friday.\nQ: Who approves?\nA: Finance.", 1, "one");
  const second = sample("second", "Q: Due date?\nA: Friday.\nQ: Who approves?\nA: Sales.", 2, "two");
  const view = twinLearningView([], [], [first, second]);
  expect(view.incompleteSources).toBeUndefined();
  expect(view.conflictingQuestions).toContain("Who approves?");
  expect(view.examples.some(entry => entry.question === "Due date?")).toBe(true);
});

it("counts pre-expanded evidence across the request", () => {
  const rows: TwinLearningRow[] = Array.from({ length: 4_001 }, (_, i) => ({ ...sample(`parent#${i}`, "Q: Safe?\nA: \u0000", i), evidenceOnly: true as const, evidenceHash: "hash" }));
  rows.push(...Array.from({ length: 3 }, (_, i) => sample(`style-${i}`, "We send reports on Fridays.", i)));
  rows.push(sample("unrelated", "An unrelated standalone source.", 0, "other"));
  const view = twinLearningView([], [], rows);
  expect(view.incompleteSources).toContain("private");
  expect(view.incompleteSources).not.toContain("other");
  expect(view.examples).toEqual([]);
  expect(view.style).toEqual(recentTwinStyle(rows));
});

it("honors explicit answer and question labels before punctuation", () => {
  const inline = sample("inline", "Q: When is the invoice due?\nA: Friday.", 1, "one");
  const parent = sample("parent", "Q: When is the invoice due", 2, "two");
  const answer = { ...sample("answer", "A: Could you send the receipt instead?", 3, "two"), replyToId: "parent" };
  const followup = { ...sample("followup", "Q: Can you send it", 4, "two"), replyToId: "parent" };
  const view = twinLearningView([], [], [inline, parent, answer, followup]);
  expect(view.conflictingQuestions).toEqual(["When is the invoice due"]);
  expect(view.examples).toEqual([]);
  const questionOnly = twinLearningView([], [], [inline, parent, followup]);
  expect(questionOnly.conflictingQuestions).toBeUndefined();
});

it("withholds replies to short unbound parents and retains long parent fallback", () => {
  const short = sample("short", "Due date?", 1);
  const reply = { ...sample("reply", "Invoices are due on Friday.", 2), replyToId: "short" };
  const later = Array.from({ length: 130 }, (_, i) => sample(`later-${i}`, `Recent standalone statement ${i}.`, i + 3));
  expect(twinLearningView([], [], [short, reply, ...later]).examples.some(entry => entry.message === "reply")).toBe(false);
  expect(twinLearningView([], [], [short, reply, ...later], { thread: "private", message: "reply" }).examples).toEqual([]);
  const long = sample("long", "A".repeat(251) + "?", 1);
  const longReply = { ...sample("long-reply", "A sufficiently detailed answer.", 2), replyToId: "long" };
  expect(twinLearningView([], [], [long, longReply]).examples).toEqual([expect.objectContaining({ message: "long-reply" })]);
});

it("prefers a full question over an agreeing questionless reply", () => {
  const parent = sample("q", "Due date?", 1);
  const explicit = sample("explicit", "Q: Due date?\nA: Friday afternoon.", 2);
  const reply = { ...sample("reply", "Friday afternoon.", 3), replyToId: "q" };
  const duplicate = sample("plain", "Friday afternoon.", 4);
  const examples = twinLearningView([], [], [parent, explicit, reply, duplicate]).examples;
  expect(examples[0]).toMatchObject({ message: "explicit", question: "Due date?" });
});

it("keeps existing source digests stable when short replies are read as conflict evidence", () => {
  const parent = { ...sample("parent", "Monday?", 1), replyToId: "earlier" };
  const reply = { ...sample("reply", "The date is Friday afternoon.", 2), replyToId: "parent" };
  const previous = twinSourceIndex([reply])("private", "reply");
  expect(twinSourceIndex(twinSourceRows([parent, reply]))("private", "reply")).toEqual(previous);
});

it("filters automated messages, provider text, attachments and recognized secrets before extraction", () => {
  const message = { id: "m", at: 0, role: "user", kind: "text", text: "Use this approved synthetic answer." } as const;
  expect(twinLearningText(message)).toBe(message.text);
  expect(twinLearningText({ ...message, role: "bot" })).toBeUndefined();
  expect(twinLearningText({ ...message, automated: true })).toBeUndefined();
  expect(twinLearningText({ ...message, relayed: true })).toBeUndefined();
  expect(twinLearningText({ ...message, workBotReviewHold: true })).toBeUndefined();
  const parent = { ...message, id: "question", text: "Who reviews the inventory?" };
  const reply = { ...message, replyToId: parent.id };
  expect(twinLearningText(reply, parent)).toBe(message.text);
  expect(twinLearningText(reply)).toBeUndefined();
  expect(twinLearningText(reply, { ...parent, workBotReviewHold: true })).toBeUndefined();
  expect(twinLearningText({ ...message, workBotRouting: { state: "held_for_review" } })).toBeUndefined();
  expect(twinLearningText({ ...message, text: "Contact fixture@example.test to see the memo." })).toBeUndefined();
  expect(twinLearningText({ ...message, text: "Contact người@vídụ.vn to see the memo." })).toBeUndefined();
  expect(twinLearningText({ ...message, text: "Contact support@example.xn--p1ai to see the memo." })).toBeUndefined();
  expect(twinLearningText({ ...message, text: "Contact owner@example.com--I'll reply." })).toBeUndefined();
  expect(twinLearningText({ ...message, text: "Contact ngu\u031bo\u031bi@vi\u0301du\u0323.vn to see the memo." })).toBeUndefined();
  expect(twinLearningText({ ...message, text: "Run npm install widget@latest before opening it." })).toBe("Run npm install widget@latest before opening it.");
  expect(twinLearningText({ ...message, text: "Please call 090 000 0000 to continue." })).toBeUndefined();
  expect(twinLearningText({ ...message, text: "Monday." })).toBeUndefined();
  expect(twinLearningText({ ...message, text: "Monday." }, undefined, true)).toBe("Monday.");
  expect(twinLearningText({ ...reply, text: "x".repeat(2_001) }, parent, true)).toBe("\u0000");
  expect(twinLearningText({ ...message, text: "Q: Due date?\nA: " + "x".repeat(2_001) }, undefined, true)).toBe("\u0000");
  expect(twinLearningText({ ...reply, text: "  Q: Due date?\nA: " + "x".repeat(2_001) }, parent, true)).toBe("\u0000");
  expect(twinLearningText({ ...reply, text: "x".repeat(2_001) + "?" }, parent, true)).toBe("\u0000");
  expect(twinLearningText({ ...message, text: "Q: fixture@example.test?\nA: " + "x".repeat(2_001) }, undefined, true)).toBe("\u0000");
  expect(twinLearningText({ ...message, text: "Q: Due date?\nA: Email fixture@example.test" }, undefined, true)).toBe("Q: Due date?\nA: \u0000");
  expect(twinLearningText({ ...reply, text: "Contact fixture@example.test" }, parent, true)).toBe("\u0000");
  expect(twinLearningText({ ...reply, text: "A: Contact fixture@example.test?" }, parent, true)).toBe("A: \u0000");
  expect(twinLearningText({ ...reply, text: "Q: Contact fixture@example.test" }, parent, true)).toBeUndefined();
  expect(twinLearningText({ ...message, text: "Q: -----BEGIN PRIVATE KEY-----\nA: synthetic fixture\n-----END PRIVATE KEY-----" }, undefined, true)).toBe("\u0000");
});
