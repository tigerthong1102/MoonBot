import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { ZaloRecipe, ZaloSourceLine } from "../../shared/zalo-intelligence";
import { AI_TWIN_LOOKUP_PATH, AI_TWIN_PREVIEW_PATH, AI_TWIN_QUESTION_MAX, type TwinLookupVerification, type AiTwinLesson, type AiTwinPreviewProvider, type AiTwinProfile } from "../../shared/ai-twin";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { TWIN_REVIEW_AND_PROVIDER_TIMEOUT_MS, TWIN_REVIEW_TIMEOUT_MS } from "@/lib/ai-twin-deadlines";
import { forPrivateTurn } from "@/lib/local-memory";
import { TwinMemoryMatches } from "./TwinMemoryMatches";
import { TwinReferenceAnswer } from "./knowledge/TwinReferenceAnswer";
import { SETTINGS_INPUT, SettingsField, SettingsFoldRow } from "./SettingsPrimitives";

export type PreviewInput = {id:string; revision:number; question:string};

export function AiTwinPreview({ twin, editingSource, userInput, provider, allowSemantic, refresh, initialQuestion = "", localReferences, zaloRecipe, zaloSource }: {
  twin: AiTwinProfile;
  editingSource?: boolean;
  userInput?: { current: PreviewInput | undefined };
  provider: AiTwinPreviewProvider | undefined;
  allowSemantic: boolean;
  refresh: () => void;
  initialQuestion?: string;
  localReferences?: boolean;
  zaloRecipe?: ZaloRecipe;
  zaloSource?: ZaloSourceLine;
}) {
  const panelId = useId();
  const saved = userInput?.current;
  const initial = saved?.id===twin.id && saved.revision===twin.revision && !twin.paused ? saved.question : initialQuestion;
  const [open, setOpen] = useState(Boolean(initial));
  const [question, setQuestion] = useState(initial);
  useEffect(() => {
    if (userInput) userInput.current = question ? {id:twin.id,revision:twin.revision,question} : undefined;
  },[question,twin.id,twin.revision,userInput]);
  const [showLocal, setShowLocal] = useState(false);
  const [trySourceLesson, setTrySourceLesson] = useState(false);
  const [match, setMatch] = useState<string | undefined>();
  const [draft, setDraft] = useState("");
  const [lesson, setLesson] = useState<AiTwinLesson | null | undefined>(undefined);
  const [verification, setVerification] = useState<TwinLookupVerification>();
  const [error, setError] = useState<"retry" | "changed" | "review" | null>(null);
  const [pending, setPending] = useState<"lookup" | "semantic" | "generate" | "grounded" | null>(null);
  const abort = useRef<AbortController | null>(null);

  const resetAccount = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    setPending(null);
    setQuestion("");
    setDraft("");
    setLesson(undefined);
    setMatch(undefined);
    setVerification(undefined);
    setTrySourceLesson(false);
    setError(null);
    setOpen(false);
  }, []);
  useEffect(() => {
    const off = window.ogb?.personalAccount?.onChange?.(resetAccount);
    return () => { off?.(); abort.current?.abort(); };
  }, [resetAccount]);

  async function run(action: "lookup" | "semantic" | "generate" | "grounded") {
    if (editingSource || !question.trim() || abort.current || (action !== "lookup" && !provider)) return;
    const generate = action === "generate" || action === "grounded";
    const request = new AbortController();
    abort.current = request;
    setPending(action); setTrySourceLesson(false); setShowLocal(false);
    setDraft("");
    setLesson(undefined);
    setMatch(undefined);
    setVerification(undefined);
    setError(null);
    try {
      const base = { id: twin.id, revision: twin.revision, question };
      if (generate && provider) {
        const localMemory = !zaloRecipe && !zaloSource ? await forPrivateTurn("twin",question,() => {
          if (abort.current === request) resetAccount();
        }) : undefined;
        if (request.signal.aborted) return;
        const answer = await api<{ draft: string; lesson?: AiTwinLesson; match?: string }>(AI_TWIN_PREVIEW_PATH, {
          method: "POST", timeoutMs: TWIN_REVIEW_AND_PROVIDER_TIMEOUT_MS, signal: request.signal,
          body: JSON.stringify({ ...base, localMemory, key: provider.key, useProvider: true, ...(zaloRecipe ? { zaloRecipe, zaloSource } : {}), ...(action === "grounded" ? { useMemory: true } : {}) }),
        });
        if (!request.signal.aborted) {
          setDraft(answer.draft);
          setLesson(answer.lesson);
          setMatch(answer.match);
        }
      } else {
        const body = JSON.stringify(action === "semantic" && provider ? { ...base, key: provider.key, useProvider: true } : base);
        const answer = await api<{ lesson: AiTwinLesson | null; match?: string; ambiguous?: boolean; verification?: TwinLookupVerification }>(AI_TWIN_LOOKUP_PATH, {
          method: "POST", timeoutMs: action === "semantic" ? TWIN_REVIEW_AND_PROVIDER_TIMEOUT_MS : TWIN_REVIEW_TIMEOUT_MS, signal: request.signal, body,
        });
        if (request.signal.aborted) return;
        setVerification(answer.verification);
        if (!answer.verification) {
          if (answer.ambiguous) { setMatch("ambiguous"); return; }
          setLesson(answer.lesson);
          setShowLocal(action === "lookup" && answer.lesson === null && !zaloRecipe && !zaloSource);
          setTrySourceLesson(action === "lookup" && answer.lesson === null && Boolean(localReferences) && !zaloRecipe && !zaloSource);
          setMatch(answer.match);
        }
      }
    } catch (problem) {
      if (!request.signal.aborted) {
        if (problem instanceof ApiError && problem.body?.error === "twin_review_declined") { setError("review"); return; }
        if (problem instanceof ApiError && problem.body?.error === "twin_source_verifying") {
          setVerification(problem.body.verification === "workspace_changed" || problem.body.verification === "incomplete" ? problem.body.verification : "scanning");
          return;
        }
        setError(problem instanceof ApiError && (problem.body?.error === "twin_preview_changed" || problem.body?.error === "twin_changed") ? "changed" : "retry");
      }
    } finally {
      if (abort.current === request) abort.current = null;
      if (!request.signal.aborted) setPending(null);
    }
  }

  function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run("lookup");
  }

  return (
    <SettingsFoldRow id="ai-twin-preview" panelId={panelId} title={t("settings.aiTwin.preview")} open={open} onToggle={() => {
      setOpen(!open);
      if (open) {
        abort.current?.abort();
        setPending(null);
        setVerification(undefined);
        setQuestion(zaloRecipe ? initialQuestion : "");
        setDraft("");
        setLesson(undefined);
        setError(null);
      }
    }}>
      {open && (
        <form onSubmit={lookup} className="mt-3 flex flex-col gap-2">
          <SettingsField label={t("settings.aiTwin.sampleQuestion")}>
            <textarea readOnly={Boolean(zaloRecipe)} spellCheck={false} dir="auto" className={`${SETTINGS_INPUT} h-auto min-h-20 py-1.5`} rows={3} maxLength={AI_TWIN_QUESTION_MAX}
              value={question} onChange={(event) => { setQuestion(event.target.value); setMatch(undefined); setVerification(undefined); setDraft(""); setLesson(undefined); }} disabled={pending !== null} required />
          </SettingsField>
          {provider && !zaloRecipe && !zaloSource && <p className="text-(length:--sb-detail) text-ink-secondary">{t("localMemory.draft", {provider:provider.name})} {t("localMemory.twinSharing")}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="ui-button ui-button-primary" disabled={editingSource || pending !== null || !question.trim() || error === "changed"}>
              {t(verification && !pending ? "settings.aiTwin.retryLookup" : "settings.aiTwin.lookupLesson")}
            </button>
            {provider && <button type="button" className="ui-button" disabled={editingSource || pending !== null || !question.trim() || error === "changed"}
              onClick={() => void run("generate")}>{t(zaloRecipe ? "zalo.analyze" : "settings.aiTwin.generateDraft")}</button>}
            {provider && <button type="button" className="ui-button" disabled={editingSource || !allowSemantic || pending !== null || !question.trim() || error === "changed"}
              onClick={() => void run("semantic")}>{t("settings.aiTwin.semanticLookup")}</button>}
            {provider && <button type="button" className="ui-button" disabled={editingSource || pending !== null || !question.trim() || error === "changed"}
              onClick={() => void run("grounded")}>{t("settings.aiTwin.groundedDraft")}</button>}
          </div>
          {localReferences && <TwinReferenceAnswer lookupLesson={lesson === null && trySourceLesson} key={JSON.stringify([twin.id, twin.revision, question, pending])} twin={twin} question={question} disabled={!!editingSource || pending !== null} />}
          {provider && zaloRecipe && zaloSource && <p className="text-[12px] text-ink-secondary">{t("zalo.sendSource", { source: zaloSource.source, line: zaloSource.line })}</p>}
          {provider && <p className="text-[12px] text-ink-secondary">{t("settings.aiTwin.memoryDisclosure", { provider: provider.name, model: provider.model })}</p>}
          {provider && !allowSemantic && <p className="text-[12px] text-ink-secondary">{t("settings.aiTwin.semanticNeedsLessons")}</p>}
          {verification && <p role="status" className="text-[13px] text-ink-secondary">{t(verification === "incomplete" ? "settings.aiTwin.incompleteSources" : verification === "workspace_changed" ? "settings.aiTwin.scanChanged" : "settings.aiTwin.lookupVerification")}</p>}
          {pending && !verification && <p role="status" className="text-[12px] text-ink-secondary">{t(pending === "lookup" || pending === "semantic" ? "settings.aiTwin.lookupPending" : "settings.aiTwin.generating")}</p>}
          {match === "ambiguous" && <p role="status">{t("settings.aiTwin.lessonDuplicate")}</p>}
          {lesson === null && !trySourceLesson && <p role="status" className="text-[13px] text-ink-secondary">{t("settings.aiTwin.lessonMissing")}</p>}
          {lesson === null && showLocal && !trySourceLesson && !editingSource && <TwinMemoryMatches question={question}/>}
          {lesson && (
            <div role="status" className="flex flex-col gap-1 text-[13px]">
              <span className="font-medium text-ink">{t(match === "semantic" ? "settings.aiTwin.semanticSource" : "settings.aiTwin.lessonSource")}</span>
              <p dir="auto" className="break-words text-ink-secondary">{lesson.question}</p>
              <p dir="auto" className="whitespace-pre-wrap break-words text-ink-secondary">{lesson.answer}</p>
            </div>
          )}
          {error && (
            <p role="alert" className="text-[12px] text-danger">
              {t(error === "review" ? "settings.aiTwin.reviewDeclined" : error === "changed" ? "settings.aiTwin.previewChanged" : "settings.aiTwin.previewError")}{" "}
              {error === "changed" && <button type="button" className="underline" onClick={() => { setError(null); refresh(); }}>{t("settings.profile.retry")}</button>}
            </p>
          )}
          {draft && (
            <div role="status" className="flex flex-col gap-1 text-[13px]">
              <span className="font-medium text-ink">{t(zaloRecipe ? "zalo.analysis" : "settings.aiTwin.privateDraft")}</span>
              <p dir="auto" className="whitespace-pre-wrap break-words text-ink-secondary">{draft}</p>
            </div>
          )}
        </form>
      )}
    </SettingsFoldRow>
  );
}
