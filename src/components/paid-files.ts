import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import type { PaidFiles, usePaidDraft } from "./paid-draft";

const imageTypes = "image/jpeg,image/png,image/webp,image/bmp,image/avif,image/gif";
const documentTypes = "text/*,.txt,.csv,.tsv,.md,.markdown,.json,.jsonl,.xml,.log,.yaml,.yml,.pdf,.xls,.xlsx,.xlsb,.xlsm,.ods,.docx,.odt,.pptx,.sql,.srt,.vtt,.py,.js,.ts,.css,.html,.java,.cpp,.c,.go,.rs,.toml,.ini";
const photo = (file: File) => file.type.startsWith("image/") || /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(file.name);

// Use the same image size bands as the paid gateway. Only inspect the
// locally re-encoded JPEG header, never pixels or the original file.
export function planImageUnits(data:string) {
  try {
    const header=atob(data.slice(23, 23 + 8192));
    const word=(p:number) => header.charCodeAt(p)*256 + header.charCodeAt(p+1);
    for(let p=2; p+9<header.length && header.charCodeAt(p)===255;) {
      const marker=header.charCodeAt(p+1), n=word(p+2);
      if(n<2 || marker===218)break;
      if([192,193,194].includes(marker))return Math.max(word(p+5),word(p+7))<=512 ? 1200 : 4096;
      p+=n+2;
    }
  } catch { /* An unreadable header uses the larger allowance. */ }
  return 4096;
}

function supported(files: PaidFiles, docs: boolean, images: boolean) {
  return (docs || !files.documents.length) && (images || !files.photos?.images.length);
}

function withoutPhotos(files: PaidFiles, remove: (owner:string, index:number) => boolean) {
  const photos = files.photos;
  if (!photos) return;
  const keep = (_:unknown, index:number) => !remove(photos.owners[index], index);
  const images = photos.images.filter(keep);
  return images.length ? { images, sizes:photos.sizes.filter(keep), owners:photos.owners.filter(keep) } : undefined;
}

export function usePaidFiles(draft:Pick<ReturnType<typeof usePaidDraft>, "key" | "files" | "setFiles" | "text">, docs:boolean, images:boolean, checking:boolean) {
  const { files, setFiles, key } = draft;
  const [work, queue] = useState<{key:string; files:File[]}>();
  const queued = useRef<typeof work>(undefined);
  const [error, report] = useState<{key:string; message:string}>();
  const opened = useRef<string | undefined>(undefined);
  const current = useRef(key);
  current.current = key;
  const active = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    opened.current = undefined;
    queued.current = undefined;
    active.current?.abort();
    active.current = null;
    queue(undefined);
  }, []);
  const accept = [docs && documentTypes, images && imageTypes].filter(Boolean).join(",");
  const incompatible = !supported(files, !!key && docs, !!key && images);
  const payload = useMemo(() => key && (files.documents.length || files.photos?.images.length)
    ? { documents:files.documents.map(item => item.text), images:files.photos?.images ?? [] } : undefined, [key, files]);
  const prompt = !key ? "" : files.documents.length ? t("chat.file.summary") : files.photos?.images.length
    ? t(files.photos.images.length > 1 ? "chat.file.describeAll" : "chat.file.describe") : "";

  const imageUnits = useMemo(() => payload?.images.reduce((n,data)=>n+planImageUnits(data),0) ?? 0, [payload]);
  const request = draft.text.trim() || prompt;
  const oversized = useMemo(() => {
    if (!payload) return false;
    // Inference embeds the file JSON inside a provider message. Reserve space for
    // the system prompt, route options and message framing. The gateway checks the final route.
    const content = payload.documents.length ? JSON.stringify({request, files:payload.documents}) : request;
    return new TextEncoder().encode(JSON.stringify(content)).length + imageUnits > 15_000 - 1_536;
  }, [payload, request, imageUnits]);
  const denied = incompatible || oversized;

  // Returning from the OS picker triggers focus verification. Bind the choice to the
  // draft that opened the picker, even if the new status has not arrived yet.
  const open = () => {
    if (!key || key !== current.current || queued.current) return false;
    opened.current = key;
    if (key && !accept) report({key, message:t("server.roomCouncil.textOnly")});
    return !!(key && accept && !work);
  };
  const pick = (list: FileList | readonly File[] | null, dialog = false) => {
    const owner = dialog ? opened.current : key;
    if (dialog) opened.current = undefined;
    if (!owner || !list?.length || queued.current || (current.current !== owner && !(dialog && checking && !current.current))) return;
    report(undefined);
    queued.current = {key:owner, files:Array.from(list)};
    queue(queued.current);
  };
  useEffect(() => {
    if (!work || queued.current !== work || (!key && checking)) return;
    if (!key || work.key !== key) { cancel(); return; }
    const ctl = new AbortController();
    active.current = ctl;
    const {signal} = ctl;
    void (async () => {
      if (work.files.some(file => !file.name.trim() || /[\\/\r\n]/.test(file.name) || file.name.includes("\0"))) {
        report({key, message:t("chat.file.unsupported")});
        return;
      }
      const count = work.files.filter(photo).length;
      if ((count && !images) || (work.files.length > count && !docs)) {
        report({key, message:t(count && !images ? "composer.error.noImages" : "server.roomCouncil.textOnly")});
        return;
      }
      if (work.files.length - count + files.documents.length > 10 || count + (files.photos?.images.length ?? 0) > 10) {
        report({key, message:t("error.plain.tooLarge")});
        return;
      }
      const { intake, intakeError } = await import("@/lib/browser-chat-intake");
      if (signal.aborted) return;
      try {
        const result = await intake(work.files, files.photos, files.documents, () => {}, signal);
        if (signal.aborted || current.current !== key) return;
        const next = {documents:[...files.documents, ...result.attachments], photos:result.photos};
        if (!supported(next, docs, images)) report({key, message:t("server.roomCouncil.textOnly")});
        else if (new TextEncoder().encode(JSON.stringify(next.documents.map(item=>item.text))).length > 10_000)
          report({key, message:t("error.plain.tooLarge")});
        else {
          // The external draft store notifies synchronously. Retire this read first.
          queued.current = undefined;
          queue(undefined);
          setFiles(next);
        }
      } catch (cause) { if (!signal.aborted) report({key, message:intakeError(cause)}); }
    })().catch(() => { if (!signal.aborted) report({key, message:t("chat.file.unavailable")}); })
      .finally(() => { if (!signal.aborted && queued.current === work) { queued.current = undefined; queue(undefined); } });
    return () => { ctl.abort(); if (active.current === ctl) active.current = null; };
  }, [work, key, checking, docs, images, files, setFiles, cancel]);
  return {
    accept, open, pick, payload, prompt, denied, pending:!!work, cancel,
    notice:oversized ? t("error.plain.tooLarge") : incompatible ? t(files.photos?.images.length && docs ? "composer.error.noImages" : "server.roomCouncil.textOnly") : key && error?.key === key ? error.message : null,
    dismiss:() => report(undefined),
    remove:(id:string) => setFiles({documents:files.documents.filter(d=>d.id!==id), photos:withoutPhotos(files,owner=>owner===id)}),
    removePhoto:(at:number) => setFiles({...files, photos:withoutPhotos(files,(_,i)=>i===at)}),
  };
}
