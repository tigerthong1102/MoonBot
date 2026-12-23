import type { ReactNode } from "react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { SettingsMark, StatusDot } from "./SettingsPrimitives";

/** Shared by desktop engines and the hosted browser workspace. */
export function ProviderSettingsRow({ id, ready, compact, open, onToggle, mark, name, status, extra, children }: {
  id: string; ready: boolean; compact: boolean; open: boolean; onToggle(): void;
  mark: ReactNode; name: string; status: { tone: "success" | "warning" | null; text: string };
  extra?: ReactNode; children: ReactNode;
}) {
  const short = compact && !ready && !status.tone;
  return <>
    <div data-simple-engine={id} className={cn("flex items-center gap-3 px-4", short ? "min-h-11 py-1.5" : "min-h-16 py-3")}>
      <SettingsMark>{mark}</SettingsMark>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="min-w-0 [overflow-wrap:anywhere] sm:truncate text-[14px] leading-5 text-ink" dir="auto">{name}</span>
        {!short && <span className="min-w-0 [overflow-wrap:anywhere] sm:truncate text-[13px] leading-[18px] text-ink-secondary">
          <StatusDot tone={status.tone} />{status.text}{extra}
        </span>}
      </span>
      <button type="button" aria-expanded={open} className="ui-button ms-1 max-w-[48%] shrink-0 whitespace-normal" onClick={onToggle}>
        {t(open ? "common.close" : ready ? "settings.simple.ai.manage" : "settings.simple.ai.setUp")}
      </button>
    </div>
    {open && <div data-provider-fold={id} className="min-w-0 px-4 pb-4 pt-3 sm:ps-[60px]">{children}</div>}
  </>;
}
