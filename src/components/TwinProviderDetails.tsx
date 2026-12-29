import { useId, useState } from "react";
import { SettingsFoldRow } from "./SettingsPrimitives";
import { t } from "@/lib/i18n";

export function TwinProviderDetails({ provider, model, desktop, local, composing }: {
  provider: string;
  model: string;
  desktop?: boolean;
  local: boolean;
  composing: boolean;
}) {
  const panelId=useId();
  const [open,setOpen]=useState(false);
  return <div className="min-w-0 text-(length:--sb-detail) text-ink-secondary [overflow-wrap:anywhere]">
    <SettingsFoldRow id="twin-provider" title={provider+" · "+model}
      open={open} panelId={panelId} onToggle={()=>setOpen(value=>!value)}>
      <p>{desktop ? t("settings.aiTwin.memoryDisclosure", {provider,model}) : t("settings.aiTwin.previewDisclosure", {provider,model})}</p>
      {local && <p>{t("localMemory.draft", {provider})}</p>}
    </SettingsFoldRow>
    {local && composing && <p>{t("localMemory.twinSharing")}</p>}
  </div>;
}
