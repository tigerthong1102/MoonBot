import { PHONE_USAGE_LAYOUT, useMediaQuery } from "@/lib/use-media-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { quotaText, quotaUsedText } from "./QuotaControl";
import { apiWindowLabel, remainingPercent, useApiWindow } from "./api-window";
import { ChevronDown, RefreshCw } from "lucide-react";
import { api } from "@/state/api";
import { activeLocale, t } from "@/lib/i18n";
import { meterAmount as amount, meterNumber as number, meterTime as time, meterTokens, meterUnit } from "./meter-copy";

export type Amount = {currency:"USD"|"CNY";kind:"credit"|"key";value:number};
type Counts = {calls:number;measured:number;input:number;output:number;cached:number;reasoning:number;searches:number;priced:number;nanos:number};
type Limit = {unit:"requests"|"tokens"|"input-tokens"|"output-tokens";cap:number;left:number;until:number|null};
export type Model = Counts & {model:string;at:number;limits:Limit[]};
export type Meter = {id:string;since:number;all:Counts;models:Model[]};
type Baseline = {usd:number;nanos:number;unpriced:number};
const vi=()=>activeLocale()==="vi";
const copy=(en:string,vn:string)=>vi()?vn:en;
export { amount, time };
export const available=(id:string)=>["deepseek","openrouter","kimi"].includes(id);
// A revoked session or removed connection also invalidates the last meter.
// A provider outage only makes the separate balance unavailable.
export function lostConnection(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("status" in error)) return false;
  return error.status === 401 || error.status === 403 || error.status === 404 || error.status === 428;
}
export const left=(b:Amount)=>b.kind==="key"?t("usage.web.keyRemaining"):t("usage.web.providerBalance");
const unpriced=(v:Counts)=>v.calls-v.priced;

function prior(key:string):Baseline|null {
  try {
    const b=JSON.parse(sessionStorage.getItem(key)??"null");
    return b && Number.isFinite(b.usd) && Number.isSafeInteger(b.nanos) && Number.isSafeInteger(b.unpriced)?b:null;
  } catch {return null;}
}

export function Windows({row}:{row:Model}) {
  return <div className="space-y-1">
    <span>{copy("Last reply","Phản hồi gần nhất")} · {time(row.at)}</span>
    {row.limits.map(x=><div key={x.unit}>
      <div className="flex flex-wrap justify-between gap-x-2">
        <span>{meterUnit(x.unit)} · {t("usage.web.lastRemaining")}</span>
        <bdi className="font-medium text-ink">{number(x.left)} / {number(x.cap)}</bdi>
      </div>
      <div aria-hidden className="my-1 h-1 overflow-hidden rounded-full bg-ink/10">
        <div className={x.left/x.cap<=.1?"h-full bg-warning":"h-full bg-accent"} style={{width:remainingPercent(x)+"%"}}/>
      </div>
      <div className="flex flex-wrap justify-between gap-x-2">
        <span>{t("planUsage.used", {used:quotaUsedText(remainingPercent(x))})}</span>
        <span>{t("planUsage.left", {remaining:quotaText(remainingPercent(x))})}</span>
      </div>
      {x.until && <div>{t("engines.reset")} · {time(x.until)}</div>}
    </div>)}
  </div>;
}

export function Summary({row,id,summary}:{row:Counts;id:string;summary?:ReactNode}){
  const tokens = (value: number) => (row.measured < row.calls ? "≥ " : "") + number(value);
  const breakdown = <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2">
    {[
      [copy("API responses","Phản hồi API"),number(row.calls)],
      ...(row.measured?[[meterUnit("input-tokens"),tokens(row.input)],[meterUnit("output-tokens"),tokens(row.output)]]:[]),
      ...(row.cached?[[copy("Of which cached","Trong đó đã lưu đệm"),number(row.cached)]]:[]),
      ...(row.reasoning?[[copy("Reasoning tokens","Token suy luận"),number(row.reasoning)]]:[]),
      ...(row.searches?[[copy("Web searches","Lượt tìm trên web"),number(row.searches)]]:[]),
      ...(row.priced?[[id!=="openai"?copy("Reported cost","Phí hãng báo"):copy("Estimated cost","Phí ước tính"),amount(row.nanos/1e9)]]:[]),
    ].map(([k,v])=><div key={k} className="contents"><span>{k}</span><bdi className="text-end font-medium text-ink">{v}</bdi></div>)}
    {!!unpriced(row) && <span className="col-span-2">{copy("Responses without prices","Phản hồi chưa có giá")} · {number(unpriced(row))}</span>}
  </div>;
  // Keep a missing count visible even when the response breakdown is collapsed.
  return <div>
    {summary ? <details className="space-y-1">
      <summary className="cursor-pointer py-1 text-ink hover:text-accent-text">{summary}</summary>
      {breakdown}
    </details> : breakdown}
    {row.calls>row.measured && <span className="block">{t("usage.web.unmeasured")} · {number(row.calls-row.measured)}</span>}
  </div>;
}

// A local reference is optional. Never send it to the provider or our server.
// An opaque ledger ID keeps the reference separate after key/account changes.
type EstimateDraft = {ledger: string; value: string};
function Panel({id,model,meter,balances,balanceAt,reload,open,setOpen,settings,suspended,draft,setDraft}:{
  draft?: EstimateDraft; setDraft: (value?: EstimateDraft) => void; suspended:boolean;settings:boolean;open:boolean;setOpen:(next:boolean)=>void;id:string;model:string;meter:Meter|null|undefined;balances?:Amount[];balanceAt?:number;reload:()=>void}) {
  const content=useRef<HTMLDivElement>(null);
  const edit = !!draft && draft.ledger === meter?.id;
  const [error,setError]=useState(false);
  useEffect(()=>{
    if(!open)setDraft();
    if(edit&&open)content.current?.querySelector("input")?.focus();
  },[open,edit,setDraft]);
  const key="startupbot:chat-estimate:"+meter?.id;
  const [start,setStart]=useState(()=>meter&&id==="openai"?prior(key):null);
  const current=meter?.models.find(m=>m.model===model);
  const reading = useApiWindow(current);
  const total=meter?.all;
  const balance=balances?.[0];
  const pending=meter===undefined || (available(id)&&balances===undefined);
  const cost=id==="openai"?copy("Est. cost","Phí ước tính"):copy("Cost","Chi phí");
  const title=copy("API usage","Mức dùng API");
  const estimate=start&&total&&start.nanos<=total.nanos&&start.unpriced===unpriced(total)?start.usd-(total.nanos-start.nanos)/1e9:null;
  const keyTokens=total && total.measured > 0 && Number.isSafeInteger(total.input+total.output)
    ? meterTokens(total.input + total.output, total.measured < total.calls) : null;
  const heading=balance?left(balance)+" · "+amount(balance.value,balance.currency):
    estimate!==null?copy("Est. balance","Số dư ước tính")+" · "+amount(estimate):
    total?.priced?(unpriced(total)?copy("Partial cost","Phí một phần"):cost)+" · "+amount(total.nanos/1e9):
    settings ? t("settings.desktops.details") : keyTokens ?? title;
  const refresh=copy("Refresh usage","Làm mới mức dùng");
  return <div inert={suspended} aria-hidden={suspended || undefined} data-chat-meter={id} className="aria-hidden:invisible shrink-0 border-b border-ink/10 px-3 text-[13px] leading-5 text-ink-secondary tabular-nums [overflow-wrap:anywhere]"
    onKeyDown={e=>{if(e.key!=="Escape")e.stopPropagation();}}>
    {settings && meter && <div data-settings-usage="" className="pt-1">
      <span dir="auto" className="font-medium text-ink">{model}</span>
      {reading && <>
        <div role="status" className="font-semibold text-ink">{apiWindowLabel(reading)}</div>
        {reading.reset != null && <div>{t("engines.reset")} · {time(reading.reset)}</div>}
      </>}
      {current && current.measured > 0 && Number.isSafeInteger(current.input + current.output) ? <div>
        {t("model.simple.model")} · <bdi>{meterTokens(current.input + current.output, current.measured < current.calls)}</bdi>
      </div> : <div>{t("usage.web.noModelCount")}</div>}
      {keyTokens && <div data-key-tokens="" className="mt-1 border-t border-ink/10 pt-1">
        {t("usage.web.keyModels")} · <bdi>{keyTokens}</bdi>
        {Number.isSafeInteger(meter.since) && meter.since > 0 && meter.since <= Date.now() &&
          <div className="text-xs">{t("activity.from")} {time(meter.since)}</div>}
      </div>}
    </div>}
    <div className="flex items-center gap-1">
      <button type="button" aria-expanded={open} data-chat-meter-toggle className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-1 text-start hover:text-ink" onClick={()=>setOpen(!open)}>
        <span className="font-medium text-ink" role="status">{heading}</span>
        <ChevronDown size={15} aria-hidden className={open?"shrink-0 rotate-180":"shrink-0"}/>
      </button>
      <button type="button" title={refresh} aria-label={refresh} disabled={pending} onClick={reload} className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-ink/5">
        <RefreshCw aria-hidden size={14} className={pending?"motion-safe:animate-spin":""}/>
      </button>
    </div>
    {open && <div ref={content} className={settings ? "space-y-2 pb-3 text-[13px]" : "max-h-[min(210px,31dvh)] space-y-2 overflow-y-auto overscroll-contain pb-3 pe-1 text-[12px]"}>
      {balance && balanceAt != null && <time className="text-xs" dateTime={new Date(balanceAt).toISOString()}>
        {t("limits.checked", { when: time(balanceAt) })}
      </time>}
      {balances?.slice(1).map(b=><div key={b.kind+b.currency}>{left(b)} · <bdi>{amount(b.value,b.currency)}</bdi></div>)}
      {!(available(id)&&balances?.some(b=>b.kind==="credit")) && <p>{available(id)?(balances===undefined?copy("Checking balance…","Đang kiểm tra số dư…"):copy("Account balance unavailable","Chưa đọc được số dư tài khoản")):
        t("usage.web.balanceUnsupported")}
        {id==="openai" && <> <a className="text-accent-text underline" href="https://platform.openai.com/account/billing"
          target="_blank" rel="noopener noreferrer">{t("usage.web.openaiBilling")}</a></>}
      </p>}
      {meter===undefined && <p>{copy("Loading usage…","Đang tải mức dùng…")}</p>}
      {meter && total && <>
        <div className="font-medium text-ink" dir="auto">{model}</div>
        {current?<><Summary row={current} id={id}/>{reading && <Windows row={{...current, limits:reading.limits}}/>}</>:<p>{t("usage.web.noRecent")}</p>}
        <div className="border-t border-ink/10 pt-2">
          <div className="font-medium text-ink">{copy("This key in web chat","Khóa này trong chat web")}</div>
          <div>{t("activity.from")} {time(meter.since)}</div>
          {(!current||current.calls!==total.calls) && <Summary row={total} id={id}/>}
        </div>
        {id==="openai" && <>
          <p>{t("browserNotice.estimate")}</p>
          {start && estimate===null && <p role="alert">{copy("Incomplete cost data. Update the starting balance.","Thiếu dữ liệu chi phí. Hãy cập nhật số dư ban đầu.")}</p>}
          {edit?<form className="space-y-1" onSubmit={e=>{
            e.preventDefault();e.stopPropagation();
            const raw=String(new FormData(e.currentTarget).get("usd")).trim().replace(",",".");
            if(!/^\d{1,9}(\.\d{1,8})?$/.test(raw)){setError(true);return;}
            const b={usd:Number(raw),nanos:total.nanos,unpriced:unpriced(total)};
            try {sessionStorage.setItem(key,JSON.stringify(b));setStart(b);content.current?.scrollTo(0,0);setDraft();setError(false);}catch{setError(true);}
          }}>
            <label className="block">{copy("Current balance in USD · this tab only","Số dư hiện tại bằng USD · chỉ lưu trong tab này")}
              <input name="usd" defaultValue={draft.value} onInput={event=>setDraft({ledger:meter.id,value:event.currentTarget.value})}
                inputMode="decimal" autoComplete="off" placeholder="0.00" required maxLength={18} className="mt-1 block min-h-10 w-full min-w-0 rounded-lg border border-ink/20 bg-transparent px-2 text-[16px] text-ink"/>
            </label>
            {error && <p role="alert">{copy("Could not save. Check the amount and tab storage.","Chưa lưu được. Kiểm tra số tiền và bộ nhớ tab.")}</p>}
            <button className="min-h-10 pe-4 font-medium text-accent" type="submit">{copy("Save estimate","Lưu ước tính")}</button>
            <button className="min-h-10" type="button" onClick={()=>setDraft()}>{copy("Cancel","Hủy")}</button>
          </form>:<div className="flex flex-wrap gap-x-4">
            <button className="min-h-10 text-accent" type="button" onClick={()=>{setError(false);setDraft({ledger:meter.id,value:""});}}>{start?copy("Update balance","Cập nhật số dư"):copy("Estimate remaining balance","Ước tính số dư còn lại")}</button>
            {start && <button type="button" className="min-h-10" onClick={()=>{try{sessionStorage.removeItem(key);setStart(null);}catch{setError(true);}}}>{copy("Clear","Xóa")}</button>}
          </div>}
        </>}
      </>}
      {meter===null && <p role="alert">{copy("Usage unavailable. Try refreshing.","Chưa đọc được mức dùng. Hãy làm mới.")}</p>}
    </div>}
  </div>;
}

type MeterProps = {id:string;model:string;settings?:boolean};

export function BrowserChatMeter(props: MeterProps) {
  const phone = useMediaQuery(PHONE_USAGE_LAYOUT);
  return phone && !props.settings ? null : <ConnectedMeter key={props.id} {...props} />;
}

// Tab switches may emit visibilitychange and focus together. Returning to
// a separate window can emit only focus, even if the active key changed.
export function observeMeter(read: (foreground: boolean) => void, poll: boolean) {
  let lastVisible = -Infinity;
  let lastRead = -Infinity;
  const refresh = () => {
    lastRead = performance.now();
    read(true);
  };
  const onVisibility = () => {
    lastVisible = document.visibilityState === "visible" ? performance.now() : -Infinity;
    refresh();
  };
  const onBlur = () => { lastVisible = -Infinity; };
  const onFocus = () => { if (performance.now() - lastVisible >= 1000) refresh(); };
  refresh();
  const timer = poll ? setInterval(() => {
    if (!document.hidden && performance.now() - lastRead >= 30_000) read(false);
  }, 60_000) : undefined;
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("blur", onBlur);
  window.addEventListener("focus", onFocus);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("focus", onFocus);
  };
}

function ConnectedMeter({id,model,settings=false}: MeterProps) {
  const [seq,refresh]=useState(0);
  const [meter,setMeter]=useState<Meter|null>();
  const [balance, setBalance] = useState<{ amounts: Amount[]; at: number }>();
  const [open,setOpen]=useState(false);
  const [suspended, setSuspended] = useState(false);
  const [draft, setDraft] = useState<EstimateDraft>();
  useEffect(() => {
    const query = "?provider=" + encodeURIComponent(id);
    const options = {cache: "no-store", timeoutMs: 15_000} as const;
    let request = 0;
    let previous: Meter | undefined;
    async function read(foreground: boolean, retried = false): Promise<void> {
      if (document.visibilityState === "hidden") {
        request++;
        setSuspended(true);
        return;
      }
      if (foreground && previous) setSuspended(true);
      const ticket = ++request;
      const next = await api<Meter>("/api/web/meter" + query, options).catch(() => null);
      if (ticket !== request) return;
      setSuspended(false);
      if (!next?.id || !Array.isArray(next.models) || !next.all) {
        previous = undefined;
        setMeter(null);
        setBalance({amounts: [], at: Date.now()});
        return;
      }
      setDraft(current => current?.ledger === next.id ? current : undefined);
      setMeter(next);
      // Only recheck a provider on demand, after returning or when usage changes.
      const changed = previous?.id !== next.id || previous.all.calls !== next.all.calls;
      previous = next;
      if (!available(id) || (!foreground && !changed)) return;
      setBalance(undefined);
      const value = await api<{ledger: string; amounts: Amount[]}>("/api/web/balance" + query, options)
        .catch(error => lostConnection(error) ? "disconnected" as const : null);
      if (ticket !== request) return;
      if (value === "disconnected" || (value?.ledger && value.ledger !== next.id)) {
        previous = undefined;
        setMeter(null);
        setBalance({amounts: [], at: Date.now()});
        if (value !== "disconnected" && !retried) await read(false, true);
        return;
      }
      setBalance({amounts: value?.ledger === next.id && Array.isArray(value.amounts) ? value.amounts : [], at: Date.now()});
    }
    setMeter(undefined);
    setBalance(undefined);
    const stop = observeMeter(read, settings);
    return () => { request++; stop(); };
  }, [seq, id, settings]);
  // Keep an unsaved estimate mounted across tab changes, but hide the previous
  // key's figures until we have verified which ledger is active.
  const panel = <Panel draft={draft} setDraft={setDraft} suspended={suspended} settings={settings} open={open} setOpen={setOpen} key={meter?.id ?? "pending"}
    id={id} model={model} meter={meter} balances={balance?.amounts} balanceAt={balance?.at}
    reload={() => refresh(v => v + 1)} />;
  if (!settings) return panel;
  return <div className="relative">
    {suspended && <div role="status" className="absolute inset-x-3 top-1 text-sm text-ink-secondary">{t("planUsage.loading")}</div>}
    {panel}
  </div>;
}
