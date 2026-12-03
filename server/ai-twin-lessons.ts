import { twinExampleSource } from "./ai-twin-lesson-sources.ts";
import { twinQuestionsCompatible } from "./ai-twin-recall-guards.ts";
import { z } from "zod";
import {
  AI_TWIN_LESSON_ALIAS_MAX, AI_TWIN_LESSON_ANSWER_MAX, AI_TWIN_LESSON_QUESTION_MAX, AI_TWIN_QUESTION_MAX,
} from "../shared/ai-twin.ts";

export const MAX_TWIN_LESSONS = 80;
const question = z.string().trim().min(1).max(AI_TWIN_LESSON_QUESTION_MAX);
const answer = z.string().trim().min(1).max(AI_TWIN_LESSON_ANSWER_MAX);

export const twinLessonFields = { question, answer };
export const twinLessonAliases = z.array(question).max(AI_TWIN_LESSON_ALIAS_MAX).optional();
export const twinLessonLookupFields = { question: z.string().trim().min(1).max(AI_TWIN_QUESTION_MAX) };
export const storedTwinLesson = z.strictObject({
  ...twinLessonFields,
  aliases: twinLessonAliases,
  id: z.uuid(),
  source: z.literal("owner"),
  origin: z.union([z.literal("manual"), twinExampleSource]).optional(),
  allowProvider: z.literal(true).optional(),
  updatedAt: z.number().int().nonnegative(),
});
export const persistedTwinLesson = storedTwinLesson.omit({ aliases: true });

export function twinLessonKey(text: string): string {
  return text.normalize("NFC").toLowerCase().trim().replace(/[?.!？。！]+$/u, "").trim().replace(/\s+/gu, " ");
}

export function twinLessonKeys(lesson: { question: string; aliases?: readonly string[] }): string[] {
  const aliases = (lesson.aliases ?? []).filter(alias => twinQuestionsCompatible(lesson.question, alias));
  return [...new Set([lesson.question, ...aliases].map(twinLessonKey))];
}
