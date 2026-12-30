import { useEffect, useRef, useState } from "react";
import { Paperclip, ScanLine, X } from "lucide-react";
import { ComposerMenu } from "./ComposerMenu";
import { captureWebFrame } from "@/lib/browser-picture";
import { DocumentCard, DocumentPreview } from "./BrowserDocumentCards";
import { BrowserPictureTray } from "./BrowserPictureTray";
import { t } from "@/lib/i18n";
import { usePaidFiles } from "./paid-files";
import type { PaidFiles } from "./paid-draft";

// Reuse the desktop plan intake and the API composer's browser previews.
// The verified owner, period and conversation own every async file read.
export function usePlanComposerFiles({ scope, text, enabled, images, busy, checking, extract, error }: {
  scope?: string; text: string; enabled: boolean; images: boolean; busy: boolean; checking: boolean;
  extract(): void; error(value: string): void;
}) {
  const [files, setFiles] = useState<PaidFiles>({ documents: [] });
  const [preview, setPreview] = useState<string>();
  const [epoch, next] = useState(0);
  const key = scope && JSON.stringify([scope, epoch]);
  const currentKey = useRef(key);
  currentKey.current = key;
  const chooser = useRef<HTMLInputElement>(null);
  const picker = usePaidFiles({files, setFiles, key, text}, enabled, images, checking);
  const current = files.documents.find(a => a.id === preview);
  const frame = useRef<object | null>(null);
  const [capturing,setCapturing] = useState(false);
  const pending = capturing || picker.pending;
  const frozen = busy || pending;
  function cancel() {
    frame.current = null;
    setCapturing(false);
    picker.cancel();
  }
  const attach = t("composer.attachFiles");
  const clip = "grid size-11 shrink-0 place-items-center rounded-full text-ink-secondary hover:bg-ink/5 focus-visible:outline-2 disabled:opacity-40 md:size-9";
  useEffect(() => { currentKey.current = key; return () => { currentKey.current = undefined; frame.current = null; }; }, [key]);
  function clear() {
    currentKey.current = undefined;
    cancel();
    picker.dismiss();
    next(value => value + 1);
    setPreview(undefined);
    setFiles({documents: []});
  }
  const select = () => {
    error("");
    if (!frozen && picker.open()) chooser.current?.click();
  };
  const capture = async () => {
    if (!key || frozen || frame.current || currentKey.current !== key) return;
    const ticket = {};
    frame.current = ticket;
    setCapturing(true);
    error("");
    try {
      const photo = await captureWebFrame();
      if (frame.current === ticket && currentKey.current === key) picker.pick([photo]);
    } catch (cause) {
      if (frame.current === ticket && currentKey.current === key && (cause as Error)?.name !== "NotAllowedError") error(t("chat.file.photo"));
    } finally {
      if (frame.current === ticket) {
        frame.current = null;
        setCapturing(false);
      }
    }
  };
  const canCapture = images && window.isSecureContext && typeof navigator.mediaDevices?.getDisplayMedia === "function";
  const icon = <Paperclip size={16} aria-hidden />;
  return {
    ...picker, clear, pending, capturingNow: () => !!frame.current,
    pasteOrDrop(list: FileList) {
      if (!list.length || !enabled) return false;
      if (!frozen) { error(""); picker.pick(list); }
      return true;
    },
    chooser: <input hidden multiple type="file" ref={chooser} accept={picker.accept} aria-label={attach}
      onChange={e => { picker.pick(e.currentTarget.files,true); e.currentTarget.value = ""; }}/>,
    buttons: enabled && (canCapture && !frozen ?
      <ComposerMenu items={[
        {key:"attach",label:attach,icon,onSelect:select},
        {key:"screen",label:t("chat.file.screen"),icon:<ScanLine size={16}/>,onSelect:capture},
      ]} renderTrigger={open => <span data-composer-plus className={clip + (open ? " bg-ink/10" : "")}>{icon}</span>}/>
      : <button type="button" className={clip} title={attach} aria-label={attach} disabled={frozen} onClick={select}>
          {icon}
        </button>),
    tray: <>
      {pending && <div role="status" className="flex items-center justify-between px-3 text-sm">
        <span>{t(capturing ? "chat.file.screen" : "planUsage.loading")}</span>
        <button type="button" className={clip} aria-label={t("common.cancel")} onClick={cancel}><X size={16}/></button></div>}
      {picker.payload && !busy && <div className="flex max-h-[25dvh] min-w-0 items-start gap-2 overflow-auto p-1">
        {files.photos && <BrowserPictureTray photos={files.photos.images} owners={files.photos.owners} reading={frozen} extractText={extract}
          remove={index => { if (!frozen) { picker.removePhoto(index); error(""); } }}/> }
        {files.documents.map(a => <DocumentCard key={a.id} name={a.webFileName!}
          preview={() => setPreview(a.id)} remove={frozen ? undefined : () => { picker.remove(a.id); error(""); }}/>)}
      </div>}
      {current && !busy && <DocumentPreview name={current.webFileName!} text={current.text}
        scans={files.photos?.images.filter((_, i) => files.photos?.owners[i] === current.id)} onClose={() => setPreview(undefined)}/>}
    </>,
  };
}
