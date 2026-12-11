import { createHash } from "node:crypto";
import { z } from "zod";
import type { OptionCardData } from "../../shared/wire.ts";
import { questionChoices } from "../../shared/ask-question.ts";
import { holdsCredential, redactSecretsInText } from "../../shared/redact.ts";
import { TwinConflict } from "../ai-twin.ts";
import type { RoutineRun } from "../routines.ts";

const request = z.strictObject({
  routine: z.uuid(),
  id: z.uuid().optional(),
  picked: z.int().min(0).max(3).optional(),
});
export interface TwinRoutineAnswers {
  card(thread: string, request: string): OptionCardData | undefined;
  answer(thread: string, request: string, choice: string): Promise<boolean>;
}
const bounded = (s: string, max: number) =>
  s.length > 0 &&
  s.length <= max &&
  !/\p{C}/u.test(s) &&
  !holdsCredential(s) &&
  redactSecretsInText(s) === s;

// Only live provider questions can resume their original turn. Never deliver a late answer as a new turn.
export async function routineQuestion(
  input: unknown,
  runs: RoutineRun[],
  refused: (r: RoutineRun) => string | undefined,
  tools?: TwinRoutineAnswers,
) {
  const p = request.safeParse(input);
  if (!p.success || !tools) throw new TwinConflict();
  const candidates = runs.filter(
    (r) =>
      r.routineId === p.data.routine &&
      r.status === "waiting" &&
      r.asked?.approval === false,
  );
  const run = candidates.length === 1 ? candidates[0] : undefined;
  if (
    !run?.threadId ||
    run.twinAssignment?.mode !== "each-step" ||
    !run.asked?.requestId ||
    refused(run)
  )
    throw new TwinConflict();
  const card = tools.card(run.threadId, run.asked.requestId);
  if (
    card?.requestType !== "question" ||
    card.answered ||
    card.dismissed ||
    card.questionRequest?.origin === "output"
  )
    throw new TwinConflict();
  const questions = card.questionRequest?.questions ?? [],
    choices = questionChoices(questions),
    question = questions[0]?.question;
  if (
    !question ||
    !choices ||
    choices.length > 4 ||
    new Set(choices).size !== choices.length ||
    !bounded(question, 500) ||
    choices.some((c) => !bounded(c, 120))
  )
    throw new TwinConflict();
  // This opaque, deterministic receipt survives retries, without sharing local run or request IDs.
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        run.twinAssignment.proof,
        run.id,
        run.threadId,
        run.asked.requestId,
        question,
        choices,
      ]),
    )
    .digest("hex");
  const id = [
    digest.slice(0, 8),
    digest.slice(8, 12),
    "4" + digest.slice(13, 16),
    "a" + digest.slice(17, 20),
    digest.slice(20, 32),
  ].join("-");
  if (p.data.id !== undefined && p.data.id !== id) throw new TwinConflict();
  if (p.data.picked !== undefined) {
    const choice = choices[p.data.picked];
    if (
      p.data.id !== id ||
      !choice ||
      !(await tools.answer(run.threadId, run.asked.requestId, choice))
    )
      throw new TwinConflict();
  }
  return { id, question, choices };
}
