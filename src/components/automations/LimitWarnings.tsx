import { useState } from "react";
import { Hourglass } from "lucide-react";

import { t } from "@/lib/i18n";
import { automationResetAt, dueBeforeReset, limitLine, nearLimitEngines, routineResetAt, useEngineLimits, type EngineLimit } from "@/lib/limit-resets";
import type { Routine } from "@/lib/routines";
import { api } from "@/state/store";
import { sameJson } from "@/state/same-json";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";

/** Each engine near its limit, with the automations due before it resets and one button that moves just their next
 * run to after the reset. */
export function LimitWarnings({ botFilter = "all" }: { botFilter?: string }) {
  const dispatch = useStoreDispatch();
  const engines = nearLimitEngines(useEngineLimits("current"));
  const warnings = useStoreSelector((state) => {
    if (!engines.length) return [];
    const routines = state.routines.filter((routine) => botFilter === "all" || routine.botId === botFilter);
    const select = (botId: string, routine: Routine) => {
      const bot = state.bots.find((candidate) => candidate.id === botId);
      if (!bot) return undefined;
      const thread = routine.sameConversation && routine.target === "bot" &&
        state.routineRuns.find((run) => run.routineId === routine.id && run.botId === botId && run.threadId)?.threadId;
      const task = thread ? bot.tasks?.find((candidate) => candidate.threadId === thread) : undefined;
      return (task ? task.modelSelection : routine.modelSelection) ?? bot.modelSelection;
    };
    return engines.flatMap((limit) => {
      const due = dueBeforeReset(routines, select, limit);
      const at = automationResetAt(limit);
      if (!limit.held || at === null || at === limit.resetsAt) return [{ limit, due }];
      const plan: Routine[] = [], account: Routine[] = [];
      for (const routine of due) (routineResetAt(limit, routine, select) === at ? plan : account).push(routine);
      return [
        { limit, due: account },
        { limit: { ...limit, held: false, resetsAt: at }, due: plan },
      ];
    });
  }, sameJson);
  const [busy, setBusy] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (!engines.length) return null;
  const move = async (limit: EngineLimit, due: Routine[]) => {
    setBusy(limit.engine);
    setError("");
    try {
      for (const routine of due) {
        const response = await api<{ routine: Routine }>("/api/limit-resets/after-reset", { method: "POST", body: JSON.stringify({ routineId: routine.id, engine: limit.engine }) });
        dispatch({ type: "routinePatched", routine: response.routine });
      }
      setMoved(`${limit.engine}/${limit.resetsAt}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section aria-label={t("limits.title")} className="mb-4 space-y-2">
      {warnings.map(({ limit, due }) => {
        const key = `${limit.engine}/${limit.resetsAt}`;
        return (
          <div key={key} data-limit-warning={limit.engine} role="status"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[13px] text-ink">
            <Hourglass size={15} className="shrink-0 text-warning" aria-hidden="true" />
            <span className="font-medium tabular-nums">{limitLine(limit)}</span>
            {due.length > 0 ? (
              <>
                <span className="text-ink-secondary">{t(due.length === 1 ? "limits.dueOne" : "limits.dueMany", { count: due.length })}</span>
                <button type="button" disabled={busy === limit.engine} onClick={() => void move(limit, due)}
                  className="ml-auto rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-accent-ink hover:brightness-110 disabled:opacity-50">
                  {t("limits.moveAfterReset")}
                </button>
              </>
            ) : moved === key && <span className="text-ink-secondary">{t("limits.moved")}</span>}
          </div>
        );
      })}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
    </section>
  );
}
