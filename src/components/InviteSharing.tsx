import { useState } from "react";
import { Check, Link2, Share2 } from "lucide-react";
import { useCopyFeedback } from "@/lib/copy-text";
import { activeLocale } from "@/lib/i18n";
import { inviteEdition } from "../../shared/friend-invite";

export function InviteSharing({ link, code }: { link: string; code: string }) {
  const { state, copy } = useCopyFeedback(link);
  const [failed, setFailed] = useState(false);
  const ui = inviteEdition(activeLocale()).strings;
  const canShare = typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare({ url: link }));
  const offset = link.indexOf(code);
  const button = "ui-button ui-button-pill min-h-11 max-w-full whitespace-normal";
  async function share() {
    setFailed(false);
    try {
      await navigator.share({ url: link });
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) setFailed(true);
    }
  }
  return <div className="flex min-w-0 flex-col gap-3 border-t border-hairline pt-4">
    <code dir="ltr" className="select-all rounded-lg bg-inset px-2 py-2.5 text-center font-mono text-[13px] leading-5 text-ink-secondary [overflow-wrap:anywhere]">
      {link.slice(0, offset)}<wbr /><strong className="whitespace-nowrap font-semibold text-ink">{code}</strong>{link.slice(offset + code.length)}
    </code>
    <div className="flex flex-wrap items-center justify-center gap-2">
      <button type="button" className={button + " ui-button-primary"} onClick={() => { setFailed(false); copy(); }}>
        {state === "copied" ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
        <span aria-live="polite">{state === "copied" ? ui.copied : state === "failed" ? ui.copyFailed : ui.copy}</span>
      </button>
      {canShare && <button type="button" className={button + " ui-button-ghost"} onClick={() => void share()}>
        <Share2 size={16} aria-hidden="true" />{ui.share}
      </button>}
    </div>
    {failed && <p role="status" className="text-[13px] text-ink-secondary">{ui.shareFailed}</p>}
  </div>;
}
