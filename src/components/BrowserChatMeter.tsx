import { useEffect, useRef, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { api } from "@/state/api";
import { activeLocale, t } from "@/lib/i18n";

type Amount = {currency:"USD"|"CNY";kind:"credit"|"key";value:number};
type Counts = {calls:number;measured:number;input:number;output:number;cached:number;reasoning:number;searches:number;priced:number;nanos:number};
type Limit = {unit:"requests"|"tokens"|"input-tokens"|"output-tokens";cap:number;left:number;until:number|null};
type Model = Counts & {model:string;at:number;limits:Limit[]};
type Meter = {id:string;since:number;all:Counts;models:Model[]};
type Baseline = {usd:number;nanos:number;unpriced:number};
const vi=()=>activeLocale()==="vi";
const copy=(en:string,vn:string)=>vi()?vn:en;
const locale=()=>vi()?"vi-VN":"en-US";
const amount=(value:number,currency="USD")=>new Intl.NumberFormat(locale(),{style:"currency",currency,
  currencyDisplay:"code",maximumFractionDigits:Math.abs(value)<1?8:6}).format(value);
const number=(value:number)=>value.toLocaleString(locale());
const time=(at:number)=>new Date(at).toLocaleString(locale(),{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit"});
const available=(id:string)=>["deepseek","openrouter","kimi"].includes(id);
const left=(b:Amount)=>b.kind==="key"?copy("Key limit left","Hạn mức khóa còn lại"):copy("Balance","Số dư");
const unpriced=(v:Counts)=>v.calls-v.priced;

function prior(key:string):Baseline|null {
  try {
    const b=JSON.parse(sessionStorage.getItem(key)??"null");
    return b && Number.isFinite(b.usd) && Number.isSafeInteger(b.nanos) && Number.isSafeInteger(b.unpriced)?b:null;
  } catch {return null;}
}

function Windows({row}:{row:Model}) {
  const labels={"requests":copy("Requests","Lượt gọi"),tokens:"Token","input-tokens":copy("Input","Đầu vào"),"output-tokens":copy("Output","Đầu ra")};
  return <div className="space-y-1">
    <span>{copy("Last reply","Phản hồi gần nhất")} · {time(row.at)}</span>
    {row.limits.map(x=><div key={x.unit}>
      <div className="flex flex-wrap justify-between gap-x-2">
        <span>{labels[x.unit]} · {copy("remaining at last reply","còn sau phản hồi")}</span>
        <bdi className="font-medium text-ink">{number(x.left)} / {number(x.cap)}</bdi>
      </div>
      <div aria-hidden className="my-1 h-1 overflow-hidden rounded-full bg-ink/10">
        <div className={x.left/x.cap<.1?"h-full bg-warning":"h-full bg-accent"} style={{width:x.left*100/x.cap+"%"}}/>
      </div>
      {x.until && <div>{copy("Reset","Đặt lại")} · {time(x.until)}</div>}
    </div>)}
  </div>;
}

function Summary({row,id}:{row:Counts;id:string}){
  return <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2">
    {[
      [copy("API responses","Phản hồi API"),number(row.calls)],
      ...(row.measured?[[copy("Input tokens","Token đầu vào"),number(row.input)],[copy("Output tokens","Token đầu ra"),number(row.output)]]:[]),
      ...(row.cached?[[copy("Of which cached","Trong đó đã lưu đệm"),number(row.cached)]]:[]),
      ...(row.reasoning?[[copy("Reasoning tokens","Token suy luận"),number(row.reasoning)]]:[]),
      ...(row.searches?[[copy("Web searches","Lượt tìm trên web"),number(row.searches)]]:[]),
      ...(row.priced?[[id!=="openai"?copy("Reported cost","Phí hãng báo"):copy("Estimated cost","Phí ước tính"),amount(row.nanos/1e9)]]:[]),
    ].map(([k,v])=><div key={k} className="contents"><span>{k}</span><bdi className="text-end font-medium text-ink">{v}</bdi></div>)}
    {row.calls>row.measured && <span className="col-span-2">{copy("Responses without token counts","Phản hồi thiếu số token")} · {number(row.calls-row.measured)}</span>}
    {!!unpriced(row) && <span className="col-span-2">{copy("Responses without prices","Phản hồi chưa có giá")} · {number(unpriced(row))}</span>}
  </div>;
}

// A local reference is optional. Never send it to the provider or our server.
// An opaque ledger ID keeps the reference separate after key/account changes.
function Panel({id,model,meter,balances,reload,open,setOpen}:{open:boolean;setOpen:(next:boolean)=>void;id:string;model:string;meter:Meter|null|undefined;balances?:Amount[];reload:()=>void}) {
  const content=useRef<HTMLDivElement>(null);
  const [edit,setEdit]=useState(false);
  const [error,setError]=useState(false);
  useEffect(()=>{
    if(!open)setEdit(false);
    if(edit&&open)content.current?.querySelector("input")?.focus();
  },[open,edit]);
  const key="startupbot:chat-estimate:"+meter?.id;
  const [start,setStart]=useState(()=>meter&&id==="openai"?prior(key):null);
  const current=meter?.models.find(m=>m.model===model);
  const total=meter?.all;
  const balance=balances?.[0];
  const pending=meter===undefined || (available(id)&&balances===undefined);
  const cost=id==="openai"?copy("Est. cost","Phí ước tính"):copy("Cost","Chi phí");
  const title=copy("API usage","Mức dùng API");
  const estimate=start&&total&&start.nanos<=total.nanos&&start.unpriced===unpriced(total)?start.usd-(total.nanos-start.nanos)/1e9:null;
  const heading=balance?left(balance)+" · "+amount(balance.value,balance.currency):
    estimate!==null?copy("Est. balance","Số dư ước tính")+" · "+amount(estimate):
    total?.priced?(unpriced(total)?copy("Partial cost","Phí một phần"):cost)+" · "+amount(total.nanos/1e9):
    total?.measured?number(total.input+total.output)+" tokens":title;
  const refresh=copy("Refresh usage","Làm mới mức dùng");
  return <div data-chat-meter={id} className="shrink-0 border-b border-ink/10 px-3 text-[13px] leading-5 text-ink-secondary tabular-nums [overflow-wrap:anywhere]"
    onKeyDown={e=>{if(e.key!=="Escape")e.stopPropagation();}}>
    <div className="flex items-center gap-1">
      <button type="button" aria-expanded={open} data-chat-meter-toggle className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-1 text-start hover:text-ink" onClick={()=>setOpen(!open)}>
        <span className="font-medium text-ink" role="status">{heading}</span>
        <ChevronDown size={15} aria-hidden className={open?"shrink-0 rotate-180":"shrink-0"}/>
      </button>
      <button type="button" title={refresh} aria-label={refresh} disabled={pending} onClick={reload} className="grid size-10 shrink-0 place-items-center rounded-lg hover:bg-ink/5">
        <RefreshCw aria-hidden size={14} className={pending?"motion-safe:animate-spin":""}/>
      </button>
    </div>
    {open && <div ref={content} className="max-h-[min(210px,31dvh)] space-y-2 overflow-y-auto overscroll-contain pb-3 pe-1 text-[12px]">
      {balances?.slice(1).map(b=><div key={b.kind+b.currency}>{left(b)} · <bdi>{amount(b.value,b.currency)}</bdi></div>)}
      {!(available(id)&&balances?.some(b=>b.kind==="credit")) && <p>{available(id)?(balances===undefined?copy("Checking balance…","Đang kiểm tra số dư…"):copy("Account balance unavailable","Chưa đọc được số dư tài khoản")):
        copy("This API key cannot show the account balance.","Khóa API này không cho xem số dư tài khoản.")}</p>}
      {meter===undefined && <p>{copy("Loading usage…","Đang tải mức dùng…")}</p>}
      {meter && total && <>
        <div className="font-medium text-ink" dir="auto">{model}</div>
        {current?<><Summary row={current} id={id}/><Windows row={current}/></>:<p>{copy("No recent chat data for this model","Chưa có dữ liệu chat gần đây cho model này")}</p>}
        <div className="border-t border-ink/10 pt-2">
          <div className="font-medium text-ink">{copy("This key in web chat","Khóa này trong chat web")}</div>
          <div>{copy("Since","Từ")} {time(meter.since)}</div>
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
            try {sessionStorage.setItem(key,JSON.stringify(b));setStart(b);content.current?.scrollTo(0,0);setEdit(false);setError(false);}catch{setError(true);}
          }}>
            <label className="block">{copy("Current balance in USD · this tab only","Số dư hiện tại bằng USD · chỉ lưu trong tab này")}
              <input name="usd" inputMode="decimal" autoComplete="off" placeholder="0.00" required maxLength={18} className="mt-1 block min-h-10 w-full min-w-0 rounded-lg border border-ink/20 bg-transparent px-2 text-[16px] text-ink"/>
            </label>
            {error && <p role="alert">{copy("Could not save. Check the amount and tab storage.","Chưa lưu được. Kiểm tra số tiền và bộ nhớ tab.")}</p>}
            <button className="min-h-10 pe-4 font-medium text-accent" type="submit">{copy("Save estimate","Lưu ước tính")}</button>
            <button className="min-h-10" type="button" onClick={()=>setEdit(false)}>{copy("Cancel","Hủy")}</button>
          </form>:<div className="flex flex-wrap gap-x-4">
            <button className="min-h-10 text-accent" type="button" onClick={()=>{setError(false);setEdit(true);}}>{start?copy("Update balance","Cập nhật số dư"):copy("Estimate remaining balance","Ước tính số dư còn lại")}</button>
            {start && <button type="button" className="min-h-10" onClick={()=>{try{sessionStorage.removeItem(key);setStart(null);}catch{setError(true);}}}>{copy("Clear","Xóa")}</button>}
          </div>}
        </>}
      </>}
      {meter===null && <p role="alert">{copy("Usage unavailable. Try refreshing.","Chưa đọc được mức dùng. Hãy làm mới.")}</p>}
    </div>}
  </div>;
}

export function BrowserChatMeter({id,model}:{id:string;model:string}) {
  const [seq,refresh]=useState(0);
  const [meter,setMeter]=useState<Meter|null>();
  const [balances,setBalances]=useState<Amount[]>();
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    let live=true;
    const query="?provider="+encodeURIComponent(id);
    setMeter(undefined);setBalances(undefined);
    void api<Meter>("/api/web/meter"+query).then(v=>{if(live)setMeter(v);},()=>{if(live)setMeter(null);});
    if(available(id))void api<{amounts:Amount[]}>("/api/web/balance"+query).then(v=>{if(live)setBalances(v.amounts);},()=>{if(live)setBalances([]);});
    return ()=>{live=false;};
  },[seq,id]);
  return <Panel open={open} setOpen={setOpen} key={meter?.id??"pending"} id={id} model={model} meter={meter} balances={balances} reload={()=>refresh(v=>v+1)}/>;
}
