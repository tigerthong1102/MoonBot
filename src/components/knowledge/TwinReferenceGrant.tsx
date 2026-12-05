import { useState } from "react";
import type { AiTwinProfile } from "../../../shared/ai-twin";
import { t } from "@/lib/i18n";
import type { BrainPage } from "./brain";
import { referenceTwin, teachSourceLesson } from "./twin-source-lessons";
import { AI_TWIN_LESSON_QUESTION_MAX } from "../../../shared/ai-twin";
import { SETTINGS_INPUT } from "../SettingsPrimitives";
import { grantReference } from "./twin-references";

export function TwinReferenceGrant({ page, quote, signal }: { page: BrainPage; quote: string; signal: AbortSignal }) {
  const [twin, setTwin] = useState<AiTwinProfile>();
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState("");
  const [selection, setSelection] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [lessonStatus, setLessonStatus] = useState<"saving" | "saved" | "failed">();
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
  async function teach() {
    if (!twin || !confirmed || lessonStatus === "saving") return;
    setLessonStatus("saving");
    try {
      await teachSourceLesson(twin, page, question, selection, confirmed, signal);
      if (!signal.aborted) { setLessonStatus("saved"); setEditing(false); setQuestion(""); setSelection(""); setConfirmed(false); }
    } catch { if (!signal.aborted) setLessonStatus("failed"); }
  }
  return <div className="my-2 grid justify-items-start gap-1">
    {twin && status !== "saved" && <p>{t("twinRef.consent", { name: twin.name })}</p>}
    {status === "saved" ? <p role="status">{t("twinRef.saved")}</p> :
      <button type="button" className="ui-button ui-button-sm" disabled={status === "busy"} onClick={() => void choose()}>
        {t(twin ? "twinRef.allow" : "twinRef.choose")}
      </button>}
    {status === "saved" && page.source.kind === "document" && !editing && <button type="button" className="ui-button ui-button-sm" onClick={() => { setEditing(true); setLessonStatus(undefined); }}>{t("twinRef.teach")}</button>}
    {editing && <fieldset disabled={lessonStatus === "saving"} className="grid w-full gap-2">
      <label>{t("settings.aiTwin.sampleQuestion")}
        <input className={SETTINGS_INPUT} maxLength={AI_TWIN_LESSON_QUESTION_MAX} value={question} onChange={e => { setQuestion(e.target.value); setConfirmed(false); }} />
      </label>
      <label>{t("twinRef.highlight")}
        <textarea aria-label={t("twinRef.highlight")} className={SETTINGS_INPUT} rows={4} readOnly value={quote} onSelect={e => {
          const field = e.currentTarget;
          setSelection(field.value.slice(field.selectionStart, field.selectionEnd).trim()); setConfirmed(false);
        }} />
      </label>
      {selection && <blockquote className="whitespace-pre-wrap break-words">{selection}</blockquote>}
      <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{t("twinRef.author")}</label>
      <button className="ui-button justify-self-start" type="button" disabled={!confirmed || !question.trim() || !selection} onClick={() => void teach()}>{t("twinRef.saveLesson")}</button>
      <button className="ui-button justify-self-start" type="button" onClick={() => { setEditing(false); setConfirmed(false); setSelection(""); }}>{t("common.cancel")}</button>
    </fieldset>}
    {lessonStatus === "saved" && <p role="status">{t("twinRef.lessonSaved")}</p>}
    {lessonStatus === "failed" && <p role="alert">{t("twinRef.lessonFailed")}</p>}
    {status === "failed" && <p role="alert">{t("twinRef.failed")}</p>}
  </div>;
}
