import { useState } from "react";
import type { AiTwinProfile } from "../../../shared/ai-twin";
import { t } from "@/lib/i18n";
import type { BrainPage } from "./brain";
import { grantReference, referenceTwin } from "./twin-references";

export function TwinReferenceGrant({ page, signal }: { page: BrainPage; signal: AbortSignal }) {
  const [twin, setTwin] = useState<AiTwinProfile>();
  const [status, setStatus] = useState<"busy" | "saved" | "failed">();
  async function choose() {
    setStatus("busy");
    try {
      if (!twin) {
        const next = await referenceTwin(signal);
        if (!signal.aborted) { setTwin(next); setStatus(undefined); }
      } else {
        await grantReference(page, signal, twin);
        if (!signal.aborted) setStatus("saved");
      }
    } catch { if (!signal.aborted) { setTwin(undefined); setStatus("failed"); } }
  }
  return <div className="my-2 grid justify-items-start gap-1">
    {twin && status !== "saved" && <p>{t("twinRef.consent", { name: twin.name })}</p>}
    {status === "saved" ? <p role="status">{t("twinRef.saved")}</p> :
      <button type="button" className="ui-button ui-button-sm" disabled={status === "busy"} onClick={() => void choose()}>
        {t(twin ? "twinRef.allow" : "twinRef.choose")}
      </button>}
    {status === "failed" && <p role="alert">{t("twinRef.failed")}</p>}
  </div>;
}
