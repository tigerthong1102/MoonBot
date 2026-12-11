import { routineQuestion, type TwinRoutineAnswers } from "./twin-routine-questions.ts";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { writeFileAtomic } from "../atomic.ts";
import { join } from "node:path";
import { z } from "zod";
import type {
  TwinRoutineAssignment,
  TwinRoutineChoices,
} from "../../shared/twin-routine.ts";
import { holdsCredential, redactSecretsInText } from "../../shared/redact.ts";
import {
  AI_TWIN_PRIVATE_DIR,
  readOwnedTwinFile,
  TwinConflict,
} from "../ai-twin.ts";
import type { Store } from "../store.ts";
import type { Routine, RoutineManager, RoutineRun } from "../routines.ts";

type Identity = { id: string; revision: number; paused: boolean } | null;
export const twinRoutineInput = z.strictObject({
  id: z.uuid(),
  revision: z.int().positive(),
  routine: z.string().min(1).max(128),
  updatedAt: z.int().nonnegative(),
  assignment: z
    .strictObject({
      job: z
        .string()
        .trim()
        .min(1)
        .max(3000)
        .refine(
          (value) =>
            !holdsCredential(value) && redactSecretsInText(value) === value,
        ),
      mode: z.enum(["automatic", "each-step"]),
    })
    .nullable(),
});
const active = (run: RoutineRun) =>
  ["queued", "running", "waiting"].includes(run.status);
const fits = (r: Routine) =>
  r.target === "bot" &&
  r.runOn === "maus" &&
  !r.script &&
  !r.botIds?.length &&
  !r.computer &&
  !r.useLentComputer &&
  !r.checks?.length &&
  !r.deliverables &&
  !r.sameConversation &&
  !r.continuity &&
  r.schedule.type !== "limit_reset";
// Bind the reviewed executor, trigger, model, inputs, delivery and scope to the job.
// Scheduling counters such as nextRunAt advance normally after each occurrence.
function definition(r: Routine, model: unknown) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        r.id,
        r.name,
        r.botId,
        r.target,
        r.groupId,
        r.prompt,
        r.schedule,
        r.runOn,
        r.runOnStartup,
        model,
        r.attachments,
        r.access,
        r.deliverables,
        r.deliver,
        r.checks,
        r.sameConversation,
        r.continuity,
        r.resultsThreadId,
        r.overlap,
        r.durationMinutes,
        r.timeoutMinutes,
      ]),
    )
    .digest("hex");
}
export function createTwinRoutines(
  manager: () => RoutineManager | null,
  identity: () => Identity,
  executor: (
    routine: Routine,
  ) => { name: string; full: boolean; model: unknown } | null,
  dataDir: string,
  answers?: TwinRoutineAnswers,
) {
  const keyFile = (routineId: string) =>
    join(
      dataDir,
      AI_TWIN_PRIVATE_DIR,
      "routine-" +
        createHash("sha256").update(routineId).digest("hex") +
        ".key",
    );
  function proof(
    routineId: string,
    grant: Omit<TwinRoutineAssignment, "proof">,
    create = false,
  ) {
    const file = keyFile(routineId);
    if (create)
      writeFileAtomic(file, randomBytes(32).toString("hex"), { mode: 0o600 });
    const key = readOwnedTwinFile(file);
    if (!key || !/^[0-9a-f]{64}$/.test(key)) throw new TwinConflict();
    return createHmac("sha256", key)
      .update(
        JSON.stringify([
          routineId,
          grant.id,
          grant.twin,
          grant.revision,
          grant.mode,
          grant.job,
          grant.definition,
        ]),
      )
      .digest("hex");
  }
  const refusal =
    "The AI Twin assignment changed or is unavailable. Review it again in AI Twin settings.";
  function matches(grant: TwinRoutineAssignment, twin: Identity) {
    return Boolean(
      twin &&
        !twin.paused &&
        twin.id === grant.twin &&
        twin.revision === grant.revision,
    );
  }
  function inspect(input: z.infer<typeof twinRoutineInput>) {
    const row = manager()
      ?.listRoutines()
      .find((r) => r.id === input.routine);
    const bot = row && executor(row);
    if (
      !row ||
      row.updatedAt !== input.updatedAt ||
      (input.assignment &&
        (!fits(row) ||
          !bot ||
          (input.assignment.mode === "automatic" && !bot.full)))
    )
      throw new TwinConflict();
    return {
      name: row.name,
      executor: bot?.name ?? row.botId,
      schedule: row.schedule,
      runOn: row.runOn,
      model: bot?.model,
      attachments: row.attachments,
      access: row.access,
      deliver: row.deliver,
      timeoutMinutes: row.timeoutMinutes,
      definition: definition(row, bot?.model),
    };
  }
  return {
    list(): TwinRoutineChoices {
      return {
        routines:
          manager()
            ?.listRoutines()
            .flatMap((r) => {
              const bot = executor(r);
              if (!r.twinAssignment && (!fits(r) || !bot)) return [];
              return [
                {
                  id: r.id,
                  name: r.name,
                  prompt: r.prompt,
                  executor: bot?.name ?? r.botId,
                  automatic: Boolean(bot?.full),
                  updatedAt: r.updatedAt,
                  assignment: r.twinAssignment,
                },
              ];
            }) ?? [],
      };
    },
    liveQuestion(input: unknown) { return routineQuestion(input,manager()?.listRuns() ?? [],run=>this.refusal(run),answers); },
    definitionChanged: (r: Routine) => Boolean(r.twinAssignment && (!fits(r) || r.twinAssignment.definition !== definition(r, executor(r)?.model))),
    inspect,
    set(input: z.infer<typeof twinRoutineInput>, reviewed: string) {
      const m = manager(),
        current = identity();
      if (
        !m ||
        !current ||
        current.id !== input.id ||
        current.revision !== input.revision ||
        (input.assignment && current.paused) ||
        inspect(input).definition !== reviewed
      )
        throw new TwinConflict();
      const runs = m
        .listRuns()
        .filter((r) => r.routineId === input.routine && active(r));
      if (input.assignment && runs.length) throw new TwinConflict();
      m.adopt(({ routines }) => {
        const r = routines.find((r) => r.id === input.routine)!;
        if (input.assignment) {
          const grant = {
            id: randomUUID(),
            twin: current.id,
            revision: current.revision,
            ...input.assignment,
            definition: reviewed,
          };
          r.twinAssignment = { ...grant, proof: proof(r.id, grant, true) };
        } else {
          if (!r.twinAssignment) throw new TwinConflict();
          rmSync(keyFile(r.id), { force: true });
          delete r.twinAssignment;
          r.enabled = false;
          r.nextRunAt = null;
        }
        r.updatedAt = Math.max(Date.now(), r.updatedAt + 1);
        return [r];
      });
      if (!input.assignment)
        for (const run of runs) void m.cancelRun(run.id, refusal);
    },
    refusal(run: RoutineRun) {
      if (!run.twinAssignment) return;
      const grant = run.twinAssignment,
        r = manager()
          ?.listRoutines()
          .find((r) => r.id === run.routineId);
      try {
        if (
          !r ||
          !fits(r) ||
          proof(r.id, grant) !== grant.proof ||
          !matches(grant, identity()) ||
          r.twinAssignment?.id !== grant.id ||
          r.twinAssignment.proof !== grant.proof ||
          run.botId !== r.botId ||
          run.triggerSource === "webhook" ||
          run.webhookId !== undefined ||
          run.eventSource !== undefined ||
          run.computer !== undefined ||
          run.useLentComputer === true ||
          run.target !== "bot" ||
          run.runOn !== "maus" ||
          run.prompt !== "AI Twin — " + grant.job ||
          definition(r, executor(r)?.model) !== grant.definition ||
          (grant.mode === "automatic" && !executor(r)?.full)
        )
          return refusal;
      } catch {
        return refusal;
      }
    },
    preflight(
      run: RoutineRun,
      store: Pick<Store, "bot" | "projectBotForTask">,
      pendingText: (thread: string) => string,
    ) {
      const refusal = this.refusal(run);
      if (refusal) return { reason: "permission" as const, text: refusal };
      if (run.target !== "bot") return null;
      const bot = run.threadId
        ? store.projectBotForTask(run.botId, run.threadId)
        : store.bot(run.botId);
      return bot?.approvalGrant
        ? { reason: "approval" as const, text: pendingText(bot.threadId) }
        : null;
    },
    changed(now: Identity) {
      const m = manager();
      if (
        m
          ?.listRoutines()
          .some(
            (r) =>
              r.enabled && r.twinAssignment && !matches(r.twinAssignment, now),
          )
      ) {
        m.adopt(({ routines }) => {
          const stale = routines.filter(
            (r) =>
              r.enabled && r.twinAssignment && !matches(r.twinAssignment, now),
          );
          for (const r of stale) {
            r.enabled = false;
            r.nextRunAt = null;
            r.updatedAt = Math.max(Date.now(), r.updatedAt + 1);
          }
          return stale;
        });
      }
      for (const run of m?.listRuns() ?? [])
        if (
          active(run) &&
          run.twinAssignment &&
          !matches(run.twinAssignment, now)
        ) {
          void m!.cancelRun(run.id, refusal);
        }
    },
  };
}
