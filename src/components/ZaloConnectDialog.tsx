import { ActionIcon } from "@/components/ActionIcon";
import "./zalo-type.css";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppMark } from "./ServiceIcon";
import { zaloMark } from "../../shared/zalo-mark.mjs";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { activeLocale, t } from "@/lib/i18n";
import { localSetupImport } from "@/lib/setup-import";
import { api } from "@/state/api";
import { ZaloOwnerDiscovery } from "./ZaloOwnerDiscovery";
import { ZaloAccessNotice } from "./ZaloAccessNotice";
import { ZaloOaPilot } from "./ZaloOaPilot";
import { ZaloSandbox } from "./ZaloSandbox";

const Orders = lazy(() => import("./ZaloOrderDesk").then(m=>({default:m.ZaloOrderDesk})));

type Pilot = { enabled?: boolean; ownerDiscoveryPilot?: boolean; approvedSendPilot?: boolean; ownerRuntimePilot?: boolean };

export default function ZaloConnectDialog({ desktop, close, initialOrders }: { desktop: boolean; close: () => void; initialOrders?: boolean }) {
  const [orders, setOrders] = useState(initialOrders ? true : undefined);
  const ref = useRef<HTMLDivElement>(null);
  useModalDialog(ref, close);
  const [pilot, setPilot] = useState<Pilot>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const local = !initialOrders && desktop && localSetupImport(false) && ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  useEffect(() => {
    if (!local) return;
    const controller = new AbortController();
    void api<Pilot>("/api/zalo-official/probe", {
      method: "GET", mode: "same-origin", cache: "no-store", redirect: "error", timeoutMs: 8000, signal: controller.signal,
    }).then(value => {
      if (!controller.signal.aborted) setPilot(value);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [local, attempt]);
  return createPortal(<div ref={ref} role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby="zalo-connect-title"
    className="ui-scrim pointer-events-auto fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-6">
    <div className={"ui-modal flex max-h-[90dvh] w-full flex-col gap-3 p-4 text-ink " + (orders ? "max-w-6xl" : "max-w-xl")}>
      <div className="flex items-center justify-between gap-3">
        <AppMark logo={zaloMark} className="size-10" />
        <h2 id="zalo-connect-title" className="min-w-0 flex-1 font-semibold tracking-[-0.01em]">{t("zaloConnect.title")}</h2>
        <button className="ui-button ui-button-ghost min-h-11" type="button" onClick={close} title={t("common.close")}><ActionIcon label={t("common.close")} name="X" /></button>
      </div>
      <div className="min-h-0 overflow-y-auto">
        {orders!==undefined && <div hidden={!orders}><Suspense fallback={<p role="status">{t("zaloConnect.checking")}</p>}>
          <Orders back={()=>setOrders(false)} />
        </Suspense></div>}
        <div hidden={orders}>
        {local && <ZaloAccessNotice />}
        {local && failed && <><p role="alert">{t("zaloConnect.failed")}</p>
          <button type="button" className="ui-button" onClick={() => { setFailed(false); setAttempt(v => v + 1); }}>{t("zaloConnect.retry")}</button></>}
        {local && !pilot && !failed && <p role="status">{t("zaloConnect.checking")}</p>}
        {local && pilot?.enabled === true && pilot.ownerDiscoveryPilot === true
          ? <ZaloOwnerDiscovery approvedSendPilot={pilot.approvedSendPilot === true} ownerRuntimePilot={pilot.ownerRuntimePilot === true} />
          : null}
        {local && <ZaloOaPilot />}
        {!orders && (initialOrders || activeLocale()==="vi") && <button type="button" className="ui-button mb-3 min-h-11" onClick={()=>setOrders(true)}>Thử quản lý 100 đơn hàng</button>}
        {(!local || failed || (pilot && (!pilot.enabled || !pilot.ownerDiscoveryPilot))) && <>
          {!local && <p role="status">{t("zaloConnect.demoOnly")}</p>}<ZaloSandbox initialChannel="bot" /></>}
        </div>
      </div>
    </div>
  </div>, document.body);
}
