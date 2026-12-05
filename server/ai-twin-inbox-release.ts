import { twinLessonKeys } from "./ai-twin-lessons.ts";
import { createHash } from "node:crypto";
import { sensitiveTwinLesson } from "../shared/ai-twin-sensitive.ts";
import type { AiTwinLearnedStyle, AiTwinView } from "../shared/ai-twin.ts";
import { generatedOwnerReview } from "./ai-twin-generated-review.ts";

// A short number without context can be a sign-in code in any language.
// Keep numeric facts available privately and allow contextual answers such as prices.
export function bareInboxCode(answer: string) {
  const compact = answer.normalize("NFKC").replace(/[\s\p{P}\p{Default_Ignorable_Code_Point}]/gu, "");
  return /^\p{Nd}{4,8}$/u.test(compact);
}

export function inboxLessonChoices(view: AiTwinView, style?: AiTwinLearnedStyle) {
  if (!view.twin || view.twin.paused) return [];
  const format = style?.frequentlyUsesLists ? "list" : style && style.typicalWords <= 20 ? "short" : "plain";
  return (view.lessons ?? []).filter(lesson => lesson.origin === "manual" && lesson.allowProvider && lesson.answer.length <= 650 && !bareInboxCode(lesson.answer) &&
    !sensitiveTwinLesson(lesson) && [lesson.question, lesson.answer, ...(lesson.aliases ?? [])].every(text => !generatedOwnerReview(text)))
    .map(({ id, updatedAt, question, aliases, answer }) => ({
      digest: createHash("sha256").update(JSON.stringify([view.twin!.id, view.twin!.revision, id, updatedAt, question, aliases, answer, format])).digest("hex"),
      question, answer, format, keys: twinLessonKeys({ question, aliases }),
    }));
}
