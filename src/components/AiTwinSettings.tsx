import { ActionIcon } from "@/components/ActionIcon";
import { LocalMemory, type MemoryNote } from "./LocalMemory";
import { deleteWithTwinSources, MemoryUnavailable } from "@/lib/local-memory";
import { track } from "@/lib/analytics";
import { AiTwinRoutineAssignments } from "./AiTwinRoutineAssignments";
import { AiTwinPairing, updateTwinPairingPanel, type TwinPairingPanelState } from "./AiTwinPairing";
import { AiTwinZaloOwnerStyle } from "./AiTwinZaloOwnerStyle";
import { useEffect, useReducer, useRef, useState, type FormEvent } from "react";
import { AI_TWIN_NAME_MAX, AI_TWIN_PATH, AI_TWIN_STYLE_MAX, type AiTwinLearningExample, type AiTwinView } from "../../shared/ai-twin";
import { t } from "@/lib/i18n";
import { randomUuid } from "@/lib/random-uuid";
import { api, ApiError } from "@/state/api";
import { TWIN_REVIEW_TIMEOUT_MS } from "@/lib/ai-twin-deadlines";
import { TwinSuggestions } from "./TwinSuggestions";
import { AiTwinControls } from "./AiTwinControls";
import { AiTwinLessons, type ManualLessonDraft } from "./AiTwinLessons";
import { AiTwinPreview, type PreviewInput } from "./AiTwinPreview";
import { ConfirmDialog } from "./ConfirmDialog";
import { Card, SETTINGS_INPUT, SettingsField } from "./SettingsPrimitives";

type ProfileState = { view: AiTwinView | null; lessonKey: string };
type ProfileRead = { view: AiTwinView | null; expected?: AiTwinView };
function applyProfile(previous: ProfileState, read: ProfileRead): ProfileState {
  if (read.expected && previous.view !== read.expected) return previous;
  const ids = new Set(read.view?.lessons?.map(lesson => lesson.id));
  const onlyAdded = read.expected && read.expected.twin?.id === read.view?.twin?.id &&
    (read.expected.lessons ?? []).every(lesson => ids.has(lesson.id));
  return { view: read.view, lessonKey: onlyAdded ? previous.lessonKey : [...ids].join(",") };
}

export function AiTwinSettings({ localWorkspace }: { localWorkspace: boolean }) {
  useEffect(() => { track("ai_twin_opened"); }, []);
  const [{ view, lessonKey: visibleLessons }, dispatchView] = useReducer(applyProfile, { view: null, lessonKey: "" });
  const setView = (next: AiTwinView | null) => dispatchView({ view: next });
  const lastView = useRef(view);
  const pickingFile = useRef(false);
  const localOwner = useRef<string|undefined>(undefined);
  const note = useRef<MemoryNote | undefined>(undefined);
  const manualDraft = useRef<ManualLessonDraft | undefined>(undefined);
  const previewInput = useRef<PreviewInput | undefined>(undefined);
  const [accountGeneration, switchAccount] = useState(0);
  const writingSource = useRef(false);
  const [sourceEditing,setSourceEditing] = useState(false);
  const [cleanupRevision,recheckCleanup] = useState(0);
  function onPickerChange(open:boolean) {
    if (open) pickingFile.current=true;
    else window.setTimeout(()=>{pickingFile.current=false;},250);
  }
  lastView.current = view;
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [learningRefresh, setLearningRefresh] = useState(0);
  const [profileRetry, setProfileRetry] = useState(0);
  const [profileScanPaused, setProfileScanPaused] = useState(false);
  const savedChecks = useRef({ attempts: 0, retry: 0, twin: "" });
  const [example, setExample] = useState<AiTwinLearningExample | null>(null);
  const [sourceUnavailable, setSourceUnavailable] = useState<string | null>(null);
  const [lessonPending, setLessonPending] = useState(false);
  const sourceNotice = useRef<HTMLParagraphElement>(null);
  const reviewSerial = useRef(0);
  const [retrying, setRetrying] = useState(false);
  const [draft, setDraft] = useState<{ version: string; name: string; style: string } | null>(null);
  const [pairing, setPairing] = useState<{ version: string; panel: TwinPairingPanelState }>();
  const [deleteVersion, setDeleteVersion] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"load" | "save" | "conflict" | "migration" | "sensitive" | "review" | "storage" | null>(null);
  const requestKey = useRef<string | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const alive = useRef(false);
  const backgroundRead = useRef(false);
  const authority = useRef(0);
  const profileWrite = useRef<Promise<AiTwinView> | null>(null);
  const generation = authority.current;
  const reviewGeneration = reviewSerial.current;
  const current = () => alive.current && authority.current === generation;
  const accept = (next: AiTwinView) => {
    if (!current()) return;
    if (next.statusOnly) {
      setView(null);
      setLoadAttempt(attempt => attempt + 1);
    } else setView(next);
  };
  const twin = view?.twin;
  const [memoryRevision,refreshPreview] = useState(0);
  const version = view && (twin ? `profile:${twin.id}:${twin.revision}` : `creation:${view.creationEpoch}`);
  const pairingVersion = twin && !twin.paused ? version : null;
  const noteOwner = twin ? "profile:"+twin.id : version;
  const draftVersion = draft?.version;
  const activeDraft = draftVersion === version ? draft : null;
  const confirming = deleteVersion !== null && deleteVersion === version;
  const automaticLearning = Boolean(view?.canEnableAllPersonal && view.controls?.allPersonal);
  const reviewableExample = example && twin && !twin.paused && (automaticLearning || view?.controls?.sourceIds.includes(example.thread)) ? example : null;

  useEffect(() => { if (sourceUnavailable) sourceNotice.current?.focus(); }, [sourceUnavailable]);

  useEffect(() => { if (!reviewableExample) setExample(null); }, [reviewableExample]);

  useEffect(() => {
    alive.current = true;
    const abort = new AbortController();
    const refreshAuthority = () => {
      authority.current++;
      abort.abort();
      setView(null);
      setExample(null);
      setSourceUnavailable(null);
      setLessonPending(false);
      setPending(false);
      if (document.visibilityState === "hidden") return;
      backgroundRead.current = true;
      setLoadAttempt(attempt => attempt + 1);
    };
    function onFocus() {
      // A native file dialog can return focus before the input receives its change event.
      if ((!pickingFile.current && !writingSource.current && !window.ogb?.isReturningFromTwinReview?.()) || !lastView.current || document.visibilityState === "hidden") return refreshAuthority();
      const before = lastView.current;
      void api<AiTwinView>(AI_TWIN_PATH, { signal: abort.signal, timeoutMs: TWIN_REVIEW_TIMEOUT_MS, background: true }).then(fresh => {
        if (!abort.signal.aborted && lastView.current === before && JSON.stringify(before) !== JSON.stringify(fresh)) refreshAuthority();
      }, () => { if (!abort.signal.aborted) refreshAuthority(); });
    }
    const offAccount = window.ogb?.personalAccount?.onChange?.(() => {
      // The workspace may have the same profile revision under the next account.
      note.current = undefined;
      manualDraft.current = undefined;
      previewInput.current = undefined;
      localOwner.current = undefined;
      requestKey.current = null;
      reviewSerial.current++;
      setDraft(null);
      setDeleteVersion(null);
      setPairing(undefined);
      setError(null);
      switchAccount(n=>n+1);
      refreshAuthority();
    });
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", refreshAuthority);
    async function loadProfile() {
      await profileWrite.current?.catch(() => undefined);
      if (abort.signal.aborted) return;
      try {
        const result = await api<AiTwinView>(AI_TWIN_PATH, { signal: abort.signal, timeoutMs: TWIN_REVIEW_TIMEOUT_MS, background: backgroundRead.current });
        if (abort.signal.aborted) return;
        setView(result);
        setError(null);
      } catch (reason) {
        if (abort.signal.aborted) return;
        const unavailable = reason instanceof ApiError && reason.status === 404;
        if (unavailable) setPairing(undefined);
        setError(unavailable ? null : "load");
      } finally {
        if (!abort.signal.aborted) setRetrying(false);
      }
    }
    void loadProfile();
    return () => {
      alive.current = false;
      offAccount?.();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", refreshAuthority);
      abort.abort();
    };
  }, [loadAttempt]);

  useEffect(() => {
    if (!version) return;
    if (draftVersion && draftVersion !== version) {
      setDraft(null);
      requestKey.current = null;
    }
    if (deleteVersion && deleteVersion !== version) setDeleteVersion(null);
  }, [version, draftVersion, deleteVersion]);

  useEffect(() => {
    if (view && pairing && pairing.version !== pairingVersion) setPairing(undefined);
  }, [view, pairing, pairingVersion]);

  const editing = activeDraft !== null;
  useEffect(() => { if (editing) nameInput.current?.focus(); }, [editing]);

  useEffect(() => {
    const checks = savedChecks.current;
    if (!view?.savedVerification || checks.twin !== twin?.id) {
      checks.attempts = 0;
      checks.twin = twin?.id ?? "";
      setProfileScanPaused(false);
    }
    if (!view?.savedVerification || pending || lessonPending || editing || confirming || document.visibilityState === "hidden") return;
    const manual = checks.retry !== profileRetry;
    if (!manual && (view.savedVerification !== "scanning" || profileScanPaused)) return;
    if (!manual && checks.attempts >= 8) { setProfileScanPaused(true); return; }
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      if (manual) { checks.retry = profileRetry; checks.attempts = 0; }
      checks.attempts++;
      try {
        const next = await api<AiTwinView>(AI_TWIN_PATH, { signal: abort.signal, timeoutMs: TWIN_REVIEW_TIMEOUT_MS, background: true });
        if (!abort.signal.aborted) dispatchView({ view: next, expected: view });
      } catch (reason) {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) {
          dispatchView({ view: null, expected: view });
          setError(reason.status === 404 ? null : "load");
        } else setProfileScanPaused(true);
      }
    }, manual ? 0 : 500);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [view, twin?.id, pending, lessonPending, editing, confirming, profileRetry, profileScanPaused]);

  async function reload() {
    try {
      const result = await api<AiTwinView>(AI_TWIN_PATH, { timeoutMs: TWIN_REVIEW_TIMEOUT_MS });
      if (current()) { setView(result); setError(null); }
    } catch {
      if (current()) setError("load");
    }
  }

  function begin() {
    if (!version) return;
    setDraft({ version, name: twin?.name ?? "", style: twin?.style ?? "" });
    setError(null);
  }

  function closeDraft() {
    setDraft(null);
    requestKey.current = null;
  }

  async function write(method: string, body: object) {
    if (!current() || pending || profileWrite.current) return;
    setPending(true);
    setError(null);
    const send = () => {
      if (!current()) throw Error("changed");
      return api<AiTwinView>(AI_TWIN_PATH, { method, body: JSON.stringify(body), timeoutMs: method === "POST" || (method === "PATCH" && "name" in body) ? TWIN_REVIEW_TIMEOUT_MS : 8_000 });
    };
    const request = (method==="DELETE" ? deleteWithTwinSources(localOwner.current,send,async () => {
      const latest = await api<AiTwinView>(AI_TWIN_PATH, { cache: "no-store", timeoutMs: TWIN_REVIEW_TIMEOUT_MS });
      if (!current() || !twin || latest.twin?.id !== twin.id || latest.twin.revision !== twin.revision) {
        throw new ApiError("twin_changed",409,{error:"twin_changed"});
      }
    }) : send())
      .finally(() => { profileWrite.current = null; });
    profileWrite.current = request;
    try {
      const result = await request;
      if (!current()) return;
      accept(result);
      if (!result.twin) setExample(null);
      closeDraft();
      setDeleteVersion(null);
    } catch (reason) {
      if (!current()) return;
      if (method==="DELETE") recheckCleanup(n=>n+1);
      if (reason instanceof ApiError && reason.body?.error === "twin_changed") {
        setError("conflict");
        const fresh = await api<AiTwinView>(AI_TWIN_PATH, { timeoutMs: TWIN_REVIEW_TIMEOUT_MS }).catch(() => null);
        if (current() && fresh) {
          setView(fresh);
          closeDraft();
          setDeleteVersion(null);
        }
      } else if (reason instanceof ApiError && reason.body?.error === "twin_review_declined") {
        setError("review");
      } else if (reason instanceof ApiError && reason.body?.error === "twin_alias_migration_required") {
        setError("migration");
      } else if (reason instanceof ApiError && reason.body?.error === "twin_lesson_sensitive") {
        setError("sensitive");
      } else if (reason instanceof MemoryUnavailable) {
        setError("storage");
      } else {
        setError("save");
      }
    } finally {
      if (current()) setPending(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current() || !view || !activeDraft?.name.trim() || sourceEditing || pending) return;
    const { name, style } = activeDraft;
    if (twin) {
      void write("PATCH", { id: twin.id, revision: twin.revision, name, style, paused: twin.paused });
    } else {
      requestKey.current ??= randomUuid();
      void write("POST", { name, creationEpoch: view.creationEpoch, creationId: requestKey.current, createConsent: true });
    }
  }

  if (!view && error !== "load") return null;
  const writeError = error === "review" ? t("settings.aiTwin.reviewDeclined") : error === "sensitive" ? t("settings.aiTwin.lessonSensitive") : error === "conflict" ? t("settings.aiTwin.conflict") :
    error === "save" ? t("settings.aiTwin.saveError") : error === "storage" ? t("localMemory.unavailable") :
    error === "migration" ? t("settings.aiTwin.migrationRequired") : null;
  return (
    <Card title={t("settings.aiTwin.title")} subtitle={t("settings.aiTwin.subtitle")}>
      {localWorkspace && <p className="text-sm text-ink-secondary">{t("localMemory.workspace")}</p>}
      {activeDraft ? (
        <form onSubmit={save} className="flex flex-col gap-3">
          <SettingsField label={t("settings.aiTwin.name")}>
            <input ref={nameInput} dir="auto" className={SETTINGS_INPUT} name="twin-name" value={activeDraft.name} maxLength={AI_TWIN_NAME_MAX}
              onChange={(event) => { setDraft({ ...activeDraft, name: event.target.value }); requestKey.current = null; }} required disabled={pending} />
          </SettingsField>
          {twin && (
            <SettingsField label={t("settings.aiTwin.style")}>
              <textarea dir="auto" className={`${SETTINGS_INPUT} h-auto min-h-20 py-1.5`} rows={3} maxLength={AI_TWIN_STYLE_MAX}
                value={activeDraft.style} onChange={(event) => setDraft({ ...activeDraft, style: event.target.value })} disabled={pending} />
            </SettingsField>
          )}
          {twin && <TwinSuggestions key={version} value={activeDraft.style} limit={AI_TWIN_STYLE_MAX} disabled={pending}
            onChange={style => setDraft({ ...activeDraft, style })} />}
          {!sourceEditing && <div className="flex flex-wrap gap-2">
            <button type="submit" className="ui-button ui-button-primary" disabled={!activeDraft.name.trim() || pending}>
              {t(twin ? "common.save" : "settings.aiTwin.create")}
            </button>
            <button type="button" className="ui-button" disabled={pending || sourceEditing} onClick={() => { closeDraft(); setError(null); }}>
              {t("common.cancel")}
            </button>
          </div>}
          <LocalMemory expanded note={note} profile={noteOwner} ownerRef={localOwner} editingRef={writingSource} onEditingChange={setSourceEditing} onPickerChange={onPickerChange} paused={twin?.paused}/>
        </form>
      ) : twin ? (
        <>
          <div className="min-w-0 text-[13px] text-ink" dir="auto">
            <span className="break-words font-medium">{twin.name}</span>
            {twin.paused && <span className="ms-2 text-ink-secondary">{t("settings.aiTwin.paused")}</span>}
          </div>
          {twin.style && <p dir="auto" className="whitespace-pre-wrap break-words text-[13px] text-ink-secondary">{twin.style}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ui-button" disabled={pending || lessonPending || sourceEditing} onClick={begin} title={t("settings.aiTwin.edit")}><ActionIcon label={t("settings.aiTwin.edit")} name="Pencil" /></button>
            <button type="button" className="ui-button" disabled={pending || lessonPending || (sourceEditing && !twin.paused)} onClick={() => void write("PATCH", {
              id: twin.id, revision: twin.revision, ...(twin.paused && { name: twin.name, style: twin.style }), paused: !twin.paused,
            })}>{t(twin.paused ? "settings.aiTwin.resume" : "settings.aiTwin.pause")}</button>
            <button type="button" className="ui-button" disabled={pending || lessonPending || sourceEditing} onClick={() => { setError(null); setDeleteVersion(version); }}>
              {t("settings.aiTwin.delete")}
            </button>
          </div>
          {pairingVersion && <AiTwinPairing
            key={pairingVersion}
            state={pairing?.version === pairingVersion ? pairing.panel : undefined}
            onChange={update => {
              const completing = typeof update !== "function";
              if (!alive.current || (!completing && !current())) return;
              setPairing(previous => {
                if (completing && previous?.version !== pairingVersion) return previous;
                const panel = previous?.version === pairingVersion ? previous.panel : {};
                const next = updateTwinPairingPanel(panel, update);
                return next === panel ? previous : { version: pairingVersion, panel: next };
              });
            }}
          />}
          {sourceUnavailable === twin.id && <p ref={sourceNotice} role="alert" tabIndex={-1} className="text-[12px] text-danger">{t("settings.aiTwin.sourceReviewNeeded")}</p>}
          {view?.savedVerification && <div>
            <p role="status" className="text-[13px] text-ink-secondary">{t(profileScanPaused ? "settings.aiTwin.scanPaused" :
              view.savedVerification === "workspace_changed" ? "settings.aiTwin.scanChanged" : "settings.aiTwin.limitedLessonView")}</p>
            {(profileScanPaused || view.savedVerification !== "scanning") && <button type="button" className="ui-button"
              disabled={pending || lessonPending || editing || confirming}
              onClick={() => { setProfileScanPaused(false); setProfileRetry(value => value + 1); }}>{t("settings.aiTwin.continueScanning")}</button>}
          </div>}
          <AiTwinLessons manualDraft={manualDraft} key={"lessons:" + accountGeneration + ":" + twin.id + ":" + visibleLessons} twin={twin} lessons={view?.lessons ?? []} unavailable={view?.unavailableLessonIds} allowedSources={automaticLearning ? undefined : view?.controls?.sourceIds} onSourceUnavailable={() => { if (current() && reviewSerial.current === reviewGeneration) setSourceUnavailable(twin.id); }} onPendingChange={value => { if (current()) setLessonPending(value); }}
            changed={accept} refresh={() => { if (!current()) return; if (reviewSerial.current === reviewGeneration) { reviewSerial.current++; setExample(null); } setLearningRefresh(value => value + 1); void reload(); }}
            refreshLearning={() => { if (!current()) return; if (reviewSerial.current === reviewGeneration) { reviewSerial.current++; setExample(null); } setLearningRefresh(value => value + 1); }} example={reviewableExample} />
          {view && <AiTwinControls key={"controls:" + twin.id + ":" + visibleLessons} view={view} reviewDisabled={lessonPending} changed={next => { if (current()) { setSourceUnavailable(null); accept(next); } }}
            refresh={() => void reload()} learningRefresh={learningRefresh} reviewExample={(entry) => { setSourceUnavailable(null); reviewSerial.current++; setExample({ ...entry }); }} />}
          {view?.canEnablePhone && <AiTwinRoutineAssignments key={"routines:"+twin.id+":"+twin.revision} twin={twin} />}
          {view?.canReviewOwnerStyle && <AiTwinZaloOwnerStyle twin={twin} refresh={() => void reload()} />}
          {!twin.paused && <AiTwinPreview editingSource={sourceEditing} userInput={previewInput} key={"preview:" + accountGeneration + ":" + memoryRevision + ":" + twin.id + ":" + twin.revision + ":" + (view?.preview?.key ?? "") + ":" + visibleLessons}
            twin={twin} localReferences={view?.desktopForwardOnly && view.canReviewOwnerStyle} provider={view?.preview} allowSemantic={view?.lessons?.some((lesson) => lesson.allowProvider) === true} refresh={() => void reload()} />}
          <ConfirmDialog open={confirming} title={t("settings.aiTwin.delete")} body={<>
            {t("settings.aiTwin.deleteBody")} {t("localMemory.delete")}
            {writeError && <span role="alert" className="mt-2 block text-danger">{writeError}</span>}
          </>}
            confirmLabel={t("settings.aiTwin.delete")} pending={pending} returnFocusRef={createButton}
            onCancel={() => { if (!pending) { setDeleteVersion(null); setError(null); } }}
            onConfirm={() => { if (confirming) void write("DELETE", { id: twin.id, revision: twin.revision }); }} />
        </>
      ) : view ? (
        <div><button ref={createButton} disabled={sourceEditing} type="button" className="ui-button ui-button-primary" onClick={begin}>
          {t("settings.aiTwin.create")}
        </button></div>
      ) : null}
      {view && !activeDraft && <LocalMemory key={(twin?.id??"")+":"+cleanupRevision} note={note} profile={noteOwner} ownerRef={localOwner} editingRef={writingSource} onEditingChange={setSourceEditing} onPickerChange={onPickerChange} paused={twin?.paused} onChange={()=>refreshPreview(n=>n+1)}/>}
      {pending && <p role="status" className="text-[12px] text-ink-secondary">{t("settings.aiTwin.saving")}</p>}
      {error === "load" && (
        <div aria-busy={retrying} className="flex flex-col items-start gap-2">
          <p role="alert" className="text-[12px] text-danger">{t("settings.aiTwin.loadError")}</p>
          <button type="button" className="ui-button" disabled={retrying} onClick={() => {
            setRetrying(true);
            backgroundRead.current = false;
            setLoadAttempt((attempt) => attempt + 1);
          }}>{t("common.tryAgain")}</button>
        </div>
      )}
      {writeError && !confirming && <p role="alert" className="text-[12px] text-danger">{writeError}</p>}
    </Card>
  );
}
