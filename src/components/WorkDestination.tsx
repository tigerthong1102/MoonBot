import { useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { t } from "@/lib/i18n";
import { Layer } from "./Layer";

export interface Destination {
  key: string;
  title: string;
  detail?: string;
  disabled?: boolean;
  choose: () => Promise<void> | void;
}

export function WorkDestination({ title, choices, close, preview }: { title: string; preview?: string; choices: Destination[]; close: () => void }) {
  return <Layer modal><Picker title={title} preview={preview} choices={choices} close={close} /></Layer>;
}

function Picker({ title, choices, close, preview }: { title: string; preview?: string; choices: Destination[]; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useModalDialog(ref, () => { if (!busy) close(); });
  const visible = choices.filter(item => item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  async function choose(item: Destination) {
    if (busy || item.disabled) return;
    setBusy(true);
    setError(false);
    try {
      await item.choose();
      close();
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  return (
    <div className="ui-scrim fixed inset-0 z-[100] flex items-center justify-center p-4"
      onMouseDown={e => { if (e.target === e.currentTarget && !busy) close(); }}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-label={title} aria-modal="true"
        className="ui-modal flex max-h-[82dvh] w-full max-w-sm flex-col gap-3 p-4" onKeyDown={e => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-[16px] font-semibold text-ink">{title}</h2>
          <button type="button" aria-label={t("common.close")} onClick={close} disabled={busy}
            className="rounded-full p-2 hover:bg-control"><X size={16} /></button>
        </div>
        {preview && <p dir="auto" className="line-clamp-3 rounded-lg bg-inset px-3 py-2 text-[13px] text-ink-secondary">{preview}</p>}
        {choices.length > 5 && <label className="flex items-center gap-2 rounded-lg bg-inset px-3 text-ink-secondary">
          <Search size={16} />
          <input type="search" value={query} onChange={e => setQuery(e.target.value)}
            placeholder={t("sidebar.search")} aria-label={t("sidebar.search")} className="min-w-0 flex-1 bg-transparent py-2 text-[14px] text-ink" />
        </label>}
        <div className="min-h-0 divide-y divide-hairline overflow-y-auto" aria-busy={busy}>
          {visible.map(item => <button key={item.key} type="button" disabled={busy || item.disabled}
            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-control disabled:opacity-50"
            onClick={() => void choose(item)}>
            <span dir="auto" className="min-w-0 flex-1 truncate text-[14px] text-ink">{item.title}</span>
            {item.detail && <span className="text-[12px] text-ink-secondary">{item.detail}</span>}
          </button>)}
          {!visible.length && <p className="py-2 text-[13px] text-ink-secondary">{t("chat.find.noResults")}</p>}
        </div>
        {error && <p role="alert" className="text-[13px] text-danger">{t(preview ? "chat.conversationGone" : "skills.library.unavailable")}</p>}
      </div>
    </div>
  );
}
