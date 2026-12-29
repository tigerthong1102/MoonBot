import { Paperclip } from "lucide-react";
import {useCallback, useEffect, useId, useRef, useState, type RefObject} from "react";
import {intlLocale, t} from "@/lib/i18n";
import {readMemoryText} from "@/lib/browser-chat-files";
import {addMemory, exportMemoryBundle, mergeMemory, listMemory, memoryOwner, memoryText, memoryTitles, removeMemory} from "@/lib/local-memory";
import {MEMORY_BUNDLE, MEMORY_FILE, MAX_BUNDLE_COUNT, MAX_BUNDLE_BYTES, MAX_EXPORT_TEXT, readMemoryBundle, readMemoryFile} from "../../shared/memory-transfer";
import {hasNoteTitle, memoryScopes, type MemoryExcerpt, type MemoryItem, type MemoryScope} from "../../shared/account-memory";
import {SETTINGS_INPUT} from "./SettingsPrimitives";

// A busy desktop account can report no owner. Only a confirmed change
// (including the explicit account event) should discard an unsaved draft.
const verifiedOwner=()=>memoryOwner(undefined,true).catch(()=>undefined);
const fileTypes=".txt,.md,.markdown,.csv,.json,.docx,.pdf,.xlsx,.xls,.ods,.pptx,.odt";
const button="ui-button max-w-full whitespace-normal! h-auto! touch:min-h-11!";
const detail="text-(length:--sb-detail) text-ink-secondary";
const focusCancel=(element:HTMLButtonElement|null)=>{ element?.focus(); };
const row="flex flex-wrap items-center gap-2";
const scopeName=(scope:MemoryScope) => t(scope==="twin" ? "settings.aiTwin.title" : scope==="ken" ? "localMemory.ken" : "localMemory.personal");
const size = (bytes:number) => {
  const index = bytes>=1e9 ? 3 : bytes>=1e6 ? 2 : bytes>=1000 ? 1 : 0;
  const unit = ["byte", "kilobyte", "megabyte", "gigabyte"][index];
  return new Intl.NumberFormat(intlLocale(), {style:"unit", unit, maximumFractionDigits:2}).format(bytes/1000**index);
};

async function sourceFrom(file:File, scope:MemoryScope, skill:boolean):Promise<MemoryExcerpt | MemoryExcerpt[]> {
  const json=/\.json$/iu.test(file.name) || file.type==="application/json";
  if (json && file.size>MAX_BUNDLE_BYTES) throw Error("size");
  const text=json ? await file.text() : await readMemoryText(file);
  if (json || text.trimStart().startsWith("{")) {
    let record;
    try { record=JSON.parse(text); } catch { /* A regular text reference may contain partial JSON. */ }
    // An approved-lesson backup is not a document or a Skill. Never send its
    // contents to the provider as ordinary context.
    if (record?.version===1 && Array.isArray(record.lessons)) throw Error("format");
    if (String(record?.format).startsWith("startupbot-memory-") || /\.sbmemory\b.*\.json$/iu.test(file.name)) {
      if (record?.format===MEMORY_BUNDLE) return readMemoryBundle(record,scope);
      return readMemoryFile(record,scope);
    }
  }
  return {scope,name:file.name,kind:skill || /^skill\.md$/iu.test(file.name)?"skill":"document",text};
}

export type MemoryNote = { owner:string; profile:string; scope:MemoryScope; text:string; epoch?:string; skill?:boolean };

export function LocalMemory({expanded=false, paused=false, allowReferences=true, onChange, onUnavailable, onPickerChange, onEditingChange, ownerRef, editingRef, note, profile, beforeTwinWrite}:{
  beforeTwinWrite?:()=>Promise<void>;
  onUnavailable?:()=>void;
  allowReferences?:boolean;
  note?:RefObject<MemoryNote | undefined>; profile?:string|null;
  onEditingChange?:(editing:boolean)=>void; ownerRef?:RefObject<string|undefined>; editingRef?:RefObject<boolean>;
  expanded?:boolean; paused?:boolean; onChange?:()=>void; onPickerChange?:(open:boolean)=>void;
}) {
  const [opened,setOpened]=useState(expanded);
  const [owner,setOwner]=useState<string>();
  const [suspended,suspend]=useState(false);
  const retryOwner=useRef<(()=>void)|undefined>(undefined);
  const [version,reload]=useState(0);
  const [scope,select]=useState<MemoryScope>("twin");
  const [page,setPage]=useState<Awaited<ReturnType<typeof listMemory>>>();
  const [pending,busy]=useState(false);
  const [draft,writeDraft]=useState("");
  const [skill,asSkill]=useState(false);
  const draftEpoch = useRef<string|undefined>(undefined);
  function setDraft(text:string) {
    if (!draft || !text) draftEpoch.current=text ? page?.epoch : undefined;
    if (note) note.current = text && owner && profile ? {owner,profile,scope,text,skill,epoch:draftEpoch.current} : undefined;
    writeDraft(text);
  }
  const [failedFiles,setFailedFiles]=useState<{files:File[];asSkill:boolean;epoch?:string}>();
  const previewId=useId();
  const deleteTrigger=useRef<HTMLButtonElement|null>(null);
  function requestRemoval(id:string, trigger:HTMLButtonElement) {
    deleteTrigger.current=trigger;
    ask(id);
  }
  function cancelRemoval() {
    ask(undefined);
    deleteTrigger.current?.focus();
    deleteTrigger.current=null;
  }
  const editing=!!draft || pending;
  const [preview,display]=useState<{id:string;text:string}>();
  const [confirm,ask]=useState<string>();
  const [count,show]=useState(10);
  const [error,warn]=useState("");
  const [saved,success]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const picker=useRef<{owner:string;scope:MemoryScope;epoch?:string} | undefined>(undefined);
  const generation=useRef(0);
  const web=import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1";

  useEffect(()=>{
    if (editingRef) editingRef.current=editing;
    onEditingChange?.(editing);
    return ()=>{if (editingRef) editingRef.current=false; onEditingChange?.(false);};
  },[editing,editingRef,onEditingChange]);

  useEffect(()=>{
    if (!ownerRef) return;
    ownerRef.current=suspended ? undefined : owner;
    return ()=>{ownerRef.current=undefined;};
  },[owner,ownerRef,suspended]);

  const clear=useCallback(()=>{
    generation.current++;
    draftEpoch.current=undefined;
    if (note) note.current=undefined;
    suspend(false); setOwner(undefined); setPage(undefined); display(undefined);
    asSkill(false); writeDraft(""); setFailedFiles(undefined);
    success(false); ask(undefined); warn(""); busy(false); reload(x=>x+1);
  },[note]);

  const hidePrivateContent=useCallback(()=>{
    suspend(true); setPage(undefined); setFailedFiles(undefined);
    display(undefined); ask(undefined); success(false);
    warn(t("localMemory.unavailable"));
  },[]);

  useEffect(()=>{
    const sequence=++generation.current;
    busy(false);
    const off=window.ogb?.personalAccount?.onChange?.(clear);
    void (async()=>{
      const key=await memoryOwner(undefined,true).catch(()=>null);
      if (sequence!==generation.current) return;
      if (!key) {
        // undefined on an unsupported connection, null on a failed probe.
        if (key===null || web || owner || note?.current) hidePrivateContent();
        return;
      }
      if (owner && key!==owner) { clear(); return; }
      const saved = note?.current;
      if (saved && (saved.owner !== key || saved.profile !== profile)) {
        if (note) note.current=undefined;
        asSkill(false); writeDraft("");
      } else if (saved && saved.scope !== scope) {
        select(saved.scope);
        return;
      }
      const result=await listMemory(key,scope);
      if (sequence!==generation.current) return;
      suspend(false); setOwner(key);
      setPage(result);
      const epoch=saved?.epoch ?? draftEpoch.current;
      if (scope==="twin" && epoch!==undefined && epoch!==result.epoch) {
        draftEpoch.current=undefined;
        if (note) note.current=undefined;
        writeDraft(""); asSkill(false); setFailedFiles(undefined);
        warn(t("settings.aiTwin.conflict"));
      } else if (result.deleting) setOpened(true);
      else if (saved && note?.current === saved) {
        draftEpoch.current=saved.epoch ?? result.epoch;
        asSkill(!!saved.skill); writeDraft(saved.text);
        setOpened(true);
      }
    })().catch(()=>{
      if (sequence!==generation.current) return;
      warn(t("localMemory.unavailable"));
      onUnavailable?.();
    });
    return ()=>{generation.current++; off?.();};
  },[scope,version,note,profile,onUnavailable,clear,hidePrivateContent,web]);

  // Revalidate the visible scope on return from another window. Keep the file
  // input mounted while the native picker is delivering its change event.
  const refreshNeeded=useRef(false);
  const [checking,setChecking]=useState(false);
  useEffect(()=>{
    if (!owner) return;
    let revision=0;
    const check=()=>{
      refreshNeeded.current=true;
      if (pending) return;
      const request=++revision;
      setChecking(true);
      display(undefined);
      ask(undefined);
      void (async()=>{
        const active=await verifiedOwner();
        if (revision!==request) return;
        if (!active) {
          refreshNeeded.current=false;
          setChecking(false);
          hidePrivateContent();
          return;
        }
        if (active!==owner) {
          refreshNeeded.current=false;
          clear();
          return;
        }
        const list=await listMemory(owner,scope);
        if (revision!==request) return;
        refreshNeeded.current=false;
        setChecking(false);
        if (scope==="twin" && draftEpoch.current!==undefined && draftEpoch.current!==list.epoch) {
          draftEpoch.current=undefined;
          if (note) note.current=undefined;
          writeDraft(""); asSkill(false);
          warn(t("settings.aiTwin.conflict"));
        }
        suspend(false);
        setPage(list);
        if (list.deleting) setOpened(true);
        warn(message=>message===t("localMemory.unavailable") ? "" : message);
      })().catch(()=>{
        if (revision!==request) return;
        refreshNeeded.current=false;
        setChecking(false);
        setPage(undefined);
        setFailedFiles(undefined);
        warn(t("localMemory.unavailable"));
      });
    };
    retryOwner.current=check;
    if (refreshNeeded.current) check();
    window.addEventListener("focus",check);
    return ()=>{revision++;retryOwner.current=undefined;window.removeEventListener("focus",check);setChecking(false);};
  },[owner,scope,pending,version,clear,note,profile,hidePrivateContent]);

  useEffect(()=>{
    if (failedFiles && page && failedFiles.epoch!==page.epoch) {
      setFailedFiles(undefined);
      warn(t("settings.aiTwin.conflict"));
    }
  },[page,failedFiles]);

  const [labels,setLabels]=useState<{owner:string;page:typeof page;count:number;titles:Map<string,string>}>();
  const titles=opened && !checking && !page?.deleting && labels && labels.owner===owner && labels.page===page && labels.count===count ? labels.titles : undefined;
  useEffect(()=>{
    setLabels(undefined);
    if (!opened || checking || !owner || !page || page.deleting) return;
    let current=true;
    void (async()=>{
      const identity=await verifiedOwner();
      if (!current) return;
      if (identity!==owner) {
        hidePrivateContent();
        return;
      }
      const next=await memoryTitles(owner,page.items.slice(0,count)).catch(()=>new Map<string,string>());
      if (!current) return;
      if (next.size && await verifiedOwner()!==owner) {
        if (current) hidePrivateContent();
        return;
      }
      if (current) setLabels({owner,page,count,titles:next});
    })();
    return ()=>{current=false;};
  },[owner,page,count,opened,checking,hidePrivateContent]);

  async function run(work:(key:string)=>Promise<void>) {
    if (!owner || pending) return;
    const current=generation.current;
    busy(true); warn(""); success(false); setFailedFiles(undefined);
    try {
      const active=await verifiedOwner();
      if (current!==generation.current) return;
      if (!active) return hidePrivateContent();
      if (active!==owner) return clear();
      await work(owner);
    } catch (e) {
      if (current!==generation.current) return;
      const code=e instanceof Error ? e.message : "";
      if (code==="erased" || code==="changed") {
        display(undefined); ask(undefined); setPage(undefined); setFailedFiles(undefined);
        if (code==="erased") { setDraft(""); asSkill(false); }
        else suspend(true);
        warn(t("settings.aiTwin.conflict"));
        reload(n=>n+1);
        return;
      }
      warn(code==="sensitive" ? t("settings.aiTwin.lessonSensitive") :
        code==="duplicate" ? t("localMemory.duplicate") :
        code==="full" || (e instanceof DOMException && e.name==="QuotaExceededError") ? t("localMemory.full") :
        code==="scope" ? t("localMemory.scope") :
        ["length","size"].includes(code) ? t("error.plain.tooLarge") :
        ["images","format","pages"].includes(code) ? t("chat.file.unsupported") : t("settings.aiTwin.saveError"));
    } finally {if (current===generation.current) busy(false);}
  }
  function changed(removed=false) {
    if (removed) setPage(undefined);
    if (!draft) asSkill(false);
    display(undefined); ask(undefined); success(true); onChange?.(); reload(n=>n+1); busy(false);
  }
  function pick(files:FileList|File[]|null, asSkill=false, batch?:typeof failedFiles) {
    const items=Array.from(files??[]);
    if (!items.length || !page) return;
    if (batch && batch.epoch!==page.epoch) {
      setFailedFiles(undefined);
      warn(t("settings.aiTwin.conflict"));
      return;
    }
    const current=generation.current;
    void run(async key=>{
      const failed:File[]=[];
      let firstError:unknown;
      for (const file of items) {
        if (current!==generation.current) return;
        try {
          const source=await sourceFrom(file,scope,asSkill);
          if (scope==="twin") await beforeTwinWrite?.();
          if (key!==await verifiedOwner() || current!==generation.current) throw Error("changed");
          if (Array.isArray(source)) await mergeMemory(key,scope,source,page.epoch);
          else await addMemory(key,source,undefined,page.epoch);
        } catch (e) {
          if (e instanceof Error && ["erased","changed"].includes(e.message)) throw e;
          firstError ??= e;
          failed.push(file);
        }
      }
      if (current!==generation.current) return;
      if (!failed.length) return changed();
      if (failed.length<items.length) {
        const updated=await listMemory(key,scope);
        if (current!==generation.current) return;
        setPage(updated);
        onChange?.();
      }
      setFailedFiles({files:failed,asSkill,epoch:page.epoch});
      throw firstError;
    });
  }
  function openPicker(element:HTMLInputElement|null) {
    if (!element || !page || !owner) return;
    picker.current={owner,scope,epoch:page.epoch};
    if (onPickerChange) {
      onPickerChange(true);
      const done=()=>{
        element.removeEventListener("cancel",done);
        element.removeEventListener("change",done);
        onPickerChange(false);
      };
      element.addEventListener("cancel",done);
      element.addEventListener("change",done);
    }
    element.click();
  }
  function togglePreview(item:MemoryItem) {
    if (preview?.id===item.id) return display(undefined);
    const current=generation.current;
    void run(async key=>{
      const text=await memoryText(key,item);
      if (key===await verifiedOwner() && current===generation.current) display({id:item.id,text});
    });
  }
  function download(item?:MemoryItem) {
    if (!page) return;
    const current=generation.current;
    void run(async key=>{
      const data=item
        ? JSON.stringify({format:MEMORY_FILE,scope,kind:item.kind,name:item.name,text:await memoryText(key,item)})
        : await exportMemoryBundle(key,scope,page.items);
      if (key!==await verifiedOwner() || current!==generation.current) return;
      const link=document.createElement("a");
      link.href=URL.createObjectURL(new Blob([data],{type:"application/json"}));
      link.download=scope+"-"+(item?.id ?? "memory")+".sbmemory.json";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    });
  }
  if (!owner || suspended) return error ? <div role="alert" className={row}>
    <span className="text-danger">{error}</span>
    <button type="button" className={button} onClick={()=>{
      if (suspended && owner) retryOwner.current?.();
      else { warn(""); reload(n=>n+1); }
    }}>{t("common.tryAgain")}</button>
  </div> : null;
  const locked=scope==="twin" && (paused || page?.deleting);
  return <details open={opened} onToggle={e=>{setOpened(e.currentTarget.open); if (!e.currentTarget.open) ask(undefined);}} className="min-w-0 border-t border-hairline text-(length:--sb-content) leading-5 [overflow-wrap:anywhere]"
    onKeyDown={e=>{if (e.key==="Escape" && confirm) { e.stopPropagation(); e.preventDefault(); cancelRemoval(); }}}>
    <summary onClick={event=>{if (pending || (editing && opened)) event.preventDefault();}} className="min-h-11 cursor-pointer py-3 font-medium">
      <Paperclip size={16} aria-hidden="true" className="me-2 inline-block align-text-bottom text-ink-secondary"/>
      {t("memory.title")} · {t("composer.attachFiles")}
      {page && !opened && page.used>0 && <span className="ms-2 text-(length:--sb-detail) text-ink-secondary">{size(page.used)} / {size(page.limit)}</span>}
    </summary>
    <fieldset disabled={pending} className="grid min-w-0 gap-(--space-row) pb-(--space-row)">
      <div className={row}>{memoryScopes.map(tab=><button key={tab} type="button" aria-pressed={scope===tab}
        disabled={!!draft && tab!==scope} className={button+(scope===tab?" ui-button-primary":"")} onClick={()=>{
          if (tab===scope) return;
          setPage(undefined); setFailedFiles(undefined); asSkill(false); select(tab); show(10); warn(""); display(undefined); ask(undefined); success(false);
        }}>{scopeName(tab)}</button>)}</div>
      {page && <>
        <div className="flex min-w-0 items-center gap-(--space-row) text-(length:--sb-detail) text-ink-secondary">
          <progress className="h-1.5 min-w-0 flex-1 appearance-none overflow-hidden rounded-full bg-hairline [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-accent [&::-moz-progress-bar]:bg-accent"
            aria-label={t("usageMeter.kind.storage")} value={page.used} max={page.limit}/>
          <bdi>{size(page.used)} / {size(page.limit)}</bdi>
        </div>
        <div className={"grid gap-(--space-small) "+detail}>
          <p>{t("localMemory.storage")} {web && t("localMemory.exportFirst")}</p>
          <p>{t(!allowReferences ? "localMemory.disabled" : scope==="twin" ? "localMemory.twinSharing" : "localMemory.sharing")}</p>
        </div>
        {page.deleting && <div role="alert" className="grid gap-2 text-danger">
          {t("localMemory.paused")}
          <button type="button" className={button} onClick={event=>{
            if (!page.deleting) return;
            if (confirm!==page.deleting) return requestRemoval(page.deleting,event.currentTarget);
            void run(async key=>{await removeMemory(key,"twin",undefined,page.deleting); changed(true);});
          }}>{confirm===page.deleting?t("approval.action.confirm"):t("localMemory.finish")}</button>
          {confirm===page.deleting && <button type="button" className={button} ref={focusCancel} onClick={cancelRemoval}>{t("common.cancel")}</button>}
        </div>}
        {!locked && <>
          <input hidden type="file" multiple ref={input} accept={fileTypes}
            onChange={e=>{
              const selection=picker.current;
              picker.current=undefined;
              if (selection && (selection.owner!==owner || selection.scope!==scope || selection.epoch!==page.epoch)) {
                warn(t("settings.aiTwin.conflict"));
              } else pick(e.target.files,skill);
              e.target.value="";
            }}/>
          <div className={row}>
            <label className="flex min-h-11 cursor-pointer items-center gap-2">
              <input type="checkbox" checked={skill} onChange={event=>{
                asSkill(event.target.checked);
                if (note?.current) note.current.skill=event.target.checked;
              }}/>
              {t("localMemory.skill")} · SKILL.md
            </label>
            <button type="button" className={button} disabled={!!draft} onClick={()=>openPicker(input.current)}>{t("knowledge.files")}</button>
          </div>
          <p className={detail}>{t("localMemory.skillHint", {skill:t("localMemory.skill")})}</p>
          <p className={detail}>{t("localMemory.formats", {formats:"TXT, PDF, DOCX, XLSX, MD, CSV, .sbmemory.json"})}</p>
          <textarea dir="auto" rows={draft?4:1} className={SETTINGS_INPUT+" h-auto! min-h-11! py-2.5 touch:text-base! max-sm:text-base!"}
            value={draft} aria-label={t("localMemory.paste")} placeholder={t("localMemory.paste")}
            onChange={e=>{setDraft(e.target.value);success(false);}}/>
          {draft && <div className={row}>
              <button type="button" className={button+" ui-button-primary"} disabled={!draft.trim()} onClick={()=>void run(async key=>{
                const source:MemoryExcerpt={scope,kind:skill?"skill":"text",text:draft,name:t("localMemory.note", {date:new Date().toLocaleString(intlLocale()).replace(/[\\/]/gu,"-")})};
                if (scope==="twin") {
                  await beforeTwinWrite?.();
                  if (key!==await verifiedOwner()) throw Error("changed");
                  await addMemory(key,source,undefined,draftEpoch.current);
                } else await addMemory(key,source);
                setDraft(""); asSkill(false); changed();
              })}>{t("common.save")}</button>
              <button type="button" className={button} onClick={()=>{setDraft("");asSkill(false);}}>{t("common.cancel")}</button>
          </div>}
        </>}
      </>}
      {(!page || locked) && draft && <>
        <textarea readOnly dir="auto" className={SETTINGS_INPUT+" h-auto!"} value={draft} aria-label={t("localMemory.paste")}/>
        <button type="button" className={button} onClick={()=>{setDraft("");asSkill(false);}}>{t("common.cancel")}</button>
      </>}
      {pending && <span role="status">…</span>}
      {saved && !pending && <span role="status">{t("memory.title")} · {t("common.saved")}</span>}
      {error && <div role="alert" className="text-danger">
        {failedFiles && <ul>{failedFiles.files.map((file,i)=><li key={i}><bdi>{file.name}</bdi></li>)}</ul>}
        {failedFiles && error===t("settings.aiTwin.saveError") ? t("settings.profile.saveError") : error}
        {failedFiles ? <button type="button" className={button} onClick={()=>pick(failedFiles.files,failedFiles.asSkill,failedFiles)}>{t("common.tryAgain")}</button>
          : !page && <button type="button" className={button} onClick={()=>{warn("");reload(n=>n+1);}}>{t("common.tryAgain")}</button>}
      </div>}
      {page && <>
        {page.items.length>1 && page.items.length<=MAX_BUNDLE_COUNT && page.items.reduce((sum,item)=>sum+item.bytes,0)<=MAX_EXPORT_TEXT &&
          <button type="button" className={button+" justify-self-start"} disabled={!!draft} onClick={()=>download()}>
            {t("data.card.export")} · {t("memory.title")} ({page.items.length})
          </button>}
        {page.items.slice(0,count).map(item=>!titles && !page.deleting && hasNoteTitle(item)
          ? <div key={item.id} aria-busy="true" className="py-1 text-ink-secondary">…</div>
          : <div key={item.id} className="grid min-w-0 gap-1 border-t border-hairline pt-2">
          <button type="button" className="min-w-0 py-1 text-start font-medium touch:min-h-11!" aria-controls={previewId+item.id} aria-expanded={preview?.id===item.id}
            onClick={()=>togglePreview(item)}>
            <bdi id={previewId+"-name-"+item.id}>{titles?.get(item.id) ?? item.name}</bdi> · {item.kind==="skill" && <>{t("localMemory.skill")} · </>}{size(item.bytes)}
          </button>
          <div id={previewId+item.id} hidden={preview?.id!==item.id} dir="auto" className="max-h-48 overflow-auto whitespace-pre-wrap text-ink-secondary">{preview?.id===item.id && preview.text}</div>
          <div className={row}>
            <button type="button" className={button} aria-describedby={previewId+"-name-"+item.id} onClick={()=>download(item)}>{t("data.card.export")}</button>
            {confirm===item.id && <button type="button" className={button} ref={focusCancel} onClick={cancelRemoval}>{t("common.cancel")}</button>}
            <button type="button" className={button+" text-danger!"} aria-describedby={previewId+"-name-"+item.id} onClick={event=>confirm!==item.id ? requestRemoval(item.id,event.currentTarget) :
              void run(async key=>{await removeMemory(key,scope,item.id);changed(true);})}>{t(confirm===item.id?"approval.action.confirm":"common.delete")}</button>
          </div>
        </div>)}
        {count<page.items.length && <button type="button" className={button} onClick={()=>show(count+10)}>{t("usage.page.more")}</button>}
      </>}
    </fieldset>
  </details>;
}
