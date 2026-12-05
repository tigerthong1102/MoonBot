import { twinLessonKeys } from "./ai-twin-lessons.ts";
import { createHash } from "node:crypto";
import { holdsCredential, redactSecretsInText } from "../shared/redact.ts";
import type { AiTwinLearnedStyle, AiTwinView } from "../shared/ai-twin.ts";
import { generatedOwnerReview } from "./ai-twin-generated-review.ts";

export function inboxLessonChoices(view: AiTwinView, style?: AiTwinLearnedStyle) {
  if (!view.twin || view.twin.paused) return [];
  const format = style?.frequentlyUsesLists ? "list" : style && style.typicalWords <= 20 ? "short" : "plain";
  return (view.lessons ?? []).filter(lesson => lesson.origin === "manual" && lesson.allowProvider && lesson.answer.length <= 650 &&
    [lesson.question, lesson.answer].every(text => !generatedOwnerReview(text) && !holdsCredential(text) && redactSecretsInText(text) === text))
    .map(({ id, updatedAt, question, aliases, answer }) => ({
      digest: createHash("sha256").update(JSON.stringify([view.twin!.id, view.twin!.revision, id, updatedAt, question, aliases, answer, format])).digest("hex"),
      question, answer, format, keys: twinLessonKeys({ question, aliases }),
    }));
}
