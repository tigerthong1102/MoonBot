import { twinLessonKeys } from "./ai-twin-lessons.ts";
import { createHash } from "node:crypto";
import { sensitiveTwinLesson } from "../shared/ai-twin-sensitive.ts";
import type { AiTwinLearnedStyle, AiTwinLesson, AiTwinView } from "../shared/ai-twin.ts";
import { generatedOwnerReview } from "./ai-twin-generated-review.ts";

// A short number without context can be a sign-in code in any language.
// Keep numeric facts available privately and allow contextual answers such as prices.
export function bareInboxCode(answer: string) {
  const compact = answer.normalize("NFKC").replace(/[\s\p{P}\p{Default_Ignorable_Code_Point}]/gu, "");
  return /^\p{Nd}{4,8}$/u.test(compact);
}

// The host returns a fresh digest only after checking both the original evidence and its current grant.
type ConversationReleaseWitness = (lesson: AiTwinLesson) => string | undefined;

export function inboxLessonChoices(view: AiTwinView, style?: AiTwinLearnedStyle, witness?: ConversationReleaseWitness) {
  const twin = view.twin;
  if (!twin || twin.paused) return [];
  const format = style?.frequentlyUsesLists ? "list" : style && style.typicalWords <= 20 ? "short" : "plain";
  return (view.lessons ?? []).flatMap(lesson => {
    const { id, updatedAt, question, aliases, answer } = lesson;
    if (!lesson.allowProvider || answer.length > 650 || bareInboxCode(answer) || sensitiveTwinLesson(lesson) ||
      [question, answer, ...(aliases ?? [])].some(text => generatedOwnerReview(text))) return [];
    const receipt = [twin.id, twin.revision, id, updatedAt, question, aliases, answer, format];
    if (lesson.origin === "conversation") {
      const proof = witness?.(lesson);
      if (!proof || !/^[a-f0-9]{64}$/u.test(proof)) return [];
      receipt.push("conversation-v1", proof);
    } else if (lesson.origin !== "manual") return [];
    return [{ lessonId: id, origin: lesson.origin, digest: createHash("sha256").update(JSON.stringify(receipt)).digest("hex"),
      question, answer, format, keys: twinLessonKeys({ question, aliases: lesson.origin === "manual" ? aliases : [] }) }];
  });
}
