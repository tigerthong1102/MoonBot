import type { Coordinator } from "./coordinator.ts";
import { UsdTotal } from "./prices.ts";
import { capStates, effectiveCaps, type UsageCapsConfig } from "./usage-caps.ts";
import { spendState } from "./spend.ts";
import type { AppConfig } from "./config.ts";

type Usage = { tokens: number; usd: UsdTotal };
const emptyUsage = (): Usage => ({ tokens: 0, usd: new UsdTotal() });
type Limits = Pick<AppConfig, "budgets"> & { usageCaps?: UsageCapsConfig };

export function budgetRoot(coordinator: Pick<Coordinator, "inThread" | "node">, botId: string, threadId: string) {
  const node = coordinator.inThread(threadId, { open: true }).find(one => one.botId === botId);
  const root = node && coordinator.node(node.rootId);
  return root ? { id: root.id, bot: root.botId } : undefined;
}

/** Completed HTTP requests are visible here until the driver's normal turn-completed event
 * books the aggregate. Concurrent sibling turns therefore see one another's measured usage. */
export function createRequestBudgets(deps: {
  config(): Limits; directory: string; activeRoots(): Set<string>;
}) {
  const inflight = new Map<symbol, Usage & { bot: string }>();
  const runs = new Map<string, Usage>();
  const pendingRoots = new Set<() => Usage>();
  return (bot: string, waiting: boolean, root: () => { id: string; bot: string } | undefined) => {
    const ticket = Symbol();
    const local = { ...emptyUsage(), bot };
    const localRun = emptyUsage();
    const fail = () => { throw Object.assign(new Error("The configured spending cap stopped this run before the next model request."), { code: "spend_cap" }); };
    let bound: string | undefined;
    const totals = () => {
      const current = root();
      if (!current) return bound ? runs.get(bound) ?? localRun : localRun;
      // A first delegation can create the coordinator root after its parent's first request.
      if (bound !== current.id) {
        const value = runs.get(current.id) ?? emptyUsage();
        value.tokens += localRun.tokens;
        value.usd.add(localRun.usd);
        localRun.tokens = 0;
        localRun.usd = new UsdTotal();
        runs.set(current.id, value);
        bound = current.id;
        pendingRoots.delete(totals);
      }
      return runs.get(current.id) ?? localRun;
    };
    const assertRun = () => {
      const cap = deps.config().usageCaps?.run;
      if (!cap) return;
      for (const resolve of pendingRoots) resolve();
      const run = totals();
      if ((cap.tokens && run.tokens >= cap.tokens) || (cap.usd && run.usd.reaches(cap.usd))) fail();
    };
    return {
      assertRun,
      before() {
        assertRun();
        const cfg = deps.config();
        const caps = cfg.usageCaps;
        const pending = [...inflight.values()];
        const now = new Date();
        if (spendState(cfg, deps.directory, now, undefined, pending)?.exceeded) fail();
        const effective = effectiveCaps(caps, process.env);
        if (waiting && effective.stops !== "everything") return;
        if (!caps?.bots && !Object.values(effective.server).some(value => value > 0)) return;
        for (const id of new Set([bot, root()?.bot ?? bot])) {
          if (capStates(caps, deps.directory, now, process.env, id, pending).some(cap => cap.reached)) fail();
        }
      },
      record(tokens: number, usd: number | UsdTotal) {
        const run = deps.config().usageCaps?.run ? totals() : localRun;
        if (!bound && deps.config().usageCaps?.run) pendingRoots.add(totals);
        run.tokens += tokens; run.usd.add(usd);
        local.tokens += tokens; local.usd.add(usd);
        inflight.set(ticket, local);
      },
      finish() {
        if (pendingRoots.delete(totals)) totals();
        inflight.delete(ticket);
        if (runs.size) {
          const live = deps.activeRoots();
          for (const id of runs.keys()) if (!live.has(id)) runs.delete(id);
        }
      },
    };
  };
}
