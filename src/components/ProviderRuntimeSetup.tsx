import { useRef, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { api, type InstanceInfo } from "@/state/store";
import { useStoreDispatch } from "@/state/store-select";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";

export function ProviderRuntimeSetup({ instance, local, className }: { instance: InstanceInfo; local: boolean; className?: string }) {
  const dispatch = useStoreDispatch();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const cancelled = useRef(false);
  const path = `/api/instances/${encodeURIComponent(instance.instanceId)}/install-sdk`;
  const grok = instance.snapshot.sdkSetup === "grok";
  const installable = local && instance.snapshot.sdkSetup === "claude";
  async function install() {
    cancelled.current = false;
    setBusy(true);
    setFailed(false);
    try {
      const result = await api<{ instances: InstanceInfo[] }>(path, { method: "POST" });
      dispatch({ type: "instances", instances: result.instances });
    } catch { setFailed(!cancelled.current); }
    finally { setBusy(false); }
  }
  return (
    <div className={cn("space-y-2", className)}>
      <p className="text-[12px] leading-relaxed text-ink-secondary">
        {t(grok ? "engineSetup.sdk.grokOperator" : installable ? "engineSetup.sdk.claudeDownload" : "engineSetup.sdk.claudeOperator")}
      </p>
      {installable && <button type="button" className="ui-button ui-button-primary" disabled={busy} aria-busy={busy} onClick={() => void install()}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
        {t(busy ? "engineSetup.serverInstalling" : "engineSetup.sdk.install")}
      </button>}
      {busy && <button type="button" className="ui-button ui-button-ghost" onClick={() => {
        cancelled.current = true;
        void api(path + "/cancel", { method: "POST" }).catch(() => { cancelled.current = false; setFailed(true); });
      }}>{t("common.cancel")}</button>}
      {failed && <p className="text-[12px] text-danger" role="alert">{t("engineSetup.sdk.failed")}</p>}
    </div>
  );
}
