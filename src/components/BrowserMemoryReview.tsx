import { ActionIcon } from "@/components/ActionIcon";
import { useState } from "react";
import { t } from "@/lib/i18n";
import { memoryReview } from "@/lib/browser-memory";

export function BrowserMemoryReview({ text, change, busy }: { text:string; change:(value:string)=>void; busy:boolean }) {
  const [review, setReview] = useState<{source:string; selected:number[]}>();
  const [undo, setUndo] = useState<{from:string; to:string}>();
  const open = review?.source === text;
  const rows = open ? memoryReview(text) : [];
  const selected = open ? review.selected : [];
  return <div data-review-notes="" className="flex flex-wrap items-center gap-2 px-3 py-1 text-sm">
    <button type="button" className="settings-quiet" style={{minHeight:44}} disabled={busy} aria-expanded={open}
      onClick={()=>setReview(open ? undefined : {source:text,selected:[]})}>{t("memory.browser.review")}</button>
    {undo?.to === text && <button type="button" disabled={busy} className="settings-quiet" style={{minHeight:44}} onClick={()=>{
      change(undo.from);setUndo(undefined);setReview(undefined);
    }} title={t("common.undo")}><ActionIcon label={t("common.undo")} name="Undo2" /></button>}
    {open && <div className="grid w-full min-w-0 gap-2 rounded-xl bg-inset p-3">
      <p role="status">{t(rows.length ? "memory.browser.choose" : "memory.browser.empty")}</p>
      {rows.map(({index,line,expired})=><label key={index} className="flex min-h-11 min-w-0 items-start gap-3 py-1">
        <input className="mt-1 size-4 shrink-0" type="checkbox" disabled={busy} checked={selected.includes(index)}
          onChange={e=>setReview({source:text,selected:e.target.checked?[...selected,index]:selected.filter(i=>i!==index)})}/>
        <span dir="auto" className="min-w-0 wrap-anywhere"><span className="block text-xs text-ink-secondary">
          {t(expired ? "memory.browser.expired" : "memory.browser.duplicate")} · {index+1}
        </span>{line}</span>
      </label>)}
      {rows.length>0 && <button type="button" className="ui-button min-h-11 justify-self-start text-danger"
        data-apply-tidy="" disabled={!selected.length||busy} onClick={()=>{
          const to=text.split("\n").filter((_,i)=>!selected.includes(i)).join("\n");
          setUndo({from:text,to});setReview(undefined);change(to);
        }}>{t("memory.browser.remove")} ({selected.length})</button>}
    </div>}
  </div>;
}
