import { Select } from "./Select";
import {useState} from "react";
import {t} from "@/lib/i18n";
import {api} from "@/state/api";
import type {Bot,BotAnnouncement} from "@/state/store";
import {useStoreActions,useStoreSelector} from "@/state/store-select";

type Route="imageModelSelection"|"webBackupModel";
export function BrowserModelRoutes({bot,onStart}:{bot:Bot;onStart?:()=>void}) {
  const instances=useStoreSelector(s=>s.instances);
  const {dispatch,flushBotPatches}=useStoreActions();
  const [status,setStatus]=useState<"idle"|"saving"|"saved"|"failed">("idle");
  const disabled=bot.busy || status==="saving";
  async function change(key:Route,value:string){
    if(disabled)return;
    const i=value.indexOf(":");
    const entry=i<1?null:{instanceId:value.slice(0,i),model:value.slice(i+1)};
    onStart?.();
    setStatus("saving");
    try{
      await flushBotPatches(bot.id);
      const {bot:updated}=await api<{bot:BotAnnouncement}>("/api/bots/"+encodeURIComponent(bot.id),{
        method:"PATCH",body:JSON.stringify({[key]:entry}),
      });
      dispatch({type:"botPatched",bot:updated});
      setStatus("saved");
    }catch{setStatus("failed");}
  }
  return <div data-browser-routes="" className="grid min-w-0 gap-3 text-sm">
    {(["imageModelSelection","webBackupModel"] as const).map(key=>{
      const picture=key==="imageModelSelection";
      const current=bot[key];
      const value=current ? current.instanceId+":"+current.model:"";
      const options=instances.flatMap(i=>i.models.options.filter(m=>picture ?
        (m as {webImageInput?:boolean}).webImageInput :
        i.instanceId===bot.modelSelection.instanceId && m.id!==bot.modelSelection.model
      ).map(m=>({id:i.instanceId+":"+m.id,label:i.displayName+" · "+m.id})));
      if(!options.length&&!current) return null;
      return <label key={key} className="grid min-w-0 gap-1">
        <span>{picture?t("model.imageRoute.title"):t("settings.ai.backupModel")}</span>
        <span dir="ltr" className="relative block min-w-0">
        <Select native size="lg" dir="ltr" data-browser-route={key} disabled={disabled} value={value}
          className="w-full max-w-full"
          onChange={e=>void change(key,e.target.value)}>
          <option value="">{picture?t("model.imageRoute.same"):t("browserNotice.off")}</option>
          {current&&!options.some(o=>o.id===value)&&<option value={value} disabled>{t("model.imageRoute.unavailable",{model:current.model})}</option>}
          {options.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
        </span>
        <span className="text-[13px] leading-5 text-ink-secondary">{picture?t("browserNotice.picture"):t("browserNotice.fallback")}</span>
      </label>;
    })}
    {status==="failed" && <p role="alert" className="text-danger">{t("settings.features.error")}</p>}
    {status==="saved" && <p role="status">{t("common.saved")}</p>}
  </div>;
}
