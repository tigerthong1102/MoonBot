import { useState } from "react";
import { Check, Copy, X } from "lucide-react";
import { useCopyFeedback } from "@/lib/copy-text";
import { t } from "@/lib/i18n";

export const addressPreview = (value: string): string => {
  if (value.length <= 3) return "…";
  if (value.length < 10) return `${value.slice(0, 3)}…`;
  if (value.length < 17) return `${value.slice(0, 4)}…${value.slice(-3)}`;
  return `${value.slice(0, 10)}…${value.slice(-6)}`;
};

export function ConnectionDetail({ label, value }: { label: string; value: string }) {
  const [revealed, setRevealed] = useState(false);
  const { state: copyState, copy } = useCopyFeedback(value);

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-inset px-3 py-2 text-start">
      <div className="min-w-0 flex-[1_1_9rem] [overflow-wrap:anywhere] max-sm:basis-full">
        <div className="text-[11px] font-medium text-ink-secondary">{label}</div>
        <bdi data-pairing-address="" dir="ltr" className="mt-0.5 block font-mono text-[12px] text-ink">
          {revealed ? value : addressPreview(value)}
        </bdi>
      </div>
      <button
        type="button"
        aria-expanded={revealed}
        onClick={() => setRevealed((current) => !current)}
        className="max-w-full rounded px-2 py-1 text-[12px] [overflow-wrap:anywhere] max-sm:min-h-11 max-sm:min-w-11 text-ink-secondary hover:bg-control hover:text-ink"
      >
        {t(revealed ? "connectionDetail.hide" : "connectionDetail.reveal")}
      </button>
      <button
        type="button"
        onClick={copy}
        aria-label={copyState === "failed" ? t("common.copyFailed") : t("connectionDetail.copy", { label })}
        className="inline-flex shrink-0 items-center justify-center rounded p-1.5 max-sm:min-h-11 max-sm:min-w-11 text-ink-secondary hover:bg-control hover:text-ink"
      >
        {copyState === "copied" ? <Check size={13} className="text-success" /> : copyState === "failed" ? <X size={13} className="text-danger" /> : <Copy size={13} />}
      </button>
    </div>
  );
}
