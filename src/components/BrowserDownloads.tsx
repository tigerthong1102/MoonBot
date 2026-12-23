import { QRCodeSVG } from "qrcode.react";
import { copyFor } from "@/lib/browser-whats-new";
import androidStatus from "@/lib/browser-whats-new-android.json";
import { BrowserWhatsNew } from "./BrowserWhatsNew";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Download, QrCode, Smartphone, X } from "lucide-react";
import { activeLocale, subscribeLocale, t } from "@/lib/i18n";
import { suggestedPlatform } from "@/lib/browser-download";
import scan from "@/lib/scan-iphone.json";

const store = "https://apps.apple.com/app/id6846740770";
const packages = {
  macOS: [["mac-arm64","Apple Silicon","DMG"],["mac-x64","Intel","DMG"]],
  Windows: [["win-x64","x64 · Intel / AMD","EXE"],["win-arm64","ARM64","EXE"]],
  Linux: [["linux-deb","Debian / Ubuntu","DEB"],["linux-appimage","AppImage","x86_64"]],
} as const;

function DownloadDialog({ os, close }: { os: keyof typeof packages; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const lang = useSyncExternalStore(subscribeLocale, activeLocale);
  const code = Object.hasOwn(scan, lang) ? lang as keyof typeof scan : "en";
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog className="m-auto max-h-[90dvh] w-[min(90vw,520px)] rounded-2xl border border-hairline bg-app p-5 text-ink shadow-xl backdrop:bg-black/35"
    ref={ref} aria-labelledby="download-title" onCancel={e=>{e.preventDefault();close();}} onClick={e=>{if(e.target===e.currentTarget)close();}}>
    <div className="flex items-center justify-between gap-2">
      <h2 id="download-title" className="text-lg font-semibold">StartupBot · {os}</h2>
      <button type="button" className="grid size-10 place-items-center rounded-full hover:bg-ink/10" onClick={close} aria-label={t("common.close")}><X size={18}/></button>
    </div>
    <div className="mt-3 grid gap-5 min-[540px]:grid-cols-[1fr_148px]">
      <div className="flex flex-col gap-2 text-sm">
        {packages[os].map(([id,name,format])=><a className="flex min-h-14 items-center gap-3 rounded-xl border border-hairline bg-card px-3 py-2 hover:bg-ink/5" key={id}
          href={"https://startupbot.ai/get/"+id} data-installer={id} aria-label={[t("attach.download"),os,name,format].join(" · ")}>
          <Download size={17}/><span dir="ltr" className="font-medium">{name}<small className="block text-ink-secondary">{format}{id==="linux-deb" && " · x86_64"}</small></span>
        </a>)}
        <a className="flex min-h-11 items-center justify-center gap-1.5 text-ink-secondary hover:underline"
          href={"https://startupbot.ai/"+(code==="zh"?"zh-cn":code)+"/download/"} target="_blank" rel="noopener noreferrer">
          {t("attach.download")} · {Object.keys(packages).filter(p=>p!==os).join(" / ")}<ArrowUpRight size={14}/>
        </a>
      </div>
      <a href={store} target="_blank" rel="noopener noreferrer" className="flex flex-col items-center gap-1.5 text-center text-xs hover:underline">
        <QRCodeSVG value={store} size={148} marginSize={4} level="M" aria-hidden="true" className="rounded-xl"/>
        <span className="font-medium">{scan[code]}</span>
        <span className="inline-flex min-h-8 items-center gap-1 font-medium underline underline-offset-4">App Store<ArrowUpRight size={13} aria-hidden="true"/></span>
      </a>
    </div>
  </dialog>,document.body);
}

type MobileOS = "iOS" | "Android";

function phoneTarget(os: MobileOS, lang: keyof typeof androidStatus) {
  if (os === "iOS") return { href: store, label: "App Store" };
  // Android has no public Play listing yet. Keep the QR and text link identical.
  const path = lang === "zh" ? "zh-cn" : lang;
  return { href: "https://startupbot.ai/" + path + "/download/#android", label: "Android · " + androidStatus[lang] };
}

function MobileLinks({ os }: { os: MobileOS }) {
  const lang = copyFor(useSyncExternalStore(subscribeLocale, activeLocale));
  const [selected, setSelected] = useState(os);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const primary = phoneTarget(os, lang);
  const target = phoneTarget(selected, lang);
  useEffect(() => {
    if (!open) return;
    const card = dialog.current!;
    card.showModal();
    return () => card.close();
  }, [open]);
  return <div data-mobile-links={os} className="flex min-w-0 items-center justify-center text-[13px] text-ink-secondary">
    <a href={primary.href} target="_blank" rel="noopener noreferrer" aria-label={primary.label}
      className="flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg px-2 hover:bg-ink/[0.06] hover:text-ink">
      <Smartphone size={15} className="shrink-0" aria-hidden="true"/>
      <span className="truncate">{primary.label}</span>
      <ArrowUpRight size={13} className="shrink-0" aria-hidden="true"/>
    </a>
    <button type="button" aria-label={"QR · " + os} aria-haspopup="dialog" className="ui-icon-button ui-button-ghost size-11! shrink-0"
      onClick={() => { setSelected(os); setOpen(true); }}><QrCode size={17} aria-hidden="true"/></button>
    {open && createPortal(<dialog ref={dialog} data-mobile-qr="" aria-label={"StartupBot · " + selected}
      onCancel={event => {event.preventDefault();setOpen(false);}}
      onClick={event => {if (event.target === event.currentTarget) setOpen(false);}}
      className="m-auto max-h-[92dvh] w-[min(90vw,328px)] overflow-auto rounded-2xl border border-hairline bg-app p-4 text-ink backdrop:bg-black/35">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">StartupBot</h2>
        <button type="button" className="ui-icon-button ui-button-ghost size-11!" aria-label={t("common.close")} onClick={() => setOpen(false)}>
          <X size={17} aria-hidden="true"/>
        </button>
      </div>
      <div className="mb-3 flex gap-1 rounded-lg bg-ink/[0.05] p-1">
        {(["iOS","Android"] as const).map(platform =>
          <button key={platform} type="button" data-phone-os={platform} aria-pressed={platform === selected} onClick={() => setSelected(platform)}
            className="min-h-11 flex-1 rounded-md text-sm font-medium text-ink-secondary aria-pressed:bg-app aria-pressed:text-ink">{platform}</button>)}
      </div>
      <a data-mobile-target={selected} href={target.href} target="_blank" rel="noopener noreferrer"
        className="mx-auto flex w-full flex-col items-center gap-1 text-center text-sm font-medium underline underline-offset-4">
        <QRCodeSVG value={target.href} size={172} marginSize={4} level="M" aria-hidden="true" className="rounded-lg"/>
        <span className="inline-flex min-h-11 items-center justify-center gap-1">{target.label}<ArrowUpRight size={15} className="shrink-0" aria-hidden="true"/></span>
      </a>
    </dialog>, document.body)}
  </div>;
}

export function BrowserDownloads({ compact=false }: {compact?: boolean}) {
  const os = suggestedPlatform(navigator);
  if (os === "iOS" || os === "Android") {
    return <div className="flex min-w-0 shrink-0 justify-center px-2"><MobileLinks os={os}/><BrowserWhatsNew mobile/></div>;
  }
  if (!os && (navigator.maxTouchPoints > 0 || /Mobile|Tablet|Windows Phone/i.test(navigator.userAgent))) return <BrowserWhatsNew mobile/>;
  return <div className={"flex shrink-0 items-center justify-center gap-1 " + (compact ? "flex-col gap-0!" : "px-2")}>
    <DownloadAction compact={compact}/>
    <div className="hidden md:flex"><BrowserWhatsNew/></div>
  </div>;
}

function DownloadAction({compact}: {compact: boolean}) {
  const [open,setOpen] = useState(false);
  const os = suggestedPlatform(navigator);
  if (!os || window.matchMedia("(display-mode: standalone)").matches) return null;
  const label = t("attach.download")+" · "+os;
  const cls = "flex min-w-0 min-h-10 max-md:min-h-11 items-center justify-center gap-2 rounded-lg px-2 text-[13px] text-ink-secondary hover:bg-ink/[0.06] hover:text-ink";
  const body = <><Download size={15} className="shrink-0"/>{!compact && <span className="truncate">{label}</span>}</>;
  if (os==="iOS" || os==="Android") return null;
  return <>
    <button type="button" data-download-platform={os} className={cls} aria-label={label+" · iOS"} title={compact?label:undefined}
      aria-haspopup="dialog" onClick={()=>setOpen(true)}>{body}{!compact && <QrCode size={15} className="shrink-0"/>}</button>
    {open && <DownloadDialog os={os} close={()=>setOpen(false)}/>}
  </>;
}

export function DesktopInstallers(){
  const lang=activeLocale(), os=suggestedPlatform(navigator);
  if (os === "iOS" || os === "Android" || (!os && navigator.maxTouchPoints > 0)) return null;
  const supported=os;
  const path="https://startupbot.ai/"+(lang==="zh"?"zh-cn":lang)+"/download/";
  return <div className="flex flex-wrap items-center gap-2 text-sm" data-desktop-downloads={supported??"other"}>
    {supported && packages[supported].map(([id,name,format])=>
      <a className="ui-button min-h-10! max-sm:min-h-11! whitespace-normal!" key={id} href={"https://startupbot.ai/get/"+id} data-installer={id}>
        <Download size={14} aria-hidden="true"/><bdi>{supported} · {name} · {format}</bdi>
      </a>)}
    <a href={path} target="_blank" rel="noopener noreferrer" className="settings-quiet inline-flex min-h-10! max-sm:min-h-11! items-center gap-1">
      {supported?(lang==="vi"?"Bản tải khác":"Other downloads"):t("attach.download")+" · macOS / Windows / Linux"} <ArrowUpRight size={14}/>
    </a>
  </div>;
}
