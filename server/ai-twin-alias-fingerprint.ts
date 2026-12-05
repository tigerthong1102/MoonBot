import { createHash } from "node:crypto";
import type { z } from "zod";
import type { persistedTwinLesson } from "./ai-twin-lessons.ts";

export function aliasFingerprint(lesson: z.infer<typeof persistedTwinLesson>): string {
  return createHash("sha256").update(JSON.stringify([lesson.id, lesson.question, lesson.answer, lesson.origin ?? null, lesson.allowProvider ?? false, lesson.updatedAt])).digest("hex");
}
