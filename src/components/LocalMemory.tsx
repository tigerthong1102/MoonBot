import {useEffect, useRef, useState, type RefObject} from "react";
import {activeLocale, intlLocale, t} from "@/lib/i18n";
import {readMemoryText} from "@/lib/browser-chat-files";
import {addMemory, listMemory, memoryOwner, memoryText, removeMemory} from "@/lib/local-memory";
import {memoryScopes, MEMORY_BODY_BYTES, type MemoryExcerpt, type MemoryItem, type MemoryScope} from "../../shared/account-memory";
import {SETTINGS_INPUT} from "./SettingsPrimitives";

const choose = (en:string,vi:string) => activeLocale()==="vi" ? vi : en;
const fileTypes=".txt,.md,.markdown,.csv,.json,.docx,.pdf,.xlsx,.xls,.ods,.pptx,.odt";
const button="ui-button touch:min-h-11!";
const row="flex flex-wrap items-center gap-2";
const scopeName=(scope:MemoryScope) => scope==="twin" ? "AI Twin" : scope==="ken" ? "Ken CEO" : t("accounts.title");
const size = (bytes:number) => {
  const index = bytes>=1e9 ? 3 : bytes>=1e6 ? 2 : bytes>=1000 ? 1 : 0;
  return new Intl.NumberFormat(intlLocale(),{maximumFractionDigits:2}).format(bytes/1000**index)+" "+["B","KB","MB","GB"][index];
};

export function deleteMemoryNotice() {
  return choose(
    "This also deletes all Twin files, notes and Skills on this device. Export each source first. Ken and personal sources are kept.",
    "Thao tác này cũng xoá mọi tệp, ghi chú và Skill của Twin trên máy. Hãy xuất từng nguồn trước. Nguồn của Ken và Cá nhân vẫn được giữ."
  );
}

function memoryNotice() {
  return choose(
    "Sources are saved immediately on this device only. Your AI may receive source names, notes and Skills with every question, plus matching passages. To switch devices, export each source and import it on the other device. Anyone with the file can read it.",
    "Nguồn được lưu ngay, chỉ trên máy này. Mỗi lượt hỏi, AI có thể nhận tên nguồn, ghi chú, Skill và các đoạn tài liệu liên quan. Đổi máy cần xuất từng nguồn rồi nhập lại. Ai có tệp xuất cũng đọc được."
  );
}

export function draftMemoryNotice(provider:string) {
  return choose(
    "Drafting also sends the names and relevant excerpts of local Twin files, notes and skills to "+provider+" for this request. This can use extra tokens.",
    "Khi soạn nháp, "+provider+" cũng nhận tên nguồn và các đoạn trích từ tệp, ghi chú và Skill của Twin trên máy cho lượt này. Có thể tốn thêm token."
  );
}

async function sourceFrom(file:File, scope:MemoryScope, skill:boolean):Promise<MemoryExcerpt> {
  const json=/\.json$/iu.test(file.name) || file.type==="application/json";
  if (json && file.size>MEMORY_BODY_BYTES) throw Error("size");
  const text=json ? await file.text() : await readMemoryText(file);
  if (json || text.trimStart().startsWith("{")) {
    let record;
    try { record=JSON.parse(text); } catch { /* A regular text reference may contain partial JSON. */ }
    if (String(record?.format).startsWith("startupbot-memory-") || /\.sbmemory\b.*\.json$/iu.test(file.name)) {
      if (record?.format!=="startupbot-memory-v1" || record.scope!==scope) throw Error("scope");
      return {name:record.name,kind:record.kind,text:record.text,scope};
    }
  }
  return {scope,name:file.name,kind:skill || /^skill\.md$/iu.test(file.name)?"skill":"document",text};
}

export function LocalMemory({expanded=false, paused=false, onChange, onPickerChange, ownerRef, editingRef}:{
  ownerRef?:RefObject<string|undefined>; editingRef?:RefObject<boolean>;
  expanded?:boolean; paused?:boolean; onChange?:()=>void; onPickerChange?:(open:boolean)=>void;
}) {
  const [opened,setOpened]=useState(expanded);
  const [owner,setOwner]=useState<string>();
  const [version,reload]=useState(0);
  const [scope,select]=useState<MemoryScope>("twin");
  const [page,setPage]=useState<Awaited<ReturnType<typeof listMemory>>>();
  const [pending,busy]=useState(false);
  const [draft,setDraft]=useState<string>();
  const [preview,display]=useState<{id:string;text:string}>();
  const [confirm,ask]=useState<string>();
  const [count,show]=useState(10);
  const [error,warn]=useState("");
  const [saved,success]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const skill=useRef<HTMLInputElement>(null);
  const generation=useRef(0);
  const web=import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1";

  useEffect(()=>{
    if (!editingRef) return;
    editingRef.current=draft!==undefined || pending;
    return ()=>{editingRef.current=false;};
  },[draft,pending,editingRef]);

  useEffect(()=>{
    if (!ownerRef) return;
    ownerRef.current=owner;
    return ()=>{ownerRef.current=undefined;};
  },[owner,ownerRef]);

  useEffect(()=>{
    const sequence=++generation.current;
    const clear=()=>{generation.current++; setOwner(undefined); setPage(undefined); display(undefined); setDraft(undefined); ask(undefined); warn(""); busy(false); reload(x=>x+1);};
    const off=window.ogb?.personalAccount?.onChange?.(clear);
    void (async()=>{
      const key=await memoryOwner();
      if (!key || sequence!==generation.current) return;
      const result=await listMemory(key,scope);
      if (sequence===generation.current) {setOwner(key); setPage(result); if (result.deleting) setOpened(true);}
    })().catch(()=>{if (sequence===generation.current) warn(t("settings.aiTwin.loadError"));});
    return ()=>{generation.current++; off?.();};
  },[scope,version]);

  async function run(work:(key:string)=>Promise<void>) {
    if (!owner || pending) return;
    const current=generation.current;
    busy(true); warn(""); success(false);
    try {
      if (owner!==await memoryOwner() || current!==generation.current) throw Error("changed");
      await work(owner);
    } catch (e) {
      if (current!==generation.current) return;
      const code=e instanceof Error ? e.message : "";
      warn(code==="sensitive" ? t("settings.aiTwin.lessonSensitive") :
        code==="duplicate" ? choose("This source is already saved.","Nguồn này đã được lưu.") :
        code==="full" || (e instanceof DOMException && e.name==="QuotaExceededError") ? choose("Storage is full. Remove a source first.","Bộ nhớ đã đầy. Hãy xoá bớt nguồn trước.") :
        code==="scope" ? choose("Select the source’s original destination before importing.","Hãy chọn đúng nơi lưu ban đầu của nguồn trước khi nhập.") :
        ["length","size"].includes(code) ? t("error.plain.tooLarge") :
        ["images","format","pages"].includes(code) ? t("chat.file.unsupported") : t("settings.aiTwin.saveError"));
    } finally {if (current===generation.current) busy(false);}
  }
  function changed() {
    display(undefined); ask(undefined); success(true); onChange?.(); reload(n=>n+1); busy(false);
  }
  function pick(files:FileList|null, asSkill=false) {
    const items=Array.from(files??[]);
    if (!items.length) return;
    const current=generation.current;
    void run(async key=>{
      for (const file of items) {
        const source=await sourceFrom(file,scope,asSkill);
        if (current!==generation.current || key!==await memoryOwner()) return;
        await addMemory(key,source);
        if (current!==generation.current) return;
        const updated=await listMemory(key,scope);
        if (current!==generation.current) return;
        setPage(updated);
        if (items.length>1) onChange?.();
      }
      if (current===generation.current) changed();
    });
  }
  function openPicker(element:HTMLInputElement|null) {
    if (!element) return;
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
      if (key===await memoryOwner() && current===generation.current) display({id:item.id,text});
    });
  }
  function download(item:MemoryItem) {
    void run(async key=>{
      const text=await memoryText(key,item);
      if (key!==await memoryOwner()) return;
      const data=JSON.stringify({format:"startupbot-memory-v1",scope,kind:item.kind,name:item.name,text});
      const link=document.createElement("a");
      link.href=URL.createObjectURL(new Blob([data],{type:"application/json"}));
      link.download=scope+"-"+item.id+".sbmemory.json";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    });
  }
  if (!page && !error) return null;
  const locked=scope==="twin" && (paused || page?.deleting);
  return <details open={opened} onToggle={e=>setOpened(e.currentTarget.open)} className="min-w-0 rounded-xl border border-hairline px-3 text-sm leading-5 [overflow-wrap:anywhere]">
    <summary className="cursor-pointer py-3 font-medium">{t("memory.title")} · {t("composer.attachFiles")}
      {page && !opened && page.used>0 && <span className="ms-2 text-xs text-ink-secondary">{size(page.used)} / {size(page.limit)}</span>}
    </summary>
    <fieldset disabled={pending} className="grid min-w-0 gap-3 pb-3">
      <div className={row}>{memoryScopes.map(tab=><button key={tab} type="button" aria-pressed={scope===tab}
        disabled={draft!==undefined && tab!==scope} className={button+(scope===tab?" ui-button-primary":"")} onClick={()=>{
          if (tab===scope) return;
          setPage(undefined); select(tab); show(10); warn(""); display(undefined); ask(undefined); success(false);
        }}>{scopeName(tab)}</button>)}</div>
      <p className="text-ink-secondary">{memoryNotice()} {web && choose("Export before signing out or clearing browser data.","Hãy xuất trước khi đăng xuất hoặc xoá dữ liệu trình duyệt.")}</p>
      {scope==="personal" && <p>{choose("Used in private bot chats, including Ken.","Dùng trong trò chuyện riêng với các bot, kể cả Ken.")}</p>}
      {page && <>
        <div className="flex min-w-0 items-center gap-3 text-xs text-ink-secondary">
          <progress className="h-1.5 min-w-0 flex-1 accent-current" aria-label={t("usageMeter.kind.storage")} value={page.used} max={page.limit}/>
          <bdi>{size(page.used)} / {size(page.limit)}</bdi>
        </div>
        {page.deleting && <div role="alert" className="grid gap-2 text-danger">
          {choose("Local Twin cleanup is incomplete. These sources are paused. Export any you need before removing them.",
            "Chưa xoá xong nguồn Twin trên máy. Các nguồn đang tạm ngưng. Hãy xuất nguồn cần giữ trước khi xoá.")}
          <button type="button" className={button} onClick={()=>{
            if (confirm!==page.deleting) return ask(page.deleting);
            void run(async key=>{await removeMemory(key,"twin",undefined,page.deleting); changed();});
          }}>{confirm===page.deleting?t("approval.action.confirm"):choose("Finish deleting Twin sources","Xoá nốt nguồn Twin")}</button>
          {confirm===page.deleting && <button type="button" className={button} onClick={()=>ask(undefined)}>{t("common.cancel")}</button>}
        </div>}
        {!locked && <>
          <input hidden type="file" multiple ref={input} accept={fileTypes}
            onChange={e=>{pick(e.target.files); e.target.value="";}}/>
          <input hidden type="file" multiple ref={skill} accept={fileTypes} onChange={e=>{pick(e.target.files,true); e.target.value="";}}/>
          <div className={row}>
            <button type="button" className={button} onClick={()=>openPicker(input.current)}>{t("knowledge.files")}</button>
            <button type="button" className={button} onClick={()=>setDraft(draft??"")}>{choose("Paste text","Dán văn bản")}</button>
            <button type="button" className={button} onClick={()=>openPicker(skill.current)}>+ Skill</button>
          </div>
          <p className="text-xs text-ink-secondary">{choose("Choose Skill for writing guidelines or a workflow. SKILL.md is recognized automatically.","Chọn Skill để thêm quy tắc viết hoặc quy trình. Ứng dụng tự nhận diện SKILL.md.")}</p>
          <p className="text-xs text-ink-secondary">{choose("Text per source","Văn bản mỗi nguồn")} ≤ 512 KiB · TXT, PDF, DOCX, XLSX, MD, CSV, .sbmemory.json</p>
          {draft!==undefined && <>
            <textarea dir="auto" className={SETTINGS_INPUT+" h-auto! min-h-24! py-2"} value={draft} aria-label={choose("Paste text","Dán văn bản")} onChange={e=>setDraft(e.target.value)}/>
            <div className={row}>
              <button type="button" className={button+" ui-button-primary"} disabled={!draft.trim()} onClick={()=>void run(async key=>{
                await addMemory(key,{scope,kind:"text",text:draft,name:choose("Note","Ghi chú")+" "+new Date().toLocaleString(intlLocale()).replace(/[\\/]/gu,"-")});
                setDraft(undefined); changed();
              })}>{t("common.save")}</button>
              <button type="button" className={button} onClick={()=>setDraft(undefined)}>{t("common.cancel")}</button>
            </div>
          </>}
        </>}
        {page.items.slice(0,count).map(item=><div key={item.id} className="grid min-w-0 gap-1 border-t border-hairline pt-2">
          <button type="button" className="min-w-0 py-1 text-start font-medium" aria-expanded={preview?.id===item.id}
            onClick={()=>togglePreview(item)}>
            <bdi>{item.name}</bdi> · {item.kind==="skill" && "Skill · "}{size(item.bytes)}
          </button>
          {preview?.id===item.id && <div dir="auto" className="max-h-48 overflow-auto whitespace-pre-wrap text-ink-secondary">{preview.text}</div>}
          <div className={row}>
            <button type="button" className={button} onClick={()=>download(item)}>{t("data.card.export")}</button>
            {confirm===item.id && <button type="button" className={button} onClick={()=>ask(undefined)}>{t("common.cancel")}</button>}
            <button type="button" className={button+" text-danger"} onClick={()=>confirm!==item.id ? ask(item.id) :
              void run(async key=>{await removeMemory(key,scope,item.id);changed();})}>{t(confirm===item.id?"approval.action.confirm":"common.delete")}</button>
          </div>
        </div>)}
        {count<page.items.length && <button type="button" className={button} onClick={()=>show(count+10)}>{t("usage.page.more")}</button>}
      </>}
      {pending && <span role="status">…</span>}
      {saved && !pending && <span role="status">{t("common.saved")}</span>}
      {error && <span role="alert" className="text-danger">{error} <button type="button" className="underline" onClick={()=>{warn("");reload(n=>n+1);}}>{t("common.tryAgain")}</button></span>}
    </fieldset>
  </details>;
}
