import {
  AI_TWIN_LESSON_ANSWER_MAX, AI_TWIN_LESSON_QUESTION_MAX, type AiTwinLearnedStyle, type AiTwinLearningExample, type AiTwinLearningView,
} from "../shared/ai-twin.ts";
import { containsTwinCredential, sensitiveTwinLesson } from "../shared/ai-twin-sensitive.ts";
import { createHash } from "node:crypto";
import { routedWorkMarker } from "./delta-context.ts";
import { twinLessonKey } from "./ai-twin-lessons.ts";
import type { Message } from "./store.ts";

export type TwinLearningRow = Pick<AiTwinLearningExample, "thread" | "message" | "text"> & { ts: number; replyToId?: string; evidenceOnly?: true; evidenceHash?: string; incompleteEvidence?: true; multipleQuestions?: true; sourceEligible?: boolean };

const answerHash = (answer: string) => {
  let normalized = answer.normalize("NFC").replace(/\r\n?|[\u2028\u2029]/gu, "\n").trim().replace(/^(?:Correction|Actually|Đính chính|Sửa lại)[^\S\n]*[:：,，—–-][^\S\n]*/iu, "");
  if (normalized.endsWith(".")) {
    const prefix = normalized.slice(0, -1);
    const final = Array.from(prefix.slice(-8)).slice(-2);
    const dot = prefix.lastIndexOf(".");
    const domain = dot >= 0 && /^[\p{L}]{2,}$/u.test(prefix.slice(dot + 1));
    if (final.length === 2 && final.every(char => /^[\p{L}\p{M}]$/u.test(char)) && !domain && !/[/\\^$*+=[\]{}()|<>`@]/u.test(prefix)) normalized = prefix;
  }
  return createHash("sha256").update(normalized).digest("hex");
};
const normalizeLearningText = (text: string) => text.normalize("NFC").replace(/\r\n?|[\u2028\u2029]/gu, "\n");
const withoutQuestionLabel = (text: string) => text.replace(/^(?:Q|Question|Hỏi|Câu hỏi)[^\S\r\n\u2028\u2029]*[:：][^\S\r\n\u2028\u2029]*/iu, "").trim();
const withoutAnswerLabel = (text: string) => text.replace(/^(?:A|Answer|Đáp|Trả lời)[^\S\r\n\u2028\u2029]*[:：][^\S\r\n\u2028\u2029]*|^(?:Correction|Actually|Đính chính|Sửa lại)[^\S\r\n\u2028\u2029]*[:：,，—–-][^\S\r\n\u2028\u2029]*/iu, "").trim();
const hasQuestionLabel = (text: string) => /^(?:Q|Question|Hỏi|Câu hỏi)[^\S\r\n\u2028\u2029]*[:：]/iu.test(text);
const hasAnswerLabel = (text: string) => /^(?:A|Answer|Đáp|Trả lời)[^\S\r\n\u2028\u2029]*[:：]/iu.test(text);
const hasCorrectionLabel = (text: string) => /^(?:Correction|Actually|Đính chính|Sửa lại)[^\S\r\n\u2028\u2029]*[:：,，—–-]/iu.test(text);
export function hasTwinAnswerMarker(value: string, afterFirst = false): boolean {
  return normalizeLearningText(value).split("\n").some((line, index) => (!afterFirst || index > 0) && (hasAnswerLabel(line.trimStart()) || hasCorrectionLabel(line.trimStart())));
}
export const isTwinAcknowledgment = (text: string) => /^(?:(?:thanks|thank you)(?: very much| for (?:checking|letting me know|your help|the update))?|noted|got it|cảm ơn(?: bạn)?|đã rõ|obrigad[oa])[!.\s]*$/iu.test(text.normalize("NFC").trim());
function isPaymentFeeQuestion(text: string): boolean {
  const clauses = text.replace(/[^\S\n]+/gu, " ").split(/ *[,，] */u);
  if (clauses.length !== 2) return false;
  const [condition, question] = clauses as [string, string];
  if (/^(?:is there (?:a|any) fee|are there any fees)\s*[?？]$/iu.test(question)) {
    return /^(?:when|if) (?:paying|(?:i|we|you) pay) (?:by|via|with) (?:(?:(?:a|my|our|your) )?(?:(?:credit|debit) )?card|cash|(?:bank|wire) transfer)$/iu.test(condition);
  }
  if (/^(?:(?:tôi|mình|bạn) )?có (?:(?:mất|tốn) phí|phụ phí) không(?: ạ)?\s*[?？]$/iu.test(question)) {
    return /^(?:khi|nếu) (?:(?:tôi|mình|bạn) )?(?:thanh toán (?:bằng|qua) (?:thẻ(?: (?:tín dụng|ghi nợ))?|tiền mặt|chuyển khoản(?: ngân hàng)?)|chuyển khoản(?: ngân hàng)?)$/iu.test(condition);
  }
  return false;
}
export function hasAmbiguousTwinAnswerQuestion(value: string): boolean {
  if (value.length > 2_000) return true;
  let text = normalizeLearningText(value).replaceAll("’", "'").trim();
  if (!/[?？]$/u.test(text)) return false;
  const labeledQuestion = hasQuestionLabel(text);
  if (labeledQuestion) text = withoutQuestionLabel(text);
  const first = /^([^.!。！,，\n]{1,80}[.!。！,，])\s+/u.exec(text);
  if (first && (isTwinAcknowledgment(first[1]!.replace(/[,，]$/u, "")) || /^(?:hi|hello|chào|xin chào)(?:\s+\p{L}+)?[!.。,，]*$/iu.test(first[1]!))) text = text.slice(first[0].length);
  if (/^(?:(?:next|this)\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|thứ\s+(?:hai|ba|tư|năm|sáu|bảy)|chủ nhật|hôm nay|ngày mai)(?:\s+(?:morning|afternoon|evening|next week|this week|sáng|chiều|tối|tuần này|tuần tới)){0,3}(?:\s+(?:at|lúc)\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|giờ)?)?\s*[?？]$/iu.test(text)) return true;
  text = text.replace(/^actually\s*[,，]\s+(?=(?:(?:can|could|would|will|should)\s+(?:we|i|you)|is|are|do|does|why|what|when|where|who|how)\b)/iu, "");
  const questionLead = /^(?:can|could|would|will|should|must|is|are|was|were|do|does|did|have|has|had|may|which|why|what|when|where|who|how)\b/iu.test(text);
  if (questionLead) text = text.replace(/\b(?:Dr|Mr|Mrs|Ms)\.(?=\s+\p{Lu}\p{Ll})/gu, match => match.slice(0, -1));
  text = text.replace(/\b(?:[A-Za-z]\.){2,}/gu, (match, offset: number, whole: string) => {
    const following = whole.slice(offset + match.length);
    return (!questionLead && /^\s+\p{Lu}/u.test(following)) || /^\s+(?:can|could|would|is|are|do|does|should|will|why|what|when|where|who|how|ok|okay|right|correct|agreed|please|confirm)\b/iu.test(following) ? `${match.replaceAll(".", "")}.` : match.replaceAll(".", "");
  });
  const clauses = text.split(/[?？]/u).map(clause => clause.trim()).filter(Boolean);
  if (clauses.length > 1 && clauses.every(clause => /^(?:can|could|would|will|should|must|is|are|was|were|do|does|did|have|has|had|may|which|why|what|when|where|who|how)\b/iu.test(clause) && !/[.!。！;；,:：，\n—–]/u.test(clause.replace(/(?<=\d)\.(?=\d)/gu, "")))) return false;
  const contextualQuestion = /^(?:for|about|regarding)\s+(?:this|the|your|our)\s+(?:invoice|order|payment|receipt|account|contract|delivery|refund)\s*[,，]\s*(?:can|could|would|will|should|is|are|do|does|why|what|when|where|who|how)\b[^,，]*[?？]$/iu.test(text);
  const paymentMethodQuestion = isPaymentFeeQuestion(text);
  const wrappedQuestion = questionLead && /^[^\n]+\n\s*(?:by|with|in|on|at|for|from|to|using|via|the\s+(?:fee|invoice|amount|bill|payment))\b[^\n]*[?？]$/iu.test(text);
  const politeQuestion = questionLead && /^[^,，\n]+[,，]\s*please\s*[?？]$/iu.test(text);
  const afterLabel = text.replace(/^(?:Q|Question|Hỏi|Câu hỏi)[^\S\n]*[:：]/iu, "");
  const vietnameseQuestion = /(?:^|[^\p{L}\p{N}])(?:bao nhiêu|khi nào|làm sao|thế nào|ở đâu|tại sao|vì sao|ai|gì|được không|có thể)(?=$|[^\p{L}\p{N}])/iu.test(text) || /(?:^|[^\p{L}\p{N}])(?:không|chứ|chưa)(?:\s+ạ)?\s*[?？]$/iu.test(text);
  const vietnameseAssertion = /(?:^|[^\p{L}\p{N}])(?:là|đã|sẽ|phải|chuyển\s+(?:hạn|sang)|dời\s+sang|thứ\s+(?:hai|ba|tư|năm|sáu|bảy)|chủ nhật)(?=$|[^\p{L}\p{N}])[^?？\n]{0,120}(?:đúng không|được không|phải không|được chứ|ổn không|nhé)(?:\s+ạ)?\s*[?？]$/iu.test(text);
  const conditionalAssertion = /^(?:if|when|unless|while)\b[^?？]*[,，]\s*(?:thoughts|what do you think|any objections)\s*[?？]$/iu.test(text);
  const unclearQuestion = !questionLead && !contextualQuestion && !paymentMethodQuestion && !labeledQuestion && !vietnameseQuestion;
  return vietnameseAssertion || conditionalAssertion || unclearQuestion || /(?:[.!。！;；?？]\s+\S|[.!。！;；?？](?=\p{Lu})|(?<=\s)[-—–]\s+\S)/u.test(text.slice(0, -1)) || /[-—–:：]\s*(?:can|could|would|will|please|is|are|do|does|should|ok|okay|right|correct|agreed|what|why|how|when|where|who|confirm)\b/iu.test(afterLabel) || (!wrappedQuestion && /\n\s*\S/u.test(text)) || (!contextualQuestion && !paymentMethodQuestion && !politeQuestion && /[,，]\s*(?:(?:can|could|would|will|please|is|isn't|are|do|does|should|ok|okay|right|correct|agreed|yes|sounds? good|what|why|how|when|where|who|confirm)\b|(?:bạn|anh|chị|em|vui lòng|đúng không|được không)(?=$|[^\p{L}\p{N}]))/iu.test(text));
}
export function isIndependentTwinQuestion(value: string): boolean {
  const text = normalizeLearningText(value).trim();
  return hasQuestionLabel(text) || twinHasQuestionMarker(text) || (!hasAnswerLabel(text) && !hasCorrectionLabel(text) && /[?？]$/u.test(text));
}
export function hasTwinQuestionAncestor<T extends { text?: string; replyToId?: string }>(parent: T | undefined, find: (id: string) => T | undefined, cache: WeakMap<T, boolean>): boolean {
  const seen = new Set<T>(), path: T[] = [];
  let result = false;
  while (parent) {
    const known = cache.get(parent);
    if (known !== undefined) { result = known; break; }
    if (seen.has(parent)) break;
    seen.add(parent); path.push(parent);
    if (isTwinAcknowledgment(parent.text ?? "")) break;
    if (isIndependentTwinQuestion(parent.text ?? "")) { result = true; break; }
    if (hasCorrectionLabel(parent.text ?? "") && /[?？]$/u.test((parent.text ?? "").trim())) {
      const previous = parent.replyToId ? find(parent.replyToId) : undefined;
      if (!parent.replyToId || (previous && !previous.replyToId && !hasQuestionLabel(previous.text ?? "") && !/[?？]$/u.test(previous.text ?? "") && !longInline(previous.text ?? ""))) { result = true; break; }
    }
    if (!parent.replyToId) break;
    parent = find(parent.replyToId);
  }
  for (const item of path) cache.set(item, result);
  return result;
}
export const twinHasQuestionMarker = (text: string) => /(?:^|\n)[^\S\r\n\u2028\u2029]*(?:Q|Question|Hỏi|Câu hỏi)[^\S\r\n\u2028\u2029]*[:：]/iu.test(normalizeLearningText(text));
export function twinHasMultipleQuestions(text: string): boolean {
  const marker = /(?:^|\n)[^\S\r\n\u2028\u2029]*(?:Q|Question|Hỏi|Câu hỏi)[^\S\r\n\u2028\u2029]*[:：]/giu;
  text = normalizeLearningText(text);
  return Boolean(marker.exec(text) && marker.exec(text));
}
const nextQuestionBoundary = () => /\r?\n(?=[^\S\r\n\u2028\u2029]*(?:Q|Question|Hỏi|Câu hỏi)[^\S\r\n\u2028\u2029]*[:：][^\r\n]*(?:\r?\n(?:[^\S\r\n\u2028\u2029]*\r?\n)*[^\S\r\n\u2028\u2029]*(?:A|Answer|Đáp|Trả lời|Q|Question|Hỏi|Câu hỏi)[^\S\r\n\u2028\u2029]*[:：]|$))/giu;
export const hasWrappedTwinQuestion = (text: string) => /(?:^|\n)[^\S\n]*(?:Q|Question|Hỏi|Câu hỏi)[^\S\n]*[:：][^\n]*\n(?:[^\S\n]*\n)*[^\S\n]*(?!(?:A|Answer|Đáp|Trả lời|Q|Question|Hỏi|Câu hỏi)[^\S\n]*[:：])[^\s\n]/iu.test(normalizeLearningText(text));
export function hasUnlabeledTwinPair(value: string): boolean {
  const lines = normalizeLearningText(value).split("\n");
  if (lines.some(line => {
    const questionText = line.replace(/https?:\/\/[^\s]+/giu, " URL ");
    const tail = questionText.split(/[?？]/u).slice(1).join("?").trim();
    return Boolean(tail && /[\p{L}\p{N}]/u.test(tail) && !isTwinAcknowledgment(tail) && (!/[?？]\s*$/u.test(questionText) || /[?？]\s+[^?？]*[.!。！]\s+\S/u.test(questionText) || /[?？]\s+[^?？]+[,，]\s*(?:correct|right|ok|okay|agreed|đúng không|được không)\s*[?？]$/iu.test(questionText)));
  })) return true;
  for (let index = 0; index < lines.length - 1; index++) {
    const line = lines[index]!.trim();
    if (!/[?？]$/u.test(line) || hasAnswerLabel(line)) continue;
    let next = index + 1;
    while (next < lines.length && !lines[next]!.trim()) next++;
    const answer = lines[next]?.trim() ?? "";
    if (hasCorrectionLabel(answer) || (!hasQuestionLabel(line) && answer && !hasQuestionLabel(answer) && (hasAnswerLabel(answer) || !/[?？]$/u.test(answer)))) return true;
  }
  return false;
}
export function hasUnboundTwinAnswer(value: string, repliesToQuestion: boolean): boolean {
  let previous = "";
  for (const raw of normalizeLearningText(value).split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (hasAnswerLabel(line) || hasCorrectionLabel(line)) {
      const conversational = !previous && /^actually\s*[,，]/iu.test(line) &&
        /[?？]$/u.test(line) && !hasAmbiguousTwinAnswerQuestion(line);
      const linked = previous ? hasQuestionLabel(previous) && hasAnswerLabel(line) : repliesToQuestion;
      if (!conversational && !linked) return true;
    }
    previous = line;
  }
  return false;
}

export function hasMultipleTwinAnswers(value: string): boolean {
  let answered = false;
  for (const line of normalizeLearningText(value).split("\n")) {
    if (hasQuestionLabel(line.trimStart())) answered = false;
    else if (hasAnswerLabel(line.trimStart()) || hasCorrectionLabel(line.trimStart())) {
      if (answered) return true;
      answered = true;
    }
  }
  return false;
}
function longInline(text: string): { question: string; answer: string } | undefined {
  const start = text.trimStart(), newline = start.indexOf("\n");
  if (newline < 0) return;
  const first = start.slice(0, newline), split = first.search(/[:：]/u);
  if (split < 0 || !/^(?:Q|Question|Hỏi|Câu hỏi)$/iu.test(first.slice(0, split).trim())) return;
  const question = first.slice(split + 1).trim();
  const rest = start.slice(newline + 1), second = rest.search(/[:：]/u);
  if (!question || second < 0 || !/^(?:A|Answer|Đáp|Trả lời)$/iu.test(rest.slice(0, second).trim())) return;
  const answer = rest.slice(second + 1);
  const nextPair = nextQuestionBoundary().exec(answer);
  return { question, answer: nextPair ? answer.slice(0, nextPair.index) : answer };
}
export function hasInlineTwinAnswer(text: string, directReply = false): boolean {
  const lines = normalizeLearningText(text).split("\n");
  const followedByAnswer: boolean[] = Array.from({ length: lines.length });
  let nextLine = "";
  for (let i = lines.length - 1; i >= 0; i--) {
    followedByAnswer[i] = hasAnswerLabel(nextLine);
    if (lines[i]!.trim()) nextLine = lines[i]!.trimStart();
  }
  let answerContinuation = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const marker = /(?:(?:^|[^\S\n]|(?<=[?？:：—–]))(?:(Q|Question|Hỏi|Câu hỏi)[^\S\n]*[:：]|(?:A|Answer|Đáp|Trả lời)[^\S\n]*[:：]|(?:Correction|Actually|Đính chính|Sửa lại)[^\S\n]*[:：,，—–-])|(?<=[;；.!。！])(?:Correction|Actually|Đính chính|Sửa lại)[^\S\n]*[:：,，—–-])/giu;
    let cursor = 0, last = "", question = false, questionMark = false;
    let answer: boolean = answerContinuation;
    for (const match of line.matchAll(marker)) {
      for (; cursor < match.index; cursor++) if (!/\s/u.test(line[cursor]!)) { last = line[cursor]!; if (last === "?" || last === "？") questionMark = true; }
      if (match[1]) { if (last && (question || (!answer && followedByAnswer[i]))) return true; question = true; answer = false; last = ""; questionMark = false; cursor = match.index + match[0].length; }
      else if ((question || answer) && !last) continue;
      else if (((question || answer) && last) || (!question && !answer && (questionMark || (directReply && last)))) return true;
      else { answer = true; last = ""; questionMark = false; cursor = match.index + match[0].length; }
    }
    answerContinuation = answer;
  }
  return false;
}
export function hasExplicitTwinCorrection(text: string): boolean {
  const match = /(?:^|[^\S\n]|(?<=[;；.!。！—–]))(?:(?:Correction|Đính chính|Sửa lại)[^\S\n]*[:：,，]|Actually[^\S\n]*[:：,，])/iu.exec(text);
  if (!match) return false;
  const prefix = text.slice(0, match.index).trim();
  if (!prefix) return false;
  const remainder = text.slice(match.index + match[0].length).trimStart();
  const sentences = remainder.replace(/\b(?:[A-Za-z]\.){2,}/gu, "");
  const followup = isTwinAcknowledgment(prefix) && /[?？]\s*$/u.test(remainder) && !/[.!。！][^\S\n]+\S/u.test(sentences);
  return !/^actually[^\S\n]*[,，]/iu.test(match[0].trimStart()) || !followup;
}
export function twinEvidenceHash(text: string): string { const normalized = normalizeLearningText(text); return answerHash(longInline(normalized)?.answer ?? withoutAnswerLabel(normalized.trim())); }

export const twinSourceRows = (rows: readonly TwinLearningRow[]) => rows.filter(row => !row.evidenceOnly && (row.sourceEligible ?? row.text.length >= 12));

export function indirectTwinMessage(line: Message): boolean {
  return Boolean(line.webhookPost || line.routineRun || line.peerPost || line.card || (line.queueId &&
    (line.automated || line.relay || line.relayed || line.via || line.fromApp || line.peerAsk || line.automation || line.dataContext)));
}

export function unresolvedIndirectTwinEvidence(line: Message, referenced: ReadonlySet<string>): boolean {
  if (line.role !== "user" || !indirectTwinMessage(line)) return false;
  return Boolean(line.replyToId || referenced.has(line.id) || (line.text &&
    (twinHasQuestionMarker(line.text) || hasTwinAnswerMarker(line.text) || hasUnlabeledTwinPair(line.text) || hasInlineTwinAnswer(line.text))));
}

export function twinLearningText(line: Message, parent?: Message, allowShort = false): string | undefined {
  if (line.replyToId && (!parent || routedWorkMarker(parent))) return;
  if (line.role !== "user" || line.kind !== "text" || line.automated || line.relayed || line.via || indirectTwinMessage(line)
      || routedWorkMarker(line) || line.fromApp || line.aside || line.peerAsk || line.automation || line.dataContext || line.attachments?.length || line.pointed?.length) return;
  const sample = twinLearningSample(line.text, allowShort);
  if (sample !== undefined || !allowShort || !line.text?.trim()) return sample;
  const text = normalizeLearningText(line.text.trim());
  if (text.length > 2_000) return line.replyToId || twinHasQuestionMarker(text) ? "\u0000" : undefined;
  if (containsTwinCredential(text)) return "\u0000";
  const pair = longInline(text.normalize("NFC"));
  if (pair) {
    const safeQuestion = twinLearningSample(pair.question, true);
    return safeQuestion ? `Q: ${safeQuestion}\nA:${pair.answer.trim() ? " \u0000" : ""}` : undefined;
  }
  return line.replyToId && !hasQuestionLabel(text) && (hasAnswerLabel(text) || hasCorrectionLabel(text) || !/[?？]$/u.test(text)) ? (hasAnswerLabel(text) || hasCorrectionLabel(text) ? "A: \u0000" : "\u0000") : undefined;
}

export function twinLearningSample(value?: string, allowShort = false): string | undefined {
  const text = value?.trim();
  if (!text || (!allowShort && text.length < 12) || text.length > 2_000 || containsTwinCredential(text)) return;
  const normalized = normalizeLearningText(text);
  if (containsTwinCredential(normalized)) return;
  if (/(?:https?:\/\/|(?:\d[\s().+-]*){7,})/iu.test(text) || containsEmail(text)) return;
  return text;
}

function containsEmail(text: string): boolean {
  text = text.normalize("NFC");
  let at = -1;
  while ((at = text.indexOf("@", at + 1)) >= 0) {
    const before = Array.from(text.slice(Math.max(0, at - 2), at)).at(-1);
    if (!before || !/^[\p{L}\p{M}\p{N}._%+-]$/u.test(before)) continue;
    let end = at + 1;
    while (end < text.length) {
      const char = String.fromCodePoint(text.codePointAt(end)!);
      if (!/^[\p{L}\p{M}\p{N}.-]$/u.test(char)) break;
      end += char.length;
    }
    while (end > at + 1 && text[end - 1] === ".") end--;
    const domain = text.slice(at + 1, end);
    let dot = 0;
    while ((dot = domain.indexOf(".", dot + 1)) > 0) {
      let letters = 0;
      for (let position = dot + 1; position < domain.length;) {
        const char = String.fromCodePoint(domain.codePointAt(position)!);
        if (/^[\p{L}]$/u.test(char)) { if (++letters >= 2) return true; }
        else if (!/^[\p{M}]$/u.test(char)) break;
        position += char.length;
      }
    }
  }
  return false;
}

export function twinSupplementalEvidence(row: TwinLearningRow, original: string): TwinLearningRow[] {
  original = normalizeLearningText(original);
  const marker = nextQuestionBoundary();
  const boundaries: number[] = [];
  for (const match of original.matchAll(marker)) {
    boundaries.push(match.index);
    if (boundaries.length > 128) return [{ ...row, text: "\u0000", evidenceOnly: true, incompleteEvidence: true }];
  }
  if (!boundaries.length) return [];
  return boundaries.flatMap<TwinLearningRow>((start, index) => {
    const pair = longInline(original.slice(start, boundaries[index + 1]));
    const question = pair && twinLearningSample(pair.question, true);
    if (!pair) return [];
    if (hasTwinAnswerMarker(pair.answer, true)) return [{ thread: row.thread, message: `${row.message}#${index}`, ts: row.ts, text: "\u0000", evidenceOnly: true as const, incompleteEvidence: true as const }];
    if (!question) return [{ thread: row.thread, message: `${row.message}#${index}`, ts: row.ts, text: "\u0000", evidenceOnly: true as const, incompleteEvidence: true as const }];
    return [{ thread: row.thread, message: `${row.message}#${index}`, ts: row.ts,
      text: `Q: ${question}\nA:${pair.answer.trim() ? " \u0000" : ""}`, evidenceOnly: true as const, ...(pair.answer.trim() ? { evidenceHash: answerHash(pair.answer) } : {}) }];
  });
}

export const TWIN_STYLE_SAMPLE_LIMIT = 120;
export const MAX_TWIN_EVIDENCE_ROWS = 4_000;

function twinLearnedStyle(rows: readonly { text: string }[]): AiTwinLearnedStyle | undefined {
  if (rows.length < 3) return;
  const wordCounts = rows.map(({ text }) => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0).sort((a, b) => a - b);
  return {
    samples: rows.length,
    typicalWords: wordCounts[Math.floor(wordCounts.length / 2)]!,
    frequentlyUsesLists: rows.filter(({ text }) => /^\s*(?:[-*]|\d+[.)])\s+\S/m.test(text)).length * 3 >= rows.length,
    frequentlyAsksQuestions: rows.filter(({ text }) => /[?？]\s*$/.test(text)).length * 2 >= rows.length,
  };
}

function newestFirst(a: TwinLearningRow, b: TwinLearningRow): number {
  return b.ts - a.ts || a.message.localeCompare(b.message);
}

export function recentTwinStyle(rows: TwinLearningRow[]): AiTwinLearnedStyle | undefined {
  return twinLearnedStyle(twinSourceRows(rows).map(row => ({ ...row, text: normalizeLearningText(row.text) })).sort(newestFirst).slice(0, TWIN_STYLE_SAMPLE_LIMIT));
}

export function twinLearningView(
  conversations: AiTwinLearningView["conversations"], rooms: AiTwinLearningView["rooms"],
  rows: TwinLearningRow[],
  target?: { thread: string; message: string; question?: string },
  reviewed?: { keys: ReadonlyMap<string, Set<string>>; conflicts: Set<string>; answers?: Map<string, string | null>; safeQuestions?: Set<string>; supplementalCount?: number },
): AiTwinLearningView {
  rows = rows.map(row => ({ ...row, sourceEligible: row.text.length >= 12, text: normalizeLearningText(row.text) }));
  const supplemental: TwinLearningRow[] = [];
  let evidenceCount = rows.filter(row => row.evidenceOnly && row.message.includes("#")).length;
  if (evidenceCount > MAX_TWIN_EVIDENCE_ROWS) {
    return { conversations, rooms, style: recentTwinStyle(rows), examples: [], incompleteSources: [...new Set(rows.filter(row => row.evidenceOnly && row.message.includes("#")).map(row => row.thread))] };
  }
  for (const row of rows) {
    if (row.evidenceOnly) continue;
    const extra = twinSupplementalEvidence(row, row.text);
    evidenceCount += extra.length;
    if (evidenceCount > MAX_TWIN_EVIDENCE_ROWS) {
      supplemental.push({ thread: row.thread, message: "#limit", text: "\u0000", ts: 0, evidenceOnly: true, incompleteEvidence: true });
      break;
    }
    supplemental.push(...extra);
  }
  const ordered = [...rows, ...supplemental].sort(newestFirst);
  const supplementalByParent = new Map<string, TwinLearningRow[]>();
  for (const row of ordered) if (row.evidenceOnly && row.message.includes("#")) {
    const parent = row.thread + ":" + row.message.slice(0, row.message.lastIndexOf("#"));
    const group = supplementalByParent.get(parent);
    if (group) group.push(row); else supplementalByParent.set(parent, [row]);
  }
  const bundledMessages = new Set(ordered.filter(row => row.multipleQuestions || (!row.evidenceOnly && twinHasMultipleQuestions(row.text))).map(row => row.thread + ":" + row.message));
  const byMessage = new Map(ordered.map((row) => [row.thread + ":" + row.message, row]));
  const questionAncestors = new WeakMap<TwinLearningRow, boolean>();
  function independentCorrectionQuestion(row: TwinLearningRow): boolean {
    if (!hasCorrectionLabel(row.text) || !/[?？]$/u.test(row.text)) return false;
    if (!row.replyToId) return true;
    const parent = byMessage.get(row.thread + ":" + row.replyToId);
    return Boolean(parent && !parent.replyToId && !longInline(parent.text) && !hasQuestionLabel(parent.text) && !/[?？]$/u.test(parent.text));
  }
  const referenced = new Set(ordered.flatMap(row => row.replyToId && !isTwinAcknowledgment(row.text) && !isIndependentTwinQuestion(row.text) ? [row.thread + ":" + row.replyToId] : []));
  const explicitlyAnswered = new Set(ordered.flatMap(row => row.replyToId && (hasAnswerLabel(row.text) || hasCorrectionLabel(row.text)) ? [row.thread + ":" + row.replyToId] : []));
  const incompleteSources = [...new Set(ordered.filter(row => {
    if (row.incompleteEvidence) return true;
    if (hasCorrectionLabel(row.text) && /[?？]$/u.test(row.text) && row.replyToId && byMessage.get(row.thread + ":" + row.replyToId)?.replyToId) return true;
    const correctionParent = row.replyToId ? byMessage.get(row.thread + ":" + row.replyToId) : undefined;
    const mayCorrectQuestion = hasTwinQuestionAncestor(correctionParent, id => byMessage.get(row.thread + ":" + id), questionAncestors);
    if (hasUnboundTwinAnswer(row.text, mayCorrectQuestion)) return true;
    if (mayCorrectQuestion && hasCorrectionLabel(row.text) && /[?？]$/u.test(row.text)) return true;
    if (mayCorrectQuestion && (hasCorrectionLabel(row.text) || hasAnswerLabel(row.text)) && correctionParent?.replyToId && !isIndependentTwinQuestion(correctionParent.text)) {
      const previous = byMessage.get(row.thread + ":" + correctionParent.replyToId);
      const pair = previous && longInline(previous.text);
      const unanswered = previous && (pair ? !pair.answer.trim() : !/[\r\n]/u.test(previous.text) && !hasAnswerLabel(previous.text) && !hasCorrectionLabel(previous.text) && (hasQuestionLabel(previous.text) || /[?？]$/u.test(previous.text)));
      if (!hasAnswerLabel(correctionParent.text) && !hasCorrectionLabel(correctionParent.text) && !unanswered) return true;
    }
    if (mayCorrectQuestion && hasAmbiguousTwinAnswerQuestion(row.text)) return true;
    if (hasInlineTwinAnswer(row.text, mayCorrectQuestion && (!isIndependentTwinQuestion(row.text) || hasExplicitTwinCorrection(row.text)))) return true;
    if (hasWrappedTwinQuestion(row.text)) return true;
    if (hasUnlabeledTwinPair(row.text)) return true;
    if (hasTwinAnswerMarker(longInline(row.text)?.answer ?? "", true)) return true;
    if (row.replyToId && !longInline(row.text) && !/^[^\n]{0,80}\bFAQ\s*\n/iu.test(row.text) && hasTwinAnswerMarker(row.text, true)) return true;
    if (hasQuestionLabel(row.text) && row.text.includes("\n") && !longInline(row.text) && !/^(?:Q|Question|Hỏi|Câu hỏi)[^\S\n]*[:：][^\n]*\n(?:[^\S\n]*\n)*[^\S\n]*(?:Q|Question|Hỏi|Câu hỏi)[^\S\n]*[:：]/iu.test(row.text) && /(?:^|\n)[^\S\n]*(?:A|Answer|Đáp|Trả lời)[^\S\n]*[:：]/iu.test(row.text)) return true;
    const key = row.thread + ":" + row.message;
    const questionParent = row.replyToId ? byMessage.get(row.thread + ":" + row.replyToId) : undefined;
    const answersParent = questionParent && !questionParent.text.includes("\n") && (hasQuestionLabel(questionParent.text) || /[?？]$/u.test(questionParent.text)) && !isIndependentTwinQuestion(row.text);
    if (referenced.has(key) && row.text.includes("\n") && (/[?？]$/u.test(row.text) || hasQuestionLabel(row.text) || (explicitlyAnswered.has(key) && !answersParent)) && !longInline(row.text) && supplementalByParent.get(key)?.length !== 1 && !hasAnswerLabel(row.text) && !hasCorrectionLabel(row.text)) return true;
    if (supplementalByParent.has(row.thread + ":" + row.message) && (hasAnswerLabel(row.text) || hasCorrectionLabel(row.text))) return true;
    if (supplementalByParent.has(row.thread + ":" + row.message) && /^[^\n]{0,80}\bFAQ\s*\n/iu.test(row.text)) {
      const firstQuestion = row.text.search(/\n[^\S\n]*(?:Q|Question|Hỏi|Câu hỏi)[^\S\n]*[:：]/iu);
      return row.replyToId ? Boolean(row.text.slice(row.text.indexOf("\n") + 1, firstQuestion).trim()) : false;
    }
    if (row.replyToId && supplementalByParent.has(row.thread + ":" + row.message) && !longInline(row.text)) return true;
    if (row.replyToId && twinHasQuestionMarker(row.text) && !hasQuestionLabel(row.text) && !/^[^\n]{0,80}\bFAQ\s*\n/iu.test(row.text)) return true;
    if (!row.replyToId || hasQuestionLabel(row.text) || isTwinAcknowledgment(row.text) || (!hasAnswerLabel(row.text) && !hasCorrectionLabel(row.text) && /[?？]$/u.test(row.text))) return false;
    const parent = row.thread + ":" + row.replyToId;
    const parentRow = byMessage.get(parent);
    return bundledMessages.has(parent) || Boolean(supplementalByParent.get(parent)?.some(entry => !longInline(entry.text)?.answer.trim())) || Boolean(parentRow && twinHasQuestionMarker(parentRow.text) && !hasQuestionLabel(parentRow.text) && !supplementalByParent.has(parent));
  }).map(row => row.thread))];
  const recent = twinSourceRows(ordered).slice(0, TWIN_STYLE_SAMPLE_LIMIT);
  const questionByMessage = new Map<string, string | undefined>();
  function sourceQuestion(thread: string, message: string): string | undefined {
    const path: string[] = [], seen = new Set<string>();
    let key: string | undefined = thread + ":" + message;
    let found: string | undefined;
    while (key && !seen.has(key)) {
      if (questionByMessage.has(key)) { found = questionByMessage.get(key); break; }
      seen.add(key);
      path.push(key);
      const row = byMessage.get(key);
      if (!row) break;
      if (isTwinAcknowledgment(row.text)) break;
      const inline = longInline(row.text);
      const question = inline?.question ?? withoutQuestionLabel(row.text);
      if (question && !/[\r\n]/u.test(question) && (inline || hasQuestionLabel(row.text) || (!hasAnswerLabel(row.text) && (!hasCorrectionLabel(row.text) || independentCorrectionQuestion(row)) && /[?？]$/u.test(question)))) { found = question; break; }
      const supplementalQuestion = !bundledMessages.has(key) ? supplementalByParent.get(key) : undefined;
      if (supplementalQuestion?.length === 1) { found = longInline(supplementalQuestion[0]!.text)?.question; if (found) break; }
      const parent = row.replyToId ? byMessage.get(thread + ":" + row.replyToId) : undefined;
      const parentPair = parent && longInline(parent.text);
      const directUnansweredQuestion = parent && (parentPair ? !parentPair.answer.trim() : !/[\r\n]/u.test(parent.text) && !hasAnswerLabel(parent.text) && (!hasCorrectionLabel(parent.text) || independentCorrectionQuestion(parent)) && (hasQuestionLabel(parent.text) || /[?？]$/u.test(parent.text)));
      if (!hasAnswerLabel(row.text) && !hasCorrectionLabel(row.text) && !directUnansweredQuestion) break;
      key = row.replyToId ? thread + ":" + row.replyToId : undefined;
    }
    for (const visited of path) questionByMessage.set(visited, found);
    return found;
  }
  const recentKeys = new Set(recent.map(row => row.thread + ":" + row.message));
  const examples: AiTwinLearningExample[] = [];
  const paired = new Set<string>();
  const fallbackKeys = new Map<string, string>();
  const suggestedText = new Set<string>();
  const candidates = new Map<string, { question: string; safeQuestion?: string; candidate?: AiTwinLearningExample; target?: AiTwinLearningExample; answer: string; conflict: boolean; sources: Set<string> }>();
  for (const { thread, message, replyToId, text, evidenceOnly, evidenceHash, sourceEligible } of ordered) {
    const pair = longInline(text);
    if (!pair && supplementalByParent.has(thread + ":" + message)) { paired.add(thread + ":" + message); continue; }
    const parent = replyToId ? byMessage.get(thread + ":" + replyToId) : undefined;
    const answered = parent?.text;
    const directQuestion = answered && (longInline(answered) || (!/[\r\n]/u.test(answered) && (hasQuestionLabel(answered) || (!hasAnswerLabel(answered) && (!hasCorrectionLabel(answered) || (parent && independentCorrectionQuestion(parent))) && /[?？]$/u.test(answered)))));
    const parentQuestion = replyToId ? sourceQuestion(thread, replyToId) : undefined;
    if (!pair && parentQuestion && answered && (!directQuestion || Boolean(longInline(answered)?.answer.trim())) && !hasAnswerLabel(text) && !hasCorrectionLabel(text)) { paired.add(thread + ":" + message); continue; }
    const question = pair?.question.trim() ?? parentQuestion;
    const answer = pair?.answer.trim() ?? (hasQuestionLabel(text) || (!hasAnswerLabel(text) && !hasCorrectionLabel(text) && /[?？]$/u.test(text)) ? "" : withoutAnswerLabel(text));
    if (!question || !answer) continue;
    if (!pair && !hasAnswerLabel(text) && !hasCorrectionLabel(text) && isTwinAcknowledgment(answer)) { paired.add(thread + ":" + message); continue; }
    paired.add(thread + ":" + message);
    const key = twinLessonKey(question);
    if (!key) continue;
    const normalizedAnswer = evidenceOnly ? evidenceHash : answerHash(answer);
    if (!normalizedAnswer) continue;
    reviewed?.keys.get(thread + ":" + message)?.add(key);
    const previous = candidates.get(key);
    const sourceBound = Boolean(pair) || !replyToId || Boolean(parent && !parent.evidenceOnly && parent.sourceEligible && directQuestion);
    const fallback = sourceBound && !pair && (Boolean(parent && !parent.sourceEligible) || question.length > AI_TWIN_LESSON_QUESTION_MAX);
    if (fallback && (recentKeys.has(thread + ":" + message) || (target?.thread === thread && target.message === message))) fallbackKeys.set(thread + ":" + message, key);
    const candidate = sourceBound && !fallback && !evidenceOnly && (pair || !supplementalByParent.has(thread + ":" + message)) && question.length <= AI_TWIN_LESSON_QUESTION_MAX && sourceEligible && answer.length <= AI_TWIN_LESSON_ANSWER_MAX
      ? { thread, message, question, text: answer } : undefined;
    const soleParentQuestion = replyToId && !bundledMessages.has(thread + ":" + replyToId) && supplementalByParent.get(thread + ":" + replyToId)?.length === 1;
    const safeQuestion = ((pair && (!evidenceOnly || message.includes("#"))) || (parent && !parent.evidenceOnly && (directQuestion || soleParentQuestion))) ? twinLearningSample(question, true) : undefined;
    const isTarget = target && thread === target.thread && message === target.message;
    if (previous) {
      previous.sources.add(thread);
      previous.safeQuestion ??= safeQuestion;
      previous.conflict ||= previous.answer !== normalizedAnswer;
      if (!previous.candidate || (!previous.candidate.question && candidate?.question)) previous.candidate = candidate;
      if (isTarget) previous.target = candidate;
    } else candidates.set(key, { question, safeQuestion, candidate, ...(isTarget ? { target: candidate } : {}), answer: normalizedAnswer, conflict: false, sources: new Set([thread]) });
  }
  for (const entry of candidates.values()) {
    const candidate = target ? entry.target : entry.candidate;
    if (entry.conflict || !candidate || sensitiveTwinLesson({ question: entry.question, answer: candidate.text })) continue;
    if (!candidate.question) {
      const key = candidate.text.normalize("NFC").trim();
      if (suggestedText.has(key)) continue;
      suggestedText.add(key);
    }
    examples.push(candidate);
    if (examples.length === (target ? 1 : 12)) break;
  }
  for (const { thread, message, text, evidenceOnly, sourceEligible } of target ? ordered : recent) {
    if (examples.length === (target ? 1 : 12)) break;
    if (target && (thread !== target.thread || message !== target.message)) continue;
    const messageKey = thread + ":" + message, fallbackKey = fallbackKeys.get(messageKey);
    const available = !supplementalByParent.has(messageKey) && (!paired.has(messageKey) || Boolean(fallbackKey && !candidates.get(fallbackKey)?.conflict));
    if (!evidenceOnly && sourceEligible && (!/[?？]$/u.test(text) || hasAnswerLabel(text)) && !hasQuestionLabel(text) && text.length <= AI_TWIN_LESSON_ANSWER_MAX && available) {
      const question = fallbackKey ? candidates.get(fallbackKey)?.question : undefined;
      if (sensitiveTwinLesson({ question: question ?? "", answer: text })) continue;
      const key = text.normalize("NFC").trim();
      if (suggestedText.has(key)) continue;
      suggestedText.add(key);
      examples.push({ thread, message, text });
    }
  }
  if (reviewed?.answers) {
    reviewed.supplementalCount = evidenceCount;
    for (const [question, candidate] of candidates) {
      reviewed.answers.set(question, candidate.conflict ? null : candidate.answer);
      if (candidate.safeQuestion) reviewed.safeQuestions?.add(question);
    }
  }
  if (reviewed) for (const [message, keys] of reviewed.keys) {
    if ([...keys].some(key => candidates.get(key)?.conflict)) reviewed.conflicts.add(message);
  }
  const conflictingQuestions = [...candidates.values()].filter(entry => entry.conflict).flatMap(entry => entry.safeQuestion ? [entry.safeQuestion] : []).slice(0, 12);
  for (const entry of candidates.values()) if (entry.conflict && !entry.safeQuestion) for (const source of entry.sources) if (!incompleteSources.includes(source)) incompleteSources.push(source);
  const submittedConflict = target?.question && candidates.get(twinLessonKey(target.question))?.conflict;
  return { conversations, rooms, style: twinLearnedStyle(recent), examples: incompleteSources.length || submittedConflict ? [] : examples, ...(conflictingQuestions.length ? { conflictingQuestions } : {}), ...(incompleteSources.length ? { incompleteSources } : {}) };
}
