import { useEffect, useId, useRef, useState } from "react";
import {
  AI_TWIN_ALL_PERSONAL_PATH, AI_TWIN_DELEGATION_PATH, AI_TWIN_LEARNING_PATH, AI_TWIN_PHONE_PATH, type AiTwinLearningExample, type AiTwinLearningView, type AiTwinView,
} from "../../shared/ai-twin";
import { TWIN_REVIEW_TIMEOUT_MS } from "@/lib/ai-twin-deadlines";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { Select } from "./Select";
import { SettingsField, SettingsFoldRow } from "./SettingsPrimitives";

const discoveryMessages = {
  scanning: "settings.aiTwin.personalScanning",
  too_large: "settings.aiTwin.personalTooLarge",
  workspace_changed: "settings.aiTwin.scanChanged",
  source_changed: "settings.aiTwin.sourceChanged",
} as const;

export function AiTwinControls({ view, changed, refresh, reviewExample, learningRefresh = 0, reviewDisabled = false }: {
  view: AiTwinView;
  changed: (view: AiTwinView) => void;
  refresh: () => void;
  reviewExample: (example: AiTwinLearningExample) => void;
  learningRefresh?: number;
  reviewDisabled?: boolean;
}) {
  const panelId = useId();
  const { twin, controls, lessons, canEnablePhone } = view;
  const [open, setOpen] = useState(false);
  const [scopes, setScopes] = useState<AiTwinLearningView | null>(null);
  const [loading, setLoading] = useState(false);
  const [resultsHeight, setResultsHeight] = useState(0);
  const results = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [readError, setReadError] = useState<"cancelled" | "failed" | null>(null);
  const [scanPaused, setScanPaused] = useState(false);
  const scanDeadline = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [room, setRoom] = useState("");
  const [lesson, setLesson] = useState("");
  const [source, setSource] = useState("");

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    if (results.current) setResultsHeight(results.current.getBoundingClientRect().height);
    setLoading(true);
    setReadError(null);
    void api<AiTwinLearningView>(AI_TWIN_LEARNING_PATH, { signal: abort.signal, timeoutMs: TWIN_REVIEW_TIMEOUT_MS })
      .then((result) => { if (!abort.signal.aborted) { setScopes(result); setLoading(false); } })
      .catch(problem => {
        if (abort.signal.aborted) return;
        setScopes(previous => previous ? { ...previous, style: undefined, examples: [], conflictingQuestions: undefined, incompleteSources: undefined } : null);
        setReadError(problem instanceof ApiError && problem.body?.error === "twin_review_declined" ? "cancelled" : "failed");
        setLoading(false);
      });
    return () => abort.abort();
  }, [open, twin?.revision, attempt, learningRefresh]);

  useEffect(() => {
    if (!open || scopes?.personalDiscovery !== "scanning") {
      scanDeadline.current = 0;
      setScanPaused(false);
      return;
    }
    // A desktop scan can open an owner review. Only continue it on demand.
    if (canEnablePhone) { setScanPaused(true); return; }
    if (error || readError || scanPaused) return;
    if (!scanDeadline.current) scanDeadline.current = Date.now() + 45_000;
    const timer = window.setTimeout(() => {
      if (Date.now() >= scanDeadline.current) setScanPaused(true);
      else setAttempt(value => value + 1);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [open, scopes, error, readError, scanPaused, canEnablePhone]);

  if (!twin || !controls) return null;
  const roomLabels = new Map((scopes?.rooms ?? []).map((entry) => [entry.id, entry.label]));
  const sourceLabels = new Map((scopes?.conversations ?? []).map((entry) => [entry.id, entry.label]));
  const manual = lessons?.filter(entry => entry.origin === "manual");
  const lessonLabels = new Map((lessons ?? []).map((entry) => [entry.id, entry.question]));

  async function patch(path: string, body: object) {
    if (!twin || pending || reviewDisabled) return;
    setPending(true);
    setError(false);
    try {
      changed(await api<AiTwinView>(path, {
        method: "PATCH", timeoutMs: "enabled" in body && body.enabled ? TWIN_REVIEW_TIMEOUT_MS : 8_000, body: JSON.stringify({ id: twin.id, revision: twin.revision, ...body }),
      }));
      setScopes(null);
    } catch (problem) {
      if (problem instanceof ApiError && problem.body?.error === "twin_review_declined") return;
      setError(true);
      if (problem instanceof ApiError && problem.status === 409) refresh();
    } finally {
      setPending(false);
    }
  }

  const readySource = sourceLabels.has(source) && !controls.sourceIds.includes(source);
  const readyRoom = roomLabels.has(room) && lessonLabels.has(lesson)
    && !controls.delegations.some((grant) => grant.room === room && grant.lesson === lesson);
  const grantedLesson = manual?.find((entry) => entry.id === lesson);

  return <SettingsFoldRow id="ai-twin-controls" panelId={panelId} title={t("settings.aiTwin.controls")}
    open={open} onToggle={() => { setOpen(!open); setScopes(null); setError(false); }}>
    {open && <div className="mt-3 flex flex-col gap-4">
      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-medium">{t("settings.aiTwin.learning")}</h3>
        <p className="text-[12px] text-ink-secondary">{t(view.desktopForwardOnly ? "settings.aiTwin.selectedHistoryDisclosure" : "settings.aiTwin.learningDisclosure")}</p>
        <p className="text-[12px] text-ink-secondary">{t(view.desktopForwardOnly ? "settings.aiTwin.desktopAutomaticDisclosure" : view.canEnableAllPersonal ? "settings.aiTwin.allPersonalDisclosure" : "settings.aiTwin.allPersonalUnavailable")}</p>
        <div><button type="button" className="ui-button" disabled={pending || (!controls.allPersonal && !view.canEnableAllPersonal)}
          onClick={() => void patch(AI_TWIN_ALL_PERSONAL_PATH, { enabled: !controls.allPersonal })}>
          {t(controls.allPersonal ? "settings.aiTwin.disableAllPersonal" : view.desktopForwardOnly ? "settings.aiTwin.enableDesktopAutomatic" : "settings.aiTwin.enableAllPersonal")}
        </button></div>
        {controls.allPersonal && <p className="text-[12px] text-ink-secondary">{t("settings.aiTwin.allPersonalOverlap")}</p>}
        <SettingsField label={t("settings.aiTwin.conversation")}>
          <Select value={source} onChange={(event) => setSource(event.target.value)} disabled={!scopes || pending || reviewDisabled}>
            <option value="">{t("settings.aiTwin.chooseConversation")}</option>
            {scopes?.conversations.filter(({ id }) => !controls.sourceIds.includes(id)).map((entry) =>
              <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </Select>
        </SettingsField>
        <div><button type="button" className="ui-button" disabled={!readySource || pending || reviewDisabled}
          onClick={() => { void patch(AI_TWIN_LEARNING_PATH, { thread: source, enabled: true }); setSource(""); }}>
          {t("settings.aiTwin.allowLearning")}
        </button></div>
        {controls.sourceIds.map((id) => <div key={id} className="flex flex-wrap items-center gap-2 text-[13px]">
          <span>{sourceLabels.get(id) ?? `${t("settings.aiTwin.unavailableSource")} (${id})`}</span>
          <button type="button" className="ui-button" disabled={pending || reviewDisabled || controls.allPersonal}
            onClick={() => void patch(AI_TWIN_LEARNING_PATH, { thread: id, enabled: false })}>{t("settings.aiTwin.removeSource")}</button>
        </div>)}
        {scopes?.style && <p className="text-[12px] text-ink-secondary">{t("settings.aiTwin.observedStyle", {
          samples: scopes.style.samples, words: scopes.style.typicalWords,
        })}</p>}
        {loading ? <><span role="status" className="sr-only">{t("settings.aiTwin.loadingSources")}</span><div aria-hidden="true" style={{ height: resultsHeight }} /></> : <div ref={results}>
        {readError && <p role={readError==="cancelled" ? "status" : "alert"} className="text-[13px]">
          {t(readError==="cancelled" ? "approval.status.cancelled" : "settings.aiTwin.loadError")}{" "}
          <button type="button" className="underline" onClick={() => setAttempt(value=>value+1)}>{t("common.tryAgain")}</button>
        </p>}
        {!readError && scopes?.personalDiscovery && <p role="status" className="text-[13px]">
          {t(discoveryMessages[scopes.personalDiscovery])}
        </p>}
        {(scopes?.personalDiscovery === "scanning" || scopes?.personalDiscovery === "workspace_changed" || scopes?.personalDiscovery === "source_changed") && !loading && !readError && <button type="button" className="ui-button" onClick={() => {
          scanDeadline.current = Date.now() + 45_000;
          setScanPaused(false);
          setAttempt(value => value + 1);
        }}>{t("settings.aiTwin.continueScanning")}</button>}
        {!!scopes?.incompleteSources?.length && <div role="status" className="text-[13px]">
          <p>{t("settings.aiTwin.incompleteSources")}</p>
          <ul className="list-disc ps-5">{scopes.incompleteSources.map(id => <li key={id}>{sourceLabels.get(id) ?? id}</li>)}</ul>
        </div>}
        {!!scopes?.conflictingQuestions?.length && <div role="status" className="text-[13px]">
          <p>{t("settings.aiTwin.conflictingQuestions")}</p>
          <ul className="list-disc ps-5">{scopes.conflictingQuestions.map((question) => <li key={question}><span dir="auto" className="break-words">{question}</span></li>)}</ul>
        </div>}
        {scopes?.examples.map((example) => <div key={example.thread + ":" + example.message} className="text-[13px]">
          <div className="text-ink-secondary">{sourceLabels.get(example.thread)}</div>
          {example.question && <p dir="auto" className="break-words font-medium text-ink">{example.question}</p>}
          <p dir="auto" className="whitespace-pre-wrap break-words">{example.text}</p>
          <button type="button" className="ui-button" disabled={pending || !scopes || reviewDisabled}
            onClick={() => { if (!reviewDisabled) reviewExample(example); }}>{t("settings.aiTwin.reviewExample")}</button>
        </div>)}
        </div>}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-medium">{t("settings.aiTwin.delegation")}</h3>
        <p className="text-[12px] text-ink-secondary">
          {t("settings.aiTwin.delegationDisclosure").split(/(@AI Twin)/).map((part, index) =>
            part === "@AI Twin" ? <bdi key={index} dir="ltr" className="whitespace-nowrap">{part}</bdi> : part)}
        </p>
        <SettingsField label={t("settings.aiTwin.room")}>
          <Select value={room} onChange={(event) => setRoom(event.target.value)} disabled={!scopes || pending || reviewDisabled}>
            <option value="">{t("settings.aiTwin.chooseRoom")}</option>
            {scopes?.rooms.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </Select>
        </SettingsField>
        <SettingsField label={t("settings.aiTwin.lessonQuestion")}>
          <Select value={lesson} onChange={(event) => setLesson(event.target.value)} disabled={pending || reviewDisabled}>
            <option value="">{t("settings.aiTwin.chooseLesson")}</option>
            {manual?.map((entry) => <option key={entry.id} value={entry.id}>{entry.question}</option>)}
          </Select>
        </SettingsField>
        {grantedLesson && <p dir="auto" className="whitespace-pre-wrap break-words text-[13px]">{grantedLesson.answer}</p>}
        <div><button type="button" className="ui-button" disabled={!readyRoom || pending || reviewDisabled}
          onClick={() => void patch(AI_TWIN_DELEGATION_PATH, { room, lesson, enabled: true })}>{t("settings.aiTwin.allowRoom")}</button></div>
        {controls.delegations.map((grant) => <div key={grant.room + ":" + grant.lesson} className="flex flex-wrap items-center gap-2 text-[13px]">
          <span>{roomLabels.get(grant.room) ?? `${t("settings.aiTwin.unavailableSource")} (${grant.room})`} · {lessonLabels.get(grant.lesson) ?? grant.lesson}</span>
          <button type="button" className="ui-button" disabled={pending || reviewDisabled}
            onClick={() => void patch(AI_TWIN_DELEGATION_PATH, { ...grant, enabled: false })}>{t("settings.aiTwin.removeGrant")}</button>
        </div>)}
      </section>
      {canEnablePhone && <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-medium">{t("settings.aiTwin.phone")}</h3>
        <p className="text-[12px] text-ink-secondary">{t("settings.aiTwin.phoneDisclosure")}</p>
        <div><button type="button" className="ui-button" disabled={pending || reviewDisabled}
          onClick={() => void patch(AI_TWIN_PHONE_PATH, { enabled: !controls.phone })}>
          {t(controls.phone ? "settings.aiTwin.disablePhone" : "settings.aiTwin.enablePhone")}
        </button></div>
      </section>}
      {error && <p role="alert" className="text-[12px] text-danger">{t("settings.aiTwin.saveError")}{" "}
        <button type="button" className="underline" onClick={() => { setError(false); setAttempt((value) => value + 1); }}>
          {t("common.tryAgain")}
        </button>
      </p>}
    </div>}
  </SettingsFoldRow>;
}
