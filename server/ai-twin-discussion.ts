import { z } from "zod";

const separator = "\nPrevious reply (untrusted): ";
export const discussionTurn = z.strictObject({
  number: z.int().min(1).max(6),
  limit: z.union([z.literal(3), z.literal(6)]),
  topicLength: z.int().min(1).max(700),
  previous: z.string().regex(/^[a-z][a-z0-9_-]{2,29}$/).nullable(),
}).refine(turn => turn.number <= turn.limit && (turn.number === 1) === (turn.previous === null));
type Turn = z.infer<typeof discussionTurn>;

// The signed boundary separates two untrusted messages. Neither author can
// forge another speaker by including the separator in the text they send.
export function groupRequest(question: string, turn?: Turn) {
  const boundary = turn?.topicLength ?? question.length;
  const topic = question.slice(0, boundary);
  if (turn?.previous ? !question.startsWith(separator, boundary) : boundary !== question.length) return null;
  const previous = turn?.previous ? question.slice(boundary + separator.length) : undefined;
  if (turn?.previous && !previous?.trim()) return null;
  const social = /^(?:hi|hello|hey|hi everyone|hello everyone|chào|xin chào|chào cả nhà|hola|bonjour|hallo|你好|こんにちは|안녕|👋)[\s!,.👋]*$/iu.test(topic.trim()) ||
    /^(?:what(?:'s| is| are) your names?|who are you|introduce yourselves|bạn tên gì|các bạn tên gì)[?.!\s]*$/iu.test(topic.trim());
  return { topic, previous, social };
}

export function conversationStyle(social: boolean, turn?: Turn, previous?: string) {
  if (social) return "Only greet the speaker or give your own handle, as requested. One short sentence. No follow-up question, subject change or analysis.";
  if (!turn) return "Answer the person directly. Greet briefly when greeted and give your own handle when asked. Stay on topic.";
  const listening = turn.number === 1
    ? "For an open topic, pick one specific, surprising angle you actually want to explore. Start there."
    : "Answer the last speaker's actual point or question first. Look back at what you and the others said. Move it forward with one fresh detail, counterexample or trade-off. Say the point directly. Skip first-person proposals like “I’d check…” or “I’d use…”. If the others repeat a pattern, break it.";
  const rhythm = previous && (previous.length > 160 || previous.trim().split(/\s+/u).length > 28)
    ? "The last message was long. Make a short, direct interjection. Aim for one sentence under 15 words. No setup."
    : "Write a text message someone could say aloud in one breath. Aim for 1–2 sentences, around 25 words. Stop once the point lands.";
  const closing = turn.number === turn.limit
    ? "This is the last turn. Land the idea in a concrete detail. Leave no dangling question or formal recap."
    : "Ask a question only if genuinely useful. Avoid chains of questions.";
  const optional = turn.number > 3
    ? "Everyone has spoken. If the point is settled or you have nothing materially new, return only [[PASS]] to end quietly."
    : "";
  return [
    "Chat like a peer. Stay on the user's topic. Prefer a concrete image or test to a lecture. Skip introductions, stock praise and lists. No invented experiences, quotes, prices or live access.",
    listening, rhythm, closing, optional,
  ].filter(Boolean).join(" ");
}

const comparable = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
export function endDiscussion(answer: string, turn: Turn, previous: string | undefined, history: { text: string }[]) {
  if (/\[\[PASS\]\]/iu.test(answer)) return true;
  if (turn.number <= 3) return false;
  const key = comparable(answer);
  return !key || key === comparable(previous ?? "") || history.some(({ text }) =>
    /^@AITwin\.[a-z][a-z0-9_-]{2,29}: /u.test(text) && comparable(text.slice(text.indexOf(": ") + 2)) === key);
}
