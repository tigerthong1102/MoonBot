import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  AI_TWIN_FORGET_MANY_PATH, AI_TWIN_LESSONS_PATH, AI_TWIN_LESSON_ALIAS_MAX, AI_TWIN_LESSON_ANSWER_MAX, AI_TWIN_LESSON_QUESTION_MAX,
  type AiTwinLearningExample, type AiTwinLesson, type AiTwinProfile, type AiTwinView,
} from "../../shared/ai-twin";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { TWIN_REVIEW_TIMEOUT_MS } from "@/lib/ai-twin-deadlines";
import { SETTINGS_INPUT, SettingsField, SettingsFoldRow } from "./SettingsPrimitives";
import { ConfirmDialog } from "./ConfirmDialog";

type LessonForm = {
  lessonId?: string;
  question: string;
  answer: string;
  aliasesText?: string;
  allowProvider: boolean;
  example?: Pick<AiTwinLearningExample, "thread" | "message" | "digest"> & { confirmMyAnswer?: true };
  requiresReview?: boolean;
  needsOwnerConfirmation?: boolean;
  sourceThread?: string;
  sourceMessage?: string;
  sourceDigest?: string;
};

export type ManualLessonDraft = {id:string; revision:number; question:string; answer:string; aliasesText?:string};

export function AiTwinLessons({ twin, manualDraft, lessons, changed, refresh, refreshLearning, example, unavailable = [], onSourceUnavailable, onPendingChange, allowedSources }: {
  twin: AiTwinProfile;
  manualDraft?: { current: ManualLessonDraft | undefined };
  lessons: readonly AiTwinLesson[];
  unavailable?: readonly string[];
  changed: (view: AiTwinView) => void;
  refresh: () => void;
  refreshLearning?: () => void;
  onSourceUnavailable?: () => void;
  onPendingChange?: (pending: boolean) => void;
  allowedSources?: readonly string[];
  example?: AiTwinLearningExample | null;
}) {
  const panelId = useId();
  const aliasesPanelId = useId();
  const saved = manualDraft?.current;
  const restore = saved?.id === twin.id && saved.revision === twin.revision && !twin.paused && !example ? saved : undefined;
  const [open, setOpen] = useState(Boolean(restore));
  const [aliasesOpen, setAliasesOpen] = useState(Boolean(restore?.aliasesText));
  const [form, setForm] = useState<LessonForm | null>(() => restore ? {
    question:restore.question, answer:restore.answer, aliasesText:restore.aliasesText, allowProvider:false,
  } : null);
  const [error, setError] = useState<"retry" | "changed" | "duplicate" | "full" | "aliases" | "aliasConflict" | "lessonEmpty" | "sensitive" | "migration" | "sourceReview" | null>(null);
  const [pending, setPending] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmation, setConfirmation] = useState<{ twinId: string; revision: number; lessons: Pick<AiTwinLesson, "id" | "question">[] } | null>(null);
  // Only retain text typed into a new manual lesson. Provider consent, prior
  // answers, imports and conversation examples are never restored from this ref.
  useEffect(() => {
    if (!manualDraft) return;
    manualDraft.current = form && !pending && !form.lessonId && !form.sourceThread && !form.example &&
      !form.requiresReview && (form.question || form.answer || form.aliasesText)
      ? {id:twin.id,revision:twin.revision,question:form.question,answer:form.answer,aliasesText:form.aliasesText}
      : undefined;
  },[form,manualDraft,pending,twin.id,twin.revision]);
  const active = useRef(false);
  const processedExample = useRef<AiTwinLearningExample | null>(null);
  const addLessonButton = useRef<HTMLButtonElement>(null);
  const questionInput = useRef<HTMLInputElement>(null);
  const errorMessage = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!example) {
      processedExample.current = null;
      setForm((current) => current?.example ? null : current);
      return;
    }
    if (active.current) { processedExample.current = example; return; }
    if (processedExample.current === example) return;
    processedExample.current = example;
    if (form?.requiresReview && form.sourceThread === example.thread && form.sourceMessage === example.message && (!form.sourceDigest || form.sourceDigest !== example.digest)) { setError("sourceReview"); return; }
    setOpen(true);
    setError(null);
    setSelecting(false);
    setSelected([]);
    setConfirmation(null);
    setForm(current => current?.requiresReview && current.sourceThread === example.thread && current.sourceMessage === example.message
      ? { ...current, requiresReview: false, needsOwnerConfirmation: example.needsOwnerConfirmation, example: { thread: example.thread, message: example.message, digest: example.digest } }
      : { question: example.question ?? "", answer: example.text, allowProvider: false, needsOwnerConfirmation: example.needsOwnerConfirmation,
        example: { thread: example.thread, message: example.message, digest: example.digest }, sourceThread: example.thread, sourceMessage: example.message, sourceDigest: example.digest });
  }, [example, pending]);

  useEffect(() => {
    if (form?.requiresReview && form.sourceThread && (twin.paused || (allowedSources && !allowedSources.includes(form.sourceThread)))) { setForm(null); setError(null); }
  }, [form?.requiresReview, form?.sourceThread, twin.paused, allowedSources]);

  const reviewingExample = Boolean(form?.example);
  useEffect(() => { if (reviewingExample) questionInput.current?.focus(); }, [reviewingExample]);
  useEffect(() => { if (error === "sourceReview") errorMessage.current?.focus(); }, [error]);

  async function write(method: "POST" | "DELETE", data: object, path = AI_TWIN_LESSONS_PATH, revision = twin.revision, twinId = twin.id) {
    if (active.current) return;
    active.current = true;
    onPendingChange?.(true);
    setPending(true);
    setError(null);
    try {
      const result = await api<AiTwinView>(path, {
        method, body: JSON.stringify({ id: twinId, revision, ...data }), timeoutMs: method === "POST" && path === AI_TWIN_LESSONS_PATH ? TWIN_REVIEW_TIMEOUT_MS : 8_000,
      });
      setForm(null);
      setConfirmation(null);
      setSelecting(false);
      setSelected([]);
      changed(result);
    } catch (problem) {
      const code = problem instanceof ApiError ? problem.body?.error : undefined;
      if (code === "twin_review_declined") return;
      if (code === "twin_changed" || code === "twin_source_review_needed" || code === "twin_source_unavailable" || code === "twin_source_incomplete") {
        setError((code === "twin_source_unavailable" || code === "twin_source_incomplete") && onSourceUnavailable ? null : code === "twin_changed" ? "changed" : "sourceReview");
        if (code === "twin_source_unavailable" || code === "twin_source_incomplete") onSourceUnavailable?.();
        setForm(current => code === "twin_source_review_needed" && current && (current.example || current.requiresReview) ? { ...current, example: undefined, requiresReview: true } : null);
        setConfirmation(null);
        setSelecting(false);
        setSelected([]);
        if (code === "twin_source_review_needed" && refreshLearning) refreshLearning();
        else refresh();
      } else if (code === "twin_lesson_duplicate") {
        setError("duplicate");
      } else if (code === "twin_lesson_alias_conflict") {
        setError("aliasConflict");
      } else if (code === "twin_lesson_empty") {
        setError("lessonEmpty");
      } else if (code === "twin_lesson_sensitive") {
        setError("sensitive");
      } else if (code === "twin_alias_migration_required") {
        setError("migration");
      } else {
        setError(code === "twin_lessons_full" ? "full" : "retry");
      }
    } finally {
      active.current = false;
      onPendingChange?.(false);
      setPending(false);
    }
  }

  function saveLesson(recheck: boolean) {
    if (!form?.question.trim() || !form.answer.trim() || Boolean(form.requiresReview) !== recheck) return;
    const { aliasesText, sourceThread, sourceMessage, sourceDigest, needsOwnerConfirmation, requiresReview: _requiresReview, ...payload } = form;
    if (recheck) {
      if (!sourceThread || !sourceMessage || !sourceDigest) return;
      payload.example = { thread: sourceThread, message: sourceMessage, digest: sourceDigest };
    }
    if (payload.example && needsOwnerConfirmation) payload.example = { ...payload.example, confirmMyAnswer: true };
    const aliases = (aliasesText ?? "").split(/\r?\n/u).map(value => value.trim()).filter(Boolean);
    if (aliases.length > AI_TWIN_LESSON_ALIAS_MAX || aliases.some(value => value.length > AI_TWIN_LESSON_QUESTION_MAX)) { setError("aliases"); return; }
    void write("POST", { ...payload, ...(aliasesText !== undefined && { aliases }), saveAsLesson: true });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    saveLesson(false);
  }

  const selectedLessons = lessons.filter((lesson) => selected.includes(lesson.id));

  return (
    <SettingsFoldRow id="ai-twin-lessons" panelId={panelId} title={t("settings.aiTwin.lessons")} open={open} onToggle={() => setOpen(!open)}>
      <div className="mt-3 flex flex-col gap-3">
        {unavailable.length > 0 && <div className="flex flex-col items-start gap-2">
          <p>{t("settings.aiTwin.unavailableLessons")}</p>
          <button type="button" className="ui-button" disabled={pending} onClick={() => {
            setError(null);
            setConfirmation({ twinId: twin.id, revision: twin.revision, lessons: unavailable.map(id => ({ id, question: "" })) });
          }}>{t("settings.aiTwin.forgetUnavailable")}</button>
        </div>}
        {lessons.length > 0 && (
          <ul className="flex flex-col gap-3">
            {lessons.map((lesson) => (
              <li key={lesson.id} className="flex flex-col gap-1.5 text-[13px]">
                {selecting && <label className="flex items-start gap-2">
                  <input type="checkbox" disabled={pending} checked={selected.includes(lesson.id)}
                    onChange={(event) => { const checked = event.currentTarget.checked; setSelected((current) => checked ? [...current, lesson.id] : current.filter((id) => id !== lesson.id)); }} />
                  <span>{t("settings.aiTwin.selectLesson")}: {lesson.question}</span>
                </label>}
                <div dir="auto" className="break-words font-medium text-ink">{lesson.question}</div>
                <div dir="auto" className="whitespace-pre-wrap break-words text-ink-secondary">{lesson.answer}</div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="ui-button" disabled={pending || selecting || Boolean(form)}
                    onClick={() => { setError(null); setForm({ lessonId: lesson.id, question: lesson.question, answer: lesson.answer, aliasesText: lesson.aliases?.map(alias => alias.replace(/\s+/gu, " ")).join("\n") ?? "", allowProvider: lesson.allowProvider === true }); }}>
                    {t("settings.aiTwin.editLesson")}
                  </button>
                  <button type="button" className="ui-button" disabled={pending || selecting || Boolean(form)}
                    onClick={() => { setError(null); setConfirmation({ twinId: twin.id, revision: twin.revision, lessons: [{ id:lesson.id, question:lesson.question }] }); }}>
                    {t("settings.aiTwin.forgetLesson")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {lessons.length > 0 && <div className="flex flex-wrap gap-2">
          <button type="button" className="ui-button" disabled={pending || Boolean(form)} onClick={() => {
            setSelecting(!selecting); setSelected([]); setError(null);
          }}>{t(selecting ? "common.cancel" : "settings.aiTwin.selectLessons")}</button>
          {selecting && <button type="button" className="ui-button" disabled={pending || !selectedLessons.length}
            onClick={() => { setError(null); setConfirmation({ twinId: twin.id, revision: twin.revision, lessons: selectedLessons.map((lesson) => ({ ...lesson })) }); }}>
            {t("settings.aiTwin.forgetSelected")}
          </button>}
        </div>}
        {form ? (
          <form onSubmit={save} className="flex flex-col gap-3">
            <SettingsField label={t("settings.aiTwin.lessonQuestion")}>
              <input ref={questionInput} className={SETTINGS_INPUT} dir="auto" value={form.question} maxLength={AI_TWIN_LESSON_QUESTION_MAX} required disabled={pending}
                onChange={(event) => setForm({ ...form, question: event.target.value })} />
            </SettingsField>
            <SettingsField label={t("settings.aiTwin.lessonAnswer")}>
              <textarea className={`${SETTINGS_INPUT} h-auto min-h-20 py-1.5`} dir="auto" value={form.answer} rows={3}
                maxLength={AI_TWIN_LESSON_ANSWER_MAX} required disabled={pending}
                onChange={(event) => setForm({ ...form, answer: event.target.value })} />
            </SettingsField>
            <button type="button" className="ui-button justify-self-start" aria-expanded={aliasesOpen} aria-controls={aliasesPanelId}
              onClick={() => setAliasesOpen(value => !value)}>{t("organization.advanced")}</button>
            <div id={aliasesPanelId} hidden={!aliasesOpen}>
              <SettingsField label={t("settings.aiTwin.lessonAliases")}>
                <textarea className={`${SETTINGS_INPUT} h-auto min-h-20 py-1.5`} dir="auto" value={form.aliasesText ?? ""} rows={3} disabled={pending}
                  onChange={(event) => setForm({ ...form, aliasesText: event.target.value })} />
              </SettingsField>
            </div>
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" checked={form.allowProvider} disabled={pending}
                onChange={(event) => setForm({ ...form, allowProvider: event.target.checked })} />
              {t("settings.aiTwin.allowProviderLesson")}
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="ui-button ui-button-primary" disabled={pending || form.requiresReview || !form.question.trim() || !form.answer.trim()}>
                {t(form.needsOwnerConfirmation && !form.requiresReview ? "settings.aiTwin.confirmMyAnswer" : "settings.aiTwin.saveLesson")}
              </button>
              {form.requiresReview && <button type="button" className="ui-button" disabled={pending || !form.sourceDigest || !form.question.trim() || !form.answer.trim()} onClick={() => saveLesson(true)}>{t(form.needsOwnerConfirmation ? "settings.aiTwin.confirmMyAnswer" : "settings.aiTwin.recheckAndSave")}</button>}
              <button type="button" className="ui-button" disabled={pending} onClick={() => { setForm(null); setError(null); }}>
                {t("common.cancel")}
              </button>
            </div>
          </form>
        ) : (
          <div>
            <button ref={addLessonButton} type="button" className="ui-button" disabled={pending || selecting}
              onClick={() => { setError(null); setForm({ question: "", answer: "", allowProvider: false }); }}>
              {t("settings.aiTwin.addLesson")}
            </button>
          </div>
        )}
        {pending && <p role="status" className="text-[12px] text-ink-secondary">{t("settings.aiTwin.saving")}</p>}
        {error && <p ref={errorMessage} role="alert" tabIndex={-1} className="text-[12px] text-danger">{t(
          error === "sourceReview" ? "settings.aiTwin.sourceReviewNeeded" :
          error === "duplicate" ? "settings.aiTwin.lessonDuplicate" :
            error === "aliases" ? "settings.aiTwin.lessonAliasesInvalid" :
              error === "aliasConflict" ? "settings.aiTwin.lessonAliasesConflict" :
              error === "lessonEmpty" ? "settings.aiTwin.lessonEmpty" :
              error === "sensitive" ? "settings.aiTwin.lessonSensitive" :
            error === "full" ? "settings.aiTwin.lessonFull" :
              error === "changed" ? "settings.aiTwin.conflict" : error === "migration" ? "settings.aiTwin.migrationRequired" : "settings.aiTwin.saveError",
        )}</p>}
        <ConfirmDialog open={Boolean(confirmation)} title={t("settings.aiTwin.forgetSelected")} body={<>
          <p>{t("settings.aiTwin.forgetSelectedBody")}</p>
          <ul className="mt-2 max-h-48 list-disc overflow-auto ps-5">
            {confirmation?.lessons.filter(lesson => lesson.question).map((lesson) => <li key={lesson.id} dir="auto" className="break-words">{lesson.question}</li>)}
          </ul>
          {error && <p role="alert" className="mt-2 text-danger">{t("settings.aiTwin.saveError")}</p>}
        </>} confirmLabel={t("settings.aiTwin.forgetSelected")} pending={pending} returnFocusRef={addLessonButton}
          onCancel={() => { if (!pending) { setConfirmation(null); setError(null); } }}
          onConfirm={() => { if (confirmation) void write("DELETE", { lessonIds: confirmation.lessons.map((lesson) => lesson.id), confirmForget: true }, AI_TWIN_FORGET_MANY_PATH, confirmation.revision, confirmation.twinId); }} />
      </div>
    </SettingsFoldRow>
  );
}
