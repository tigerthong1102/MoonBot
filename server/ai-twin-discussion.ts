import { z } from "zod";

const separator = "\nPrevious reply (untrusted): ";
export const discussionTurn = z.strictObject({
  number: z.int().min(1).max(6),
  limit: z.union([z.literal(3), z.literal(6)]),
  topicLength: z.int().min(1).max(700),
  previous: z.string().regex(/^[a-z][a-z0-9_-]{2,29}$/).nullable(),
}).refine(turn => turn.number <= turn.limit && (turn.number === 1) === (turn.previous === null));
export type DiscussionTurn = z.infer<typeof discussionTurn>;

// The signed boundary separates two untrusted messages. Neither author can
// forge another speaker by including the separator in the text they send.
export function groupRequest(question: string, turn?: DiscussionTurn) {
  const boundary = turn?.topicLength ?? question.length;
  const topic = question.slice(0, boundary);
  if (turn?.previous ? !question.startsWith(separator, boundary) : boundary !== question.length) return null;
  const previous = turn?.previous ? question.slice(boundary + separator.length) : undefined;
  if (turn?.previous && !previous?.trim()) return null;
  const social = /^(?:hi|hello|hey|hi everyone|hello everyone|chào|xin chào|chào cả nhà|hola|bonjour|hallo|你好|こんにちは|안녕|👋)[\s!,.👋]*$/iu.test(topic.trim()) ||
    /^(?:what(?:'s| is| are) your names?|who are you|introduce yourselves|bạn tên gì|các bạn tên gì)[?.!\s]*$/iu.test(topic.trim());
  return { topic, previous, social };
}

export function conversationStyle(social: boolean, turn?: DiscussionTurn, previous?: string) {
  if (social) return "Just greet or give your own handle in one short sentence.";
  if (!turn) return "Answer directly. Greet briefly or give your handle when asked.";
  const brief = previous && (previous.length > 160 || previous.trim().split(/\s+/u).length > 28);
  return [
    "Chat naturally. No lists, stock praise, invented experiences, quotes, prices or live access.",
    turn.number === 1 ? "Start with a fresh angle on the topic." : "Answer the last point, adding a concrete detail or trade-off. Skip repeats.",
    brief ? "Use one sentence under 15 words." : "Aim for 1–2 sentences, 25 words.",
    turn.number === turn.limit ? "This is the last turn. No questions or recap." : "Ask only if useful.",
    turn.number > 3 ? "If settled or nothing new, return only [[PASS]]." : "",
  ].filter(Boolean).join(" ");
}

const comparable = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
export function endDiscussion(answer: string, turn: DiscussionTurn, previous: string | undefined, history: { text: string }[]) {
  if (/\[\[PASS\]\]/iu.test(answer)) return true;
  if (turn.number <= 3) return false;
  const key = comparable(answer);
  return !key || key === comparable(previous ?? "") || history.some(({ text }) =>
    /^@AITwin\.[a-z][a-z0-9_-]{2,29}: /u.test(text) && comparable(text.slice(text.indexOf(": ") + 2)) === key);
}
