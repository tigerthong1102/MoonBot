import { questionCode } from "./question-hints";
let questionListener: ((key: string) => void) | undefined;
export function onQuestionHint(next?: typeof questionListener) {
  questionListener = next;
}
// Bind consent to the sending account before the asynchronous send. A late
// response must never classify a turn for a different account or new consent.
export function whenQuestionAccepted(message: string, accepted: () => void) {
  const observer = questionListener;
  if (!observer || !message || /^\s*[/@]/.test(message)) return accepted;
  let used = false;
  return () => {
    accepted();
    if (used || observer !== questionListener) return;
    used = true;
    const key = questionCode(message);
    if (key) observer("q." + key);
  };
}
export type UsageKey =
  | "switch"
  | "api"
  | "bot"
  | "image"
  | "video"
  | "routine"
  | "local"
  | "active"
  | `skill.${"coding" | "marketing" | "creative" | "skills" | "automation"}`
  | `start.${"creative" | "agents" | "automation" | "models" | "skills" | "cost"}`
  | `model.${string}`;
let listener: ((key: UsageKey) => void) | undefined;
export function onUpdateActivity(next?: typeof listener) {
  listener = next;
}
export function used(key: UsageKey) {
  listener?.(key);
}
export function usedSkill(names: readonly string[]) {
  if (!listener || !names.length) return;
  const group = names.some((s) => /code|git|test|debug/i.test(s))
    ? "coding"
    : names.some((s) => /email|market|seo/i.test(s))
      ? "marketing"
      : names.some((s) => /video|image|design|hyperframes/i.test(s))
        ? "creative"
        : names.some((s) => /automat|routine|workflow/i.test(s))
          ? "automation"
          : "skills";
  used(`skill.${group}`);
}
export function acceptedModel(model: string | undefined, access?: string) {
  if (!listener || !model) return;
  const family =
    model.toLowerCase().match(/(?:^|[/_.:-])(gpt|claude|gemini|deepseek|grok|qwen|llama|mistral)/)?.[1] ?? "other";
  used(`model.${family}`);
  if (access === "api") used("api");
}
