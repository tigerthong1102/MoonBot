import { randomUUID } from "node:crypto";
import { workKinds } from "../opc-roles.js";
import { requireState as check } from "./periods.mjs";
import { spendable } from "./allowance.mjs";

// All child reservations use the same period, task and atomic ledger as single-step work.
export async function parallelReviews(s, options) {
  const { owner, task, budget, model, period, admit, authorize, generate, usage, prompts } = options;
  const count = workKinds.length;
  const current = () => {
    const g = s.active(owner);
    check(g.id === period, "period_changed");
    check(s.catalog.permitted(g, model).concurrency >= count, "team_capacity");
    return g;
  };
  const grant = current();
  const ceiling = (count + 1) * 16536;
  check(budget === 0 || budget >= ceiling, "task_budget");
  check(!grant.pending, "pending_reconciliation");
  check(spendable(s, grant, [model]) >= ceiling, "allowance_exhausted");
  check(prompts.length === count, "invalid_work");
  return admit(
    owner,
    async () => {
      await authorize();
      current();
      s.ledger.tx(() => {
        check(!s.get("SELECT 1 FROM ai_work WHERE owner=? AND task=?", owner, task), "work_changed");
        s.run(
          "INSERT INTO ai_work(owner,task,grantId,kind,budget) VALUES(?,?,?,'team',?)",
          owner,
          task,
          period,
          budget,
        );
        s.run("INSERT INTO ai_parallel_work VALUES(?,?)", owner, task);
      });
      const stop = () => s.run("UPDATE ai_work SET stopped=1 WHERE owner=? AND task=?", owner, task);
      const valid = () => {
        current();
        check(
          s.get("SELECT stopped FROM ai_work WHERE owner=? AND task=?", owner, task)?.stopped === 0,
          "work_changed",
        );
      };
      const outcomes = await Promise.allSettled(
        prompts.map(async ({ role, body }, index) => {
          const id = randomUUID();
          try {
            const result = await generate(
              owner,
              { id, model, ...body },
              async () => {
                await authorize();
                valid();
              },
              (amount) => {
                valid();
                const { cost, pending } = usage(owner, task);
                check(budget === 0 || cost + pending + amount <= budget, "task_budget");
                s.run("INSERT INTO ai_steps VALUES(?,?,?,?,?)", owner, task, index, id, role);
              },
            );
            return { role, reply: result.reply };
          } catch (error) {
            stop();
            throw error;
          }
        }),
      );
      await authorize();
      current();
      const reviews = outcomes.filter((r) => r.status === "fulfilled").map((r) => r.value);
      const stopped = !!s.get("SELECT stopped FROM ai_work WHERE owner=? AND task=?", owner, task)?.stopped;
      return { reviews, stopped };
    },
    count,
  );
}
