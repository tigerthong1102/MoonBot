import {
  AI_TWIN_LESSON_ANSWER_MAX, AI_TWIN_LESSON_QUESTION_MAX, AI_TWIN_NAME_MAX, AI_TWIN_QUESTION_MAX, AI_TWIN_STYLE_MAX, twinLessonKey,
} from "../../shared/ai-twin";
import { LocalMemory } from "./LocalMemory";
import { TwinMemoryMatches } from "./TwinMemoryMatches";
import { forPrivateTurn, deleteWithTwinSources, memoryOwner, MemoryUnavailable, referencesStillSaved } from "@/lib/local-memory";
import { watchReferencePermission } from "@/lib/browser-reference-permission";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { SETTINGS_INPUT, SettingsGroup } from "./SettingsPrimitives";

type Lesson = {id:string;question:string;answer:string};
type View = {
  version:string; temporary:boolean; allowReferences?:boolean;
  selection:{instanceId:string;model:string};
  twin:null|{id?:string;name:string;style:string;paused:boolean;lessons:Lesson[]};
};
const path = "/api/web/twin";
const twinStatus=()=>api<{version:string;paused:boolean;allowReferences:boolean}>(path+"?status=1",{cache:"no-store"});
const row = "flex flex-wrap items-center gap-2";
const secondary = "ui-button touch:min-h-11!";
const focusCancel=(element:HTMLButtonElement|null)=>{element?.focus();};
const focusConflict=(element:HTMLDivElement|null)=>{element?.focus();};
const primary = secondary+" ui-button-primary";
const input = SETTINGS_INPUT+" touch:min-h-11! touch:text-base!";
const area = input+" h-auto! min-h-20! touch:min-h-20! py-2";
const field = "grid min-w-0 gap-1";

export function BrowserTwin() {
  const owner = useRef<string|undefined>(undefined);
  const [cleanupRevision,recheckCleanup] = useState(0);
  const [view,setView] = useState<View>();
  const [error,setError] = useState("");
  const [sourceEditing,setSourceEditing] = useState(false);
  const [busy,setBusy] = useState(false);
  const [reload,refresh] = useState(0);
  const [editing,edit] = useState(false);
  const [lesson,select] = useState<Lesson>();
  const [lessonEdited,markLessonDirty] = useState(false);
  const [collision,setCollision] = useState<{view:View; latest:Lesson}>();
  const lessonDirty = lessonEdited || !!collision;
  const [formKey,resetLesson] = useState(0);
  const [sample,ask] = useState("");
  const [draft,show] = useState("");
  const [checkingDraft,checkDraft] = useState(false);
  const lessonForm = useRef<HTMLFormElement>(null);
  const [confirm,remove] = useState(false);
  const [forget,forgetId] = useState("");
  const [lookup,find] = useState(false);
  const lookupGeneration = useRef(0);
  useEffect(()=>{
    const invalidate=()=>{lookupGeneration.current++;find(false);checkDraft(true);};
    window.addEventListener("blur",invalidate);
    document.addEventListener("visibilitychange",invalidate);
    return ()=>{
      lookupGeneration.current++;
      window.removeEventListener("blur",invalidate);
      document.removeEventListener("visibilitychange",invalidate);
    };
  },[]);
  useEffect(()=>{
    const abort=new AbortController();
    void api<View>(path,{signal:abort.signal}).then(data=>{
      if(!abort.signal.aborted)setView(data);
    },()=>{if(!abort.signal.aborted)setError(t("settings.aiTwin.loadError"));});
    return ()=>abort.abort();
  },[reload]);
  const version = view?.version;
  // A source save may finish after a lesson editor has opened. Its revision
  // must stay pinned to the answer the owner actually started editing.
  const refreshableVersion = useRef<string | undefined>(undefined);
  useLayoutEffect(()=>{
    refreshableVersion.current = editing || lessonDirty || lesson || busy ? undefined : version;
    return ()=>{ refreshableVersion.current = undefined; };
  },[editing,lessonDirty,lesson,busy,version]);
  useEffect(() => {
    if (version === undefined) return;
    return watchReferencePermission(allowReferences => {
      setView(current => current?.version === version && current.allowReferences !== allowReferences
        ? { ...current, allowReferences } : current);
      setCollision(current=>current ? {...current,view:{...current.view,allowReferences}} : current);
    });
  }, [version]);
  const twin=view?.twin;
  // The memory panel owns its retry alert. A failed write with readable storage
  // still needs the form error until a later write succeeds.
  const clearStorageError=useCallback(()=>{
    setError(current=>current===t("localMemory.unavailable")?"":current);
  },[]);
  useEffect(()=>{
    if (!checkingDraft || !draft) return;
    let active=true;
    const restore=()=>{
      if (document.hidden) return;
      const generation=lookupGeneration.current;
      void twinStatus().then(status=>{
        if (!active || generation!==lookupGeneration.current) return;
        if (status.paused || status.version!==view?.version) show("");
        checkDraft(false);
      }).catch(()=>{ if (active) show(""); });
    };
    window.addEventListener("focus",restore);
    document.addEventListener("visibilitychange",restore);
    if (document.hasFocus()) restore();
    return ()=>{
      active=false;
      window.removeEventListener("focus",restore);
      document.removeEventListener("visibilitychange",restore);
    };
  },[draft,checkingDraft,view?.version]);
  const memoryProps = {
    beforeTwinWrite:async()=>{
      const status=await twinStatus();
      if (status.paused) throw Error("changed");
      if (status.version!==view?.version) {
        const fresh=await api<View>(path,{cache:"no-store"});
        if (!twin?.id || fresh.twin?.id!==twin.id || fresh.twin.paused) throw Error("changed");
        remove(false); forgetId(""); find(false); show("");
        if (version && refreshableVersion.current===version) setView(fresh);
      }
    },
    allowReferences: view?.allowReferences, paused: twin?.paused,
    onEditingChange: setSourceEditing, onUnavailable: clearStorageError,
    onChange: () => { find(false); show(""); clearStorageError(); },
  };
  const matches=lookup ? twin?.lessons.filter(l=>twinLessonKey(l.question)===twinLessonKey(sample)) ?? [] : [];
  async function lookupLesson() {
    if (!view || busy || lessonDirty || sourceEditing) return;
    const generation=++lookupGeneration.current;
    setBusy(true); find(false); show(""); setError("");
    try {
      // Do not send the question, even to check whether the local answer is current.
      const current=await api<View>(path,{cache:"no-store"});
      if (generation!==lookupGeneration.current) return;
      if (!current.twin || current.twin.paused || current.version!==view.version) {
        setView(current); select(undefined); forgetId(""); remove(false);
        if (!current.twin || current.twin.id!==view.twin?.id) ask("");
        setError(t("settings.aiTwin.conflict"));
        return;
      }
      setView(current);
      find(true);
    } catch { setError(t("settings.aiTwin.loadError")); }
    finally { setBusy(false); }
  }
  async function submit(action:string,fields:Record<string,unknown>={}) {
    if(!view||busy||sourceEditing||collision)return;
    setBusy(true);
    setError("");
    find(false);
    show("");
    try {
      const author=action==="preview" && view.allowReferences!==false ? await memoryOwner().catch(()=>undefined) : undefined;
      const excerpts=author ? await forPrivateTurn("twin",sample) : undefined;
      const status=action==="preview" ? await twinStatus() : undefined;
      if (status && (status.paused || status.version!==view.version)) throw new ApiError("twin_changed",409,{error:"twin_changed"});
      const localMemory=status?.allowReferences && excerpts?.length && author &&
        await referencesStillSaved(author,excerpts) && await memoryOwner()===author ? excerpts : undefined;
      const options={method:"POST",body:JSON.stringify({action,version:view.version,localMemory,...fields}),timeoutMs:120000};
      if(action==="preview"){
        const generation=lookupGeneration.current;
        const result=await api<{draft:string}>(path,options);
        checkDraft(generation!==lookupGeneration.current || document.hidden);
        show(result.draft);
      }else{
        const send=()=>api<View>(path,options);
        const next=await (action==="delete" ? deleteWithTwinSources(owner.current,send,async()=>{
          const current=await api<View>(path,{cache:"no-store"});
          if (!current.twin || current.version!==view.version) {
            throw new ApiError("twin_changed",409,{error:"twin_changed"});
          }
        }) : send());
        setView(next);
        edit(false);
        select(undefined);
        markLessonDirty(false);
        resetLesson(n=>n+1);
        remove(false);
        forgetId("");
        if (action!=="lesson" || !twin?.id || next.twin?.id!==twin.id) ask("");
      }
    } catch(e) {
      if(action==="delete") recheckCleanup(n=>n+1);
      const reason=e instanceof ApiError?e.body?.error:null;
      if (reason==="twin_changed" && (action==="lesson" || action==="profile") && twin?.id) {
        const fresh=await api<View>(path,{cache:"no-store"}).catch(()=>undefined);
        const same=fresh?.twin && fresh.twin.id===twin.id;
        const prior=fresh?.twin?.lessons.find(item=>item.id===lesson?.id);
        const unchanged=action==="profile"
          ? fresh?.twin?.name===twin.name && fresh.twin.style===twin.style
          : !lesson || (prior?.question===lesson.question && prior.answer===lesson.answer);
        if (fresh && same && !fresh.twin?.paused) {
          remove(false); forgetId("");
          if (unchanged) setView(fresh);
          else if (action==="lesson" && prior) {
            setCollision({view:fresh,latest:prior});
            return;
          }
        }
      }
      setError(t(reason==="twin_changed"?"settings.aiTwin.conflict":e instanceof MemoryUnavailable?"localMemory.unavailable":
        reason==="sensitive"?"settings.aiTwin.lessonSensitive":
        reason==="duplicate"?"settings.aiTwin.lessonDuplicate":reason==="full"?"settings.aiTwin.lessonFull":
        action==="preview"?"settings.aiTwin.previewError":"settings.aiTwin.saveError"));
    } finally {setBusy(false);}
  }
  function reviewLatestLesson() {
    const form=lessonForm.current;
    if (!form || !lesson || !collision) return;
    const {latest}=collision;
    const question=form.querySelector<HTMLInputElement>("[name=question]")!;
    const answer=form.querySelector<HTMLTextAreaElement>("[name=answer]")!;
    // Merge untouched fields only. The owner still has to save explicitly.
    if (question.value===lesson.question) question.value=latest.question;
    if (answer.value===lesson.answer) answer.value=latest.answer;
    setView(collision.view);
    select(latest);
    setCollision(undefined);
    markLessonDirty(question.value!==latest.question || answer.value!==latest.answer);
    remove(false); forgetId(""); answer.focus();
  }
  return <SettingsGroup block="ai-twin" label={t("settings.aiTwin.title")}>
    <fieldset data-web-twin="" disabled={busy} className="grid min-w-0 gap-3 rounded-xl border border-hairline p-4 text-sm leading-5 [overflow-wrap:anywhere]">
      <p className="text-ink-secondary">{t("settings.aiTwin.subtitle")}</p>
      {view?.temporary && <p>{t("browserNotice.twin")}</p>}
      {!view && !error && <span role="status">…</span>}
      {view && (editing ? <form className="grid gap-3" onSubmit={e=>{
        e.preventDefault();
        const fields=new FormData(e.currentTarget);
        void submit("profile",{name:fields.get("name"),style:fields.get("style")});
      }}>
        <label className={field}>{t("settings.aiTwin.name")}
          <input name="name" className={input} dir="auto" maxLength={AI_TWIN_NAME_MAX} required pattern=".*\S.*" defaultValue={twin?.name??"AI Twin"}/>
        </label>
        <label className={field}>{t("settings.aiTwin.style")}
          <textarea name="style" className={area} dir="auto" maxLength={AI_TWIN_STYLE_MAX} defaultValue={twin?.style}/>
        </label>
        {!sourceEditing && <div className={row}><button className={primary}>{t(twin?"common.save":"settings.aiTwin.create")}</button>
          <button type="button" className={secondary} onClick={()=>{edit(false);setError("");}}>{t("common.cancel")}</button></div>}
        <LocalMemory {...memoryProps} expanded/>
      </form> : !twin ? <button className={primary+" justify-self-start"} disabled={sourceEditing || lessonDirty} onClick={()=>edit(true)}>{t("settings.aiTwin.create")}</button> :
      <>
        <div><strong dir="auto">{twin.name}</strong> · {t(twin.paused?"settings.aiTwin.paused":"settings.aiTwin.private")}
          {twin.style && <p dir="auto" className="mt-1 whitespace-pre-wrap">{twin.style}</p>}</div>
        <div className={row}>
          <button className={secondary} disabled={sourceEditing || lessonDirty} onClick={()=>edit(true)}>{t("settings.aiTwin.edit")}</button>
          <button className={secondary} disabled={sourceEditing || lessonDirty} onClick={()=>void submit("pause",{paused:!twin.paused})}>{t(twin.paused?"settings.aiTwin.resume":"settings.aiTwin.pause")}</button>
        </div>
        {!twin.paused && <>
          <h3 className="border-t border-hairline pt-3 font-medium">{t("settings.aiTwin.preview")}</h3>
          <label className={field}>{t("settings.aiTwin.sampleQuestion")}
            <textarea className={area} maxLength={AI_TWIN_QUESTION_MAX} dir="auto" value={sample} onChange={e=>{ask(e.target.value);find(false);show("");}}/>
          </label>
          {view.allowReferences===false && <p className="text-ink-secondary">{t("localMemory.disabled")}</p>}
          {view.allowReferences!==false && <p className="text-(length:--sb-detail) text-ink-secondary">{t("localMemory.draft", {provider:view.selection.instanceId})} {t("localMemory.twinSharing")}</p>}
          <p className="text-ink-secondary">{t("settings.aiTwin.previewDisclosure",{provider:view.selection.instanceId,model:view.selection.model})}</p>
          <div className={row}>
            <button disabled={sourceEditing || lessonDirty || !sample.trim()} className={secondary} onClick={()=>void lookupLesson()}>{t("settings.aiTwin.lookupLesson")}</button>
            <button disabled={sourceEditing || lessonDirty || !sample.trim()} className={primary} onClick={()=>void submit("preview",{sample,provider:view.selection.instanceId,model:view.selection.model})}>{t("settings.aiTwin.generateDraft")}</button>
          </div>
          {lookup && <div role="status">{t(matches.length>1?"settings.aiTwin.lessonDuplicate":matches.length?"settings.aiTwin.lessonSource":"settings.aiTwin.lessonMissing")}
            {matches.length===1 && <p className="whitespace-pre-wrap" dir="auto">{matches[0].answer}</p>}</div>}
          {lookup && !matches.length && view.allowReferences!==false && <TwinMemoryMatches question={sample}/>}
          {draft && !checkingDraft && <div role="status" className="grid gap-2">
            {t("settings.aiTwin.privateDraft")}<p dir="auto" className="whitespace-pre-wrap">{draft}</p>
            {!lesson && !lessonDirty && !sourceEditing && sample.trim().length<=AI_TWIN_LESSON_QUESTION_MAX &&
              draft.length<=AI_TWIN_LESSON_ANSWER_MAX && !twin.lessons.some(item=>twinLessonKey(item.question)===twinLessonKey(sample)) &&
              <button type="button" className={secondary+" justify-self-start"} onClick={()=>{
                const q=lessonForm.current?.querySelector<HTMLInputElement>("[name=question]");
                const a=lessonForm.current?.querySelector<HTMLTextAreaElement>("[name=answer]");
                if (!q || !a || a.value || q.value) return;
                q.value=sample.trim().replace(/\s+/gu," "); a.value=draft;
                markLessonDirty(true); a.focus();
              }}>{t("settings.aiTwin.addLesson")}</button>}
          </div>}
        </>}
        <h3 className="border-t border-hairline pt-3 font-medium">{t("settings.aiTwin.lessons")} · {twin.lessons.length}</h3>
        {twin.lessons.map(item=><details key={item.id}>
          <summary dir="auto" className="cursor-pointer py-2">{item.question}</summary>
          <p className="mb-2 whitespace-pre-wrap" dir="auto">{item.answer}</p>
          <div className={row}>
            {!twin.paused && <button className={secondary} disabled={lessonDirty} onClick={()=>select(item)}>{t("settings.aiTwin.editLesson")}</button>}
            {forget===item.id ? <>
              <button className={secondary} ref={focusCancel} onClick={()=>forgetId("")}>{t("common.cancel")}</button>
              <button disabled={sourceEditing || lessonDirty} className={secondary+" text-danger!"} onClick={()=>void submit("forget",{id:item.id})}>{t("settings.aiTwin.forgetSelected")}</button>
            </> : <button className={secondary} disabled={lessonDirty} onClick={()=>forgetId(item.id)}>{t("settings.aiTwin.forgetLesson")}</button>}
          </div>
        </details>)}
        {!twin.paused && <form ref={lessonForm} key={(lesson?.id??"new")+":"+formKey} className="grid gap-3"
          onInput={event=>{
            const values=new FormData(event.currentTarget);
            markLessonDirty(values.get("question")!==(lesson?.question??"") || values.get("answer")!==(lesson?.answer??""));
          }} onSubmit={e=>{
          e.preventDefault();
          const fields=new FormData(e.currentTarget);
          void submit("lesson",{id:lesson?.id,question:fields.get("question"),answer:fields.get("answer")});
        }}>
          <label className={field}>{t("settings.aiTwin.lessonQuestion")}
            <input name="question" ref={el=>{if(el && lesson && el.dataset.editing!==lesson.id){el.dataset.editing=lesson.id;el.focus();}}} className={input} dir="auto" maxLength={AI_TWIN_LESSON_QUESTION_MAX} required defaultValue={lesson?.question}/>
          </label>
          <label className={field}>{t("settings.aiTwin.lessonAnswer")}
            <textarea name="answer" className={area} dir="auto" maxLength={AI_TWIN_LESSON_ANSWER_MAX} required defaultValue={lesson?.answer}/>
          </label>
          {collision && <div ref={focusConflict} tabIndex={-1} role="alert" className="grid gap-2 rounded-lg border border-hairline p-3">
            <p>{t("settings.aiTwin.conflict")}</p>
            <strong dir="auto">{collision.latest.question}</strong>
            <span>{t("settings.aiTwin.lessonSource")}</span>
            <p dir="auto" className="whitespace-pre-wrap">{collision.latest.answer}</p>
            <button type="button" disabled={sourceEditing} className={secondary+" justify-self-start"} onClick={reviewLatestLesson}>
              {t("planUsage.refresh")}
            </button>
          </div>}
          <div className={row}><button disabled={sourceEditing || !!collision} className={secondary}>{t("settings.aiTwin.saveLesson")}</button>
            {(lesson || lessonDirty) && <button type="button" className={secondary} onClick={()=>{
              if (collision) { setView(collision.view); setCollision(undefined); remove(false); forgetId(""); }
              select(undefined); markLessonDirty(false); resetLesson(n=>n+1);
            }}>{t("common.cancel")}</button>}</div>
        </form>}
        <LocalMemory {...memoryProps} ownerRef={owner} key={(twin?.id??view.version)+":"+cleanupRevision}/>
        {!confirm ? <button disabled={sourceEditing || lessonDirty} className="settings-quiet min-h-10 justify-self-start text-danger!" onClick={()=>remove(true)}>{t("settings.aiTwin.delete")}</button> :
        <div role="alert" className="grid gap-2 border-t border-hairline pt-3">
          <p>{t("settings.aiTwin.deleteBody")} {t("localMemory.delete")}</p>
          <div className={row}>
            <button className={secondary} ref={focusCancel} onClick={()=>remove(false)}>{t("common.cancel")}</button>
            <button disabled={sourceEditing || lessonDirty} className={secondary+" text-danger!"} onClick={()=>void submit("delete")}>
              {t("settings.aiTwin.delete")}
            </button>
          </div>
        </div>}
      </>)}
      {view && !twin && !editing && <LocalMemory {...memoryProps} ownerRef={owner} key={view.version+":"+cleanupRevision}/>}
      {busy && <span role="status">…</span>}
      {error && <div role="alert" className={row}><span className="text-danger">{error}</span>
        <button disabled={editing || sourceEditing || lessonDirty} className={secondary} onClick={()=>{setView(undefined);remove(false);forgetId("");edit(false);select(undefined);ask("");show("");find(false);setError("");refresh(n=>n+1);}}>{t("planUsage.refresh")}</button>
      </div>}
    </fieldset>
  </SettingsGroup>;
}
