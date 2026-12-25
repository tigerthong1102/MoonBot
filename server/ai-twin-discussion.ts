import { z } from "zod";

const separator = "\nPrevious reply (untrusted): ";
export const discussionTurn = z.strictObject({
  number: z.int().min(1).max(6),
  limit: z.union([z.literal(3), z.literal(6)]),
  host: z.literal(true).optional(),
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
  if (turn.host) {
    const move = turn.number === 1
      ? "Open with one concrete angle and a focused invitation."
      : turn.number === turn.limit
        ? "Close with common ground and one unresolved point if needed. No new question."
        : "If stalled, invite a missing perspective with one answerable question. If flowing, keep it brief.";
    return [
      "Host within the owner's assignment. Facilitate only. Speak casually, under 40 words.",
      "Connect the points you can see to the original question. Gently redirect tangents. Clarify disagreements or mixed time frames. Name missing evidence instead of guessing.",
      move,
      turn.number > 3 ? "If settled or nothing useful to add, return only [[PASS]]." : "",
    ].filter(Boolean).join(" ");
  }
  const brief = previous && (previous.length > 160 || previous.trim().split(/\s+/u).length > 28);
  const move = turn.number === 1
    ? "Lead with one surprising take and why it matters. For markets, start with a specific market dynamic. For stories, show a dilemma."
    : turn.number === turn.limit
      ? "This is the last turn. Resolve the loose end with a concrete consequence or callback. No recap or question."
      : [
          "Pick up a detail and add a motive or complication the speaker missed.",
          "Test that explanation with a plausible exception and what it changes.",
          "Revisit the original point in light of the last reply. Change your mind if warranted.",
          "Separate competing explanations with an observable clue, or tie up a loose end.",
        ][turn.number - 2];
  const asked = previous && /[?？؟]/u.test(previous);
  const response = asked ? "Answer directly. No question back."
    : turn.number === 2 ? "If genuinely torn, ask the others one pointed question."
    : "State the point directly.";
  return [
    "Keep the user's angle. Speak casually without addressing others by name. No stock praise, invented experience, quotes, prices or live claims.",
    move,
    response,
    previous ? "Change the previous sentence pattern. Skip ‘I’d check’ and other plans to investigate." : "",
    brief ? "Use one sentence." : "Usually under 30 words.",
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
