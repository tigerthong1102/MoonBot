import { ActionIcon } from "@/components/ActionIcon";
import { ELEVATED_FLOAT, ELEVATED_HOVER } from "./elevated";
import { cn } from "@/lib/cn";
import {useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes} from "react";
import {Monitor} from "lucide-react";
import {activeLocale,t} from "@/lib/i18n";
import {DesktopInstallers} from "./BrowserDownloads";

export function desktopRequirement(){
  const copy: Record<string,string> = {
    vi:"Tính năng này cần ứng dụng StartupBot trên máy tính.",
    de:"Für diese Funktion brauchst du die Desktop-App von StartupBot.",
    es:"Esta función requiere la aplicación de escritorio de StartupBot.",
    fr:"Cette fonctionnalité nécessite l’application de bureau StartupBot.",
    it:"Per questa funzione serve l’app desktop di StartupBot.",
    "pt-br":"Este recurso requer o aplicativo do StartupBot para computador.",
    ru:"Для этой функции нужно приложение StartupBot для компьютера.",
    uk:"Для цієї функції потрібен застосунок StartupBot для комп’ютера.",
    tr:"Bu özellik için StartupBot masaüstü uygulaması gerekir.",
    ja:"この機能を使うには、StartupBot のデスクトップアプリが必要です。",
    ko:"이 기능을 사용하려면 StartupBot 데스크톱 앱이 필요합니다.",
    zh:"此功能需要使用 StartupBot 桌面应用。",
    "zh-tw":"此功能需要使用 StartupBot 桌面版應用程式。",
    id:"Fitur ini memerlukan aplikasi desktop StartupBot.",
    th:"ฟีเจอร์นี้ต้องใช้แอป StartupBot บนคอมพิวเตอร์",
    fa:"برای استفاده از این قابلیت به برنامهٔ دسکتاپ StartupBot نیاز دارید.",
    hi:"इस सुविधा के लिए StartupBot का डेस्कटॉप ऐप ज़रूरी है।",
    pl:"Ta funkcja wymaga aplikacji komputerowej StartupBot.",
    ar:"تتطلب هذه الميزة تطبيق StartupBot للكمبيوتر.",
  };
  return copy[activeLocale()] ?? "This feature requires the StartupBot desktop app.";
}

// Keep the panel next to its trigger in the tab order, even in a modal or scrollable menu.
// Only the open panel installs listeners and renders download links.
export function DesktopButton({label,onClick,children,service=false,...button}:ButtonHTMLAttributes<HTMLButtonElement> & {label:string;service?:boolean}){
  const panel=useRef<HTMLDivElement>(null), trigger=useRef<HTMLButtonElement>(null);
  const id=useId();
  const [expanded,show]=useState(false);
  const timer=useRef<number|undefined>(undefined);
  const pinned=useRef(false), restoring=useRef(false);
  const cancel=()=>window.clearTimeout(timer.current);
  const close=(restore=false)=>{
    cancel();
    pinned.current=false;
    show(false);
    if (restore) {
      restoring.current=true;
      trigger.current?.focus({preventScroll:true});
      restoring.current=false;
    }
  };
  const leave=()=>{
    cancel();
    if(!pinned.current && expanded && !panel.current?.contains(document.activeElement))
      timer.current=window.setTimeout(()=>{if(!pinned.current)close();},180);
  };
  useEffect(()=>cancel,[]);
  useLayoutEffect(()=>{
    const box=panel.current, btn=trigger.current;
    if(!expanded || !box || !btn)return;
    // A native auto popover is dismissed by pointerdown on its own external
    // trigger, before the following click can pin a hover preview.
    document.dispatchEvent(new Event("startupbot:desktop-preview"));
    const superseded=()=>close();
    document.addEventListener("startupbot:desktop-preview",superseded);
    box.showPopover?.();
    let rect=btn.getBoundingClientRect();
    const place=()=>{
      const width=box.offsetWidth, height=box.offsetHeight;
      const right=rect.right+4, left=rect.left-width-4;
      const side=right+width+8<=innerWidth || left>=8;
      const x=side ? right+width+8<=innerWidth?right:left : rect.left;
      const y=side ? rect.top-8 : rect.bottom+height+8<=innerHeight?rect.bottom+1:rect.top-height-1;
      box.style.left=Math.max(8,Math.min(x,innerWidth-width-8))+"px";
      box.style.top=Math.max(8,Math.min(y,innerHeight-height-8))+"px";
    };
    place();
    const outside=(e:Event)=>{
      if(e.target instanceof Node && !btn.contains(e.target) && !box.contains(e.target))close();
    };
    const moved=()=>{
      const now=btn.getBoundingClientRect();
      if(Math.abs(now.top-rect.top)<=2 && Math.abs(now.left-rect.left)<=2)return;
      // WebKit can finish bringing a tapped row into view after opening the notice.
      // Keep a requested notice attached, but dismiss transient hover previews.
      if (!pinned.current || now.bottom<=0 || now.top>=innerHeight || now.right<=0 || now.left>=innerWidth) {
        close();
        return;
      }
      rect=now;
      place();
    };
    const escape=(e:KeyboardEvent)=>{
      if(e.key!=="Escape")return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close(box.contains(document.activeElement));
    };
    window.addEventListener("keydown",escape,true);
    window.addEventListener("resize",superseded);
    document.addEventListener("pointerdown",outside,true);
    document.addEventListener("focusin",outside,true);
    document.addEventListener("scroll",moved,true);
    return ()=>{
      document.removeEventListener("startupbot:desktop-preview",superseded);
      window.removeEventListener("keydown",escape,true);
      window.removeEventListener("resize",superseded);
      document.removeEventListener("pointerdown",outside,true);
      document.removeEventListener("focusin",outside,true);
      document.removeEventListener("scroll",moved,true);
    };
  },[expanded]);
  return <>
    <button type="button" {...button} ref={trigger} data-desktop-action={label}
      aria-expanded={expanded} aria-controls={expanded?id:undefined} aria-haspopup="dialog"
      onPointerEnter={e=>{
        cancel();
        if(e.pointerType==="mouse" && !expanded)
          timer.current=window.setTimeout(()=>show(true),250);
      }}
      onPointerLeave={e=>{if(e.pointerType==="mouse")leave();}}
      onFocus={e=>{if(!restoring.current && e.currentTarget.matches(":focus-visible")){cancel();show(true);}}}
      onClick={e=>{
        if(onClick){close();onClick(e);return;}
        if(pinned.current){close();return;}
        cancel();pinned.current=true;show(true);
        if(e.detail===0)requestAnimationFrame(()=>panel.current?.querySelector("button")?.focus());
      }}>{children}</button>
    {expanded && <div popover="manual" id={id} ref={panel} role="dialog" aria-label={label} data-desktop-notice=""
      onPointerEnter={cancel} onPointerLeave={e=>{if(e.pointerType==="mouse")leave();}}
      onFocus={cancel}
      onKeyDown={e=>e.stopPropagation()}
      className="fixed inset-auto z-[100] m-0 max-h-[min(75dvh,500px)] w-[min(360px,calc(100vw-16px))] overflow-auto rounded-xl border border-hairline bg-menu p-4 text-start text-ink shadow-xl">
      <div className="flex items-center justify-between gap-3 text-sm font-semibold"><span className="min-w-0 wrap-anywhere">{label}</span>
        <button type="button" className="settings-quiet min-h-10!" onClick={()=>close(true)} title={t("common.close")}><ActionIcon label={t("common.close")} name="X" /></button></div>
      <p className="my-2 text-sm leading-5 text-ink-secondary">{service && ["en","vi"].includes(activeLocale()) ? activeLocale()==="vi"
        ? "Tính năng này chưa có trong phiên bản web. Bạn có thể dùng trên ứng dụng StartupBot cho máy tính."
        : "This feature is not available in the web app yet. It currently requires the StartupBot desktop app."
        : desktopRequirement()}</p>
      <DesktopInstallers/>
    </div>}
  </>;
}

/** Sidebars that already open a useful setup page keep their normal click action. */
export function BrowserToolButton({hint,...props}:ButtonHTMLAttributes<HTMLButtonElement> & {hint?:string}){
  if(import.meta.env.VITE_STARTUPBOT_BROWSER_APP!=="1" || !hint)return <button {...props}/>;
  return <DesktopButton {...props} title={undefined} label={hint}/>;
}

export function DesktopMenuEntry({item,onSelect}:{item:{key:string;label:string;icon?:React.ReactNode};onSelect?:()=>void}) {
  if (onSelect) return <button type="button" role="menuitem" data-menu-key={item.key} data-menu-label={item.label}
    className="flex min-h-8 touch:min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-[14px] leading-5 text-ink hover:bg-menu-hover focus-visible:bg-menu-hover"
    onClick={onSelect}>{item.icon}{item.label}</button>;
  return <DesktopButton role="menuitem" data-menu-key={item.key} data-menu-label={item.label}
    label={item.label} className="flex min-h-8 touch:min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-[14px] leading-5 text-ink hover:bg-menu-hover focus-visible:bg-menu-hover">
    <span aria-hidden className="flex size-4 shrink-0 items-center justify-center text-ink-secondary">{item.icon}</span>
    <span className="min-w-0 flex-1 truncate">{item.label}</span>
    <Monitor size={14} aria-hidden className="shrink-0 text-ink-tertiary"/>
  </DesktopButton>;
}

export function BrowserComputerButton() {
  return <DesktopButton data-tour="computer" label={t("chat.computer")} aria-label={t("chat.computer")}
    className={cn("flex size-9 items-center justify-center rounded-full text-ink-secondary hover:text-ink", ELEVATED_FLOAT, ELEVATED_HOVER)}>
    <Monitor size={16}/>
  </DesktopButton>;
}
