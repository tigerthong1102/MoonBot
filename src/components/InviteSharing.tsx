import { Fragment, useState } from "react";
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
  const button = "ui-icon-button size-12 shrink-0 rounded-full";
  const copyLabel = state === "copied" ? ui.copied : ui.copy;
  async function share() {
    setFailed(false);
    try {
      await navigator.share({ url: link });
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) setFailed(true);
    }
  }
  return <div className="flex min-w-0 flex-col gap-3 border-t border-hairline pt-4">
    <code dir="ltr" className="select-all rounded-lg bg-inset px-2 py-2.5 text-center font-mono text-[13px] leading-[1.5] text-ink-secondary [overflow-wrap:anywhere]">
      {link.slice(0, offset).split(/(?<=\.|\/\/)/).map((part, i) => <Fragment key={i}>{part}<wbr /></Fragment>)}
      <strong className="inline-block max-w-full font-semibold text-ink">{code}</strong>{link.slice(offset + code.length)}
    </code>
    <div className="flex flex-wrap items-center justify-center gap-2">
      <button type="button" title={copyLabel} className={button + " bg-ink text-card"} onClick={() => { setFailed(false); copy(); }}>
        {state === "copied" ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
        <span className="sr-only" aria-live="polite">{copyLabel}</span>
      </button>
      {canShare && <button type="button" title={ui.share} className={button + " bg-inset text-ink"} onClick={() => void share()}>
        <Share2 size={19} aria-hidden="true" /><span className="sr-only">{ui.share}</span>
      </button>}
    </div>
    {(failed || state === "failed") && <p role="status" className="text-[13px] text-ink-secondary">
      {failed ? ui.shareFailed : ui.copyFailed}
    </p>}
  </div>;
}
