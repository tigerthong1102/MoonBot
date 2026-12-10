import { useEffect, useState } from "react";
import {
  TWIN_ROUTINES_PATH,
  type TwinRoutineAssignment,
  type TwinRoutineChoices,
} from "../../shared/twin-routine";
import type { AiTwinProfile } from "../../shared/ai-twin";
import { TWIN_REVIEW_TIMEOUT_MS } from "@/lib/ai-twin-deadlines";
import { AiTwinRoutineQuestion } from "./AiTwinRoutineQuestion";
import { Select } from "./Select";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";

export function AiTwinRoutineAssignments({ twin }: { twin: AiTwinProfile }) {
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState<TwinRoutineChoices>();
  const [selected, select] = useState("");
  const [job, setJob] = useState("");
  const [mode, setMode] = useState<TwinRoutineAssignment["mode"]>("each-step");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const routine = choices?.routines.find((row) => row.id === selected);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void api<TwinRoutineChoices>(TWIN_ROUTINES_PATH, {
      signal: controller.signal,
    })
      .then((view) => {
        if (!controller.signal.aborted) setChoices(view);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setMessage(t("settings.aiTwin.routineFailed"));
      });
    return () => controller.abort();
  }, [open]);
  function choose(id: string) {
    const row = choices?.routines.find((r) => r.id === id);
    select(id);
    setJob(row?.assignment?.job ?? row?.prompt ?? "");
    setMode(row?.assignment?.mode ?? "each-step");
    setMessage("");
  }
  async function save(detach: boolean) {
    if (pending || !routine) return;
    setPending(true);
    setMessage("");
    try {
      const view = await api<TwinRoutineChoices>(TWIN_ROUTINES_PATH, {
        method: "PATCH",
        timeoutMs: TWIN_REVIEW_TIMEOUT_MS,
        body: JSON.stringify({
          id: twin.id,
          revision: twin.revision,
          routine: routine.id,
          updatedAt: routine.updatedAt,
          assignment: detach ? null : { job: job.trim(), mode },
        }),
      });
      setChoices(view);
      setMessage(
        t(
          detach
            ? "settings.aiTwin.routineRemoved"
            : "settings.aiTwin.routineSaved",
        ),
      );
    } catch {
      setMessage(t("settings.aiTwin.routineFailed"));
    } finally {
      setPending(false);
    }
  }
  return (
    <details
      className="mt-3 rounded-xl border border-hairline p-3"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {t("settings.aiTwin.routines")}
      </summary>
      {open && (
        <div className="mt-3 space-y-3 text-sm">
          <p>{t("settings.aiTwin.routineHelp")}</p>
          <Select
            aria-label={t("settings.aiTwin.routines")}
            value={selected}
            onChange={(e) => choose(e.target.value)}
            disabled={pending}
          >
            <option value="">{t("settings.aiTwin.routinePick")}</option>
            {choices?.routines.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} · {r.executor}
              </option>
            ))}
          </Select>
          {routine && (
            <>
              {routine.assignment?.mode === "each-step" && !twin.paused && <AiTwinRoutineQuestion key={routine.id} routine={routine.id} />}
              <label className="block">
                {t("settings.aiTwin.routineWork")}
                <textarea
                  className="block w-full rounded border border-hairline bg-inset p-2"
                  rows={3}
                  value={job}
                  maxLength={3000}
                  disabled={pending}
                  onChange={(e) => setJob(e.target.value)}
                />
              </label>
              <Select
                aria-label={t("settings.aiTwin.routineMode")}
                value={mode}
                disabled={pending}
                onChange={(e) =>
                  setMode(e.target.value as TwinRoutineAssignment["mode"])
                }
              >
                <option value="each-step">
                  {t("settings.aiTwin.routineAsk")}
                </option>
                <option value="automatic" disabled={!routine.automatic}>
                  {t("settings.aiTwin.routineAuto")}
                </option>
              </Select>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={
                    pending ||
                    twin.paused ||
                    !job.trim() ||
                    (mode === "automatic" && !routine.automatic)
                  }
                  onClick={() => void save(false)}
                >
                  {t("settings.aiTwin.routineAssign")}
                </button>
                {routine.assignment && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => void save(true)}
                  >
                    {t("settings.aiTwin.routineRemove")}
                  </button>
                )}
              </div>
            </>
          )}
          {message && <p role="status">{message}</p>}
        </div>
      )}
    </details>
  );
}
