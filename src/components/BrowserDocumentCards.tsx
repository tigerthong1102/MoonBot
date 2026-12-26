import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { FileTypeIcon } from "./FileTypeIcon";

export function SentDocuments({ files }: { files: { name: string; text: string }[] }) {
  const [selected, select] = useState<number>();
  const file = selected === undefined ? undefined : files[selected];
  return (
    <div data-sent-documents="" className="my-1 flex max-w-full flex-wrap justify-end gap-2 text-ink">
      {files.map(({name}, i) => <DocumentCard key={i} name={name} preview={() => select(i)} />)}
      {file && <DocumentPreview {...file} onClose={() => select(undefined)} />}
    </div>
  );
}

export function DocumentCard({ name, preview, remove }: { name: string; preview: () => void; remove?: () => void }) {
  const extension = /\.([a-z0-9]{1,12})$/i.exec(name)?.[1].toUpperCase();
  const color = /\.(xlsx?|xlsm|xlsb|ods|csv|tsv)$/i.test(name) ? "bg-emerald-700"
    : /\.pdf$/i.test(name) ? "bg-red-600"
    : /\.(docx|odt)$/i.test(name) ? "bg-blue-600"
    : /\.pptx$/i.test(name) ? "bg-orange-700" : "bg-ink-secondary";
  return (
    <div data-browser-document="" className="relative w-52 max-w-full min-w-0 shrink-0 rounded-2xl border border-ink/10 bg-panel sm:w-60">
      <button type="button" className="flex w-full items-center gap-2.5 rounded-2xl py-3 ps-3 pe-10 text-start hover:bg-ink/5 focus-visible:ring-2 focus-visible:ring-accent"
        aria-label={t("markdown.preview", { name })} aria-description={t("chat.file.preview")} title={name} onClick={event => {
          // WebKit does not focus a button on pointer activation. Give the modal a reliable return target.
          event.currentTarget.focus({ preventScroll: true });
          preview();
        }}>
        <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl text-white", color)}>
          <FileTypeIcon name={name} size={22} />
        </span>
        <span className="min-w-0">
          <bdi className="block truncate text-sm font-medium text-ink">{name}</bdi>
          {extension && <span className="block text-xs text-ink-secondary">{extension}</span>}
        </span>
      </button>
      {remove && <button type="button" className="absolute end-0 top-0 grid size-10 touch:size-11 place-items-center rounded-full text-ink-secondary hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
        aria-label={t("common.delete") + " " + name} onClick={remove}>
        <span className="grid size-6 place-items-center rounded-full bg-ink/5 hover:bg-ink/10"><X size={15} aria-hidden="true" /></span>
      </button>}
    </div>
  );
}

export function DocumentPreview({ name, text, scans, onClose }: { name: string; text: string; scans?: string[]; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  useModalDialog(dialog, onClose);
  return createPortal(
    <div className="ui-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}
        className="ui-modal flex max-h-[80dvh] w-full max-w-2xl flex-col p-4 text-ink outline-none">
        <div className="flex shrink-0 items-center gap-3">
          <h2 className="min-w-0 flex-1 truncate text-xl font-semibold tracking-[-0.01em]">{name}</h2>
          <button type="button" className="grid size-11 place-items-center rounded-lg hover:bg-ink/10"
            aria-label={t("common.close")} onClick={onClose}><X size={18} /></button>
        </div>
        <div className="min-h-0 overflow-auto" tabIndex={0}>
          <pre dir="auto" className="whitespace-pre-wrap break-words text-sm">{text}</pre>
          {scans?.map((src, i) => <img key={i} loading="lazy" className="mt-2 h-auto w-full rounded-lg"
            src={src} alt={name + " · " + (i + 1)} />)}
        </div>
      </div>
    </div>,
    document.body,
  );
}
