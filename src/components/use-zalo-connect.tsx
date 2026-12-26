import { slipRequest, zaloFinanceCommand, zaloOrdersCommand, zaloReportCommand, zaloSetupCommand } from "../../shared/zalo-command.mjs";
import { lazy, Suspense, useEffect, useState } from "react";
import { localSetupImport } from "@/lib/setup-import";
import type { ZaloAttention } from "@/lib/zalo-shop-client";
import { t } from "@/lib/i18n";
const Dialog = lazy(() => import("./ZaloConnectDialog"));
const Panel = lazy(() => import("./ZaloShopPanel"));

export function useZaloConnect(draftId: string, eligible: boolean, cloud: boolean, web: boolean) {
  const desktop = !web && localSetupImport(cloud);
  const allowed = eligible && (desktop || web);
  const hosted = web ? import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" : !!window.ogb?.personalAccount?.zaloShop;
  const [target,setTarget] = useState<{id:string;intent:string;orders:boolean;review?:ZaloAttention}>();
  useEffect(() => {
    if (!allowed || target?.id !== draftId) setTarget(undefined);
  }, [allowed, target, draftId]);
  const close=()=>setTarget(undefined);
  const open=allowed ? ()=>setTarget({id:draftId,intent:"",orders:false}) : undefined;
  const dialog = allowed && target?.id === draftId && <Suspense fallback={<span role="status">{t("zaloConnect.checking")}</span>}>
    {hosted ? <Panel review={target.review} web={web} intent={target.intent} close={close}/> :
      <Dialog initialOrders={target.orders} desktop={desktop} close={close}/>}
  </Suspense>;
  const command=(text:string)=>{
    if(!open)return false;
    if(zaloSetupCommand(text)){open();return true;}
    if(!slipRequest(text)&&!zaloOrdersCommand(text)&&!(hosted && /\bzalo\b/i.test(text) && (zaloFinanceCommand(text)||zaloReportCommand(text))))return false;
    setTarget({id:draftId,intent:text,orders:true});
    return true;
  };
  const review=hosted && allowed && !target ? (item:ZaloAttention)=>setTarget({id:draftId,intent:"",orders:true,review:item}) : undefined;
  return {open,command,dialog,review};
}
