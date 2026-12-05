import { twinLessonKeys } from "./ai-twin-lessons.ts";
import { createHash } from "node:crypto";
import { holdsCredential, redactSecretsInText } from "../shared/redact.ts";
import type { AiTwinLearnedStyle, AiTwinLesson, AiTwinView } from "../shared/ai-twin.ts";
import { generatedOwnerReview } from "./ai-twin-generated-review.ts";

// The host returns a fresh digest only after checking both the original evidence and its current grant.
type ConversationReleaseWitness = (lesson: AiTwinLesson) => string | undefined;

export function inboxLessonChoices(view: AiTwinView, style?: AiTwinLearnedStyle, witness?: ConversationReleaseWitness) {
  const twin = view.twin;
  if (!twin || twin.paused) return [];
  const format = style?.frequentlyUsesLists ? "list" : style && style.typicalWords <= 20 ? "short" : "plain";
  return (view.lessons ?? []).flatMap(lesson => {
    const { id, updatedAt, question, aliases, answer } = lesson;
    if (!lesson.allowProvider || answer.length > 650 ||
      [question, answer].some(text => generatedOwnerReview(text) || holdsCredential(text) || redactSecretsInText(text) !== text)) return [];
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
