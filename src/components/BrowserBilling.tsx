import { useState } from "react";
import { api } from "@/state/api";
import { activeLocale } from "@/lib/i18n";
import providers from "../../shared/browser-providers.json";

const billing:Record<string,string>={
  openai:"https://platform.openai.com/settings/organization/billing/overview",
  openrouter:"https://openrouter.ai/settings/credits",
  anthropic:"https://platform.claude.com/spending/billing",
  deepseek:"https://platform.deepseek.com/usage",
  gemini:"https://aistudio.google.com/usage",
};
type Amount={currency:"USD"|"CNY";kind:"credit"|"key";value:number};

export function BrowserBilling({id}:{id:string}){
  const [busy,setBusy]=useState(false);
  const [balances,setBalances]=useState<Amount[]>();
  const vi=activeLocale()==="vi";
  const service=providers.find(p=>p.id===id);
  if(!service)return null;
  async function refresh(){
    setBusy(true);
    setBalances(undefined);
    try {
      const result=await api<{amounts:Amount[]}>("/api/web/balance?provider="+encodeURIComponent(id));
      setBalances(result.amounts);
    } catch {setBalances([]);}
    finally {setBusy(false);}
  }
  return <div data-web-billing={id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-secondary">
    {["deepseek","openrouter","kimi"].includes(id) &&
      <button type="button" className="min-h-10 text-accent hover:underline" disabled={busy} onClick={()=>void refresh()}>
        {busy?"…":vi?"Xem số dư":"Check balance"}
      </button>}
    <a className="inline-flex min-h-10 items-center text-accent hover:underline" href={billing[id] || new URL(service.keys).origin+"/"}
      target="_blank" rel="noreferrer noopener">
      {id==="openai"?(vi?"Xem số dư API OpenAI":"View OpenAI API balance"):
        service.service+(billing[id]?(vi?" · Thanh toán":" · Billing"):(vi?" · Tài khoản":" · Console"))} ↗
    </a>
    {id==="openai" && <span>{vi?"Mở menu model trong chat để xem mức dùng và ước tính số dư.":"Open the model menu in chat to view usage and estimate your balance."}</span>}
    <span role="status" className="flex flex-wrap gap-2">
      {balances?.map(b=><bdi className="font-medium text-ink" key={b.kind+b.currency}>
        {b.kind==="key"?(vi?"Hạn mức khóa còn lại":"Key limit left"):(vi?"Số dư":"Credits")} · {" "}
        {new Intl.NumberFormat(vi?"vi-VN":"en-US",{style:"currency",currency:b.currency,currencyDisplay:"code",maximumFractionDigits:6}).format(b.value)}
      </bdi>)}
      {balances?.length===0 && (vi?"Không đọc được số dư. Hãy kiểm tra tại nhà cung cấp.":"Balance unavailable. Check your provider account.")}
    </span>
  </div>;
}
