import { leaveBusinessProfile } from "@/lib/leave-business-profile";
import { billingReturn } from "@/lib/web-billing";
import { StartupBotPlan } from "./StartupBotPlan";
import type { BrowserPlanEntry } from "./BrowserPlanLinks";
import { AccountIconsProvider, useAccountIcons } from "@/lib/account-icons";
import { animalArt, isAnimalBody } from "../../shared/bot-body";
import { WebCeo } from "./WebCeo";
import providers from "../../shared/browser-providers.json";
import { DEFAULT_BOT_NAME } from "../../shared/default-bot";
import { BrowserDownloads } from "./BrowserDownloads";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, ChevronDown, Ellipsis, Gauge, Inbox, Mail, Menu, Paperclip, Plus, Search, Sparkles, UserRound, X } from "lucide-react";
import { t } from "@/lib/i18n";
import { usePageLanguage, useLanguageChoice } from "@/lib/language-preference";
import { BrowserLanguage } from "./BrowserLanguage";
import { connectorLinkTarget, shopLinkTarget } from "@/lib/business-link";
import { scopePictures } from "@/lib/browser-sent-pictures";
import { keepGuestDraft, takeGuestDraft } from "@/lib/browser-guest";
import { bindBrowserSession, serverFetch } from "@/lib/relay-server";
import type { WebAccount } from "./BrowserEmail";
import { BrowserAccount, watchSession } from "./BrowserAccount";
import { LayerContainer } from "./Layer";
import { SettingsDisclosureRow } from "./SettingsPrimitives";

const AccountCompanySettings = lazy(() => import("./BrowserCompanySettings").then(module => ({ default: module.AccountCompanySettings })));
const BrowserProfileMenu = lazy(() => import("./BrowserProfileMenu"));
const initialModel = providers.find(p => p.id === "openai")!.featuredModel!;
const circle = "grid size-9 shrink-0 place-items-center rounded-full text-ink-secondary hover:bg-ink/10";
function AccountDialog({ children, dismiss, saving = false, label }: { children: ReactNode; dismiss(): void; saving?: boolean; label?: string }) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  useEffect(() => {
    if (!dialog) return;
    dialog.showModal();
    // A Space or Enter from a fast typist must not activate the close button.
    dialog.focus({ preventScroll: true });
    return () => dialog.close();
  }, [dialog]);
  const close = () => leaveBusinessProfile(dialog, dismiss);
  return <dialog ref={setDialog} className="web-account-dialog fixed inset-0 m-auto max-h-[90dvh] max-w-[95vw] w-[min(630px,95vw)] overflow-y-auto rounded-2xl bg-app outline-none p-4 max-[359px]:px-3 sm:p-6 text-ink shadow-xl backdrop:bg-black/40"
    aria-label={label ?? t("personalInbox.signIn")} aria-busy={saving} onCancel={e => { e.preventDefault(); if (!saving) close(); }}>
    <button className="absolute end-2 top-2 grid size-11 place-items-center rounded-full hover:bg-ink/10"
      type="button" aria-label={t("common.close")} disabled={saving} onClick={close}><X size={18} /></button>
    <LayerContainer.Provider value={dialog}>{children}</LayerContainer.Provider>
  </dialog>;
}
function AccountAllowance({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!children) return null;
  return <SettingsDisclosureRow block="usage" id="usage" panelId="account-allowance"
    title={t("settings.page.spending")} open={open} onToggle={() => setOpen(!open)}>
    {open && <div className="px-4 pb-4">{children}</div>}
  </SettingsDisclosureRow>;
}

function GuestKen({ size, fallback }: { size: number; fallback: string }) {
  const icons = useAccountIcons()?.icons;
  const selected = icons?.mascot || (icons?.mascotRevision ? "animal-cat" : undefined);
  const art = isAnimalBody(selected) ? animalArt(selected) : undefined;
  return <img alt="" width={size} height={size} src={art?.src ?? fallback}
    style={art?.hue ? {filter: `hue-rotate(${art.hue}deg)`} : undefined} />;
}

function linkedApp() {
  if (location.pathname !== "/") return "";
  const { hash } = location;
  return connectorLinkTarget(hash) || shopLinkTarget(hash) ? hash : "";
}

export function GuestChat({ account, offline = false }: { account?: WebAccount; offline?: boolean }) {
  const language = useLanguageChoice();
  usePageLanguage(language ?? "");
  const avatar = "/api/web/guest-mascot?lang=" + encodeURIComponent(language || navigator.language);
  const [target, setTarget] = useState(() => account && shopLinkTarget(location.hash) ? "" : linkedApp());
  const confirmPlanExit = useRef<() => boolean>(null);
  const connector = connectorLinkTarget(target);
  const billingTarget = billingReturn(new URL(location.href));
  const [model, setModel] = useState(initialModel);
  useEffect(() => {
    if (target) return;
    const wide = window.matchMedia("(min-width: 1024px)");
    const controller = new AbortController();
    const loadPreview = () => {
      if (!wide.matches) return;
      wide.removeEventListener("change", loadPreview);
      void serverFetch("/api/web/featured-model", { credentials: "omit", signal: controller.signal })
        .then(response => response.ok ? response.json() : null)
        .then(data => {
          if (!controller.signal.aborted && typeof data?.model === "string" && /^gpt-\d{1,3}(?:\.\d{1,3})?-astra$/.test(data.model))
            setModel(data.model);
        })
        .catch(() => undefined);
    };
    wide.addEventListener("change", loadPreview);
    loadPreview();
    return () => {
      wide.removeEventListener("change", loadPreview);
      controller.abort();
    };
  }, [target]);
  const [user,setUser] = useState(account);
  const [text,setText] = useState("");
  useEffect(() => {
    if (!account) return;
    const draft = takeGuestDraft(account.id);
    if (draft) setText(current => current || draft);
  }, [account]);
  const [dialog,setDialog] = useState(Boolean(target) || location.pathname === "/connect" || (!account && location.pathname === "/sign-in"));
  const [savingProvider, setSavingProvider] = useState(false);
  const [settings, setSettings] = useState(false);
  const companyPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let navigation = 0;
    let handledURL = "";
    const navigate = (event: HashChangeEvent) => {
      if (event.newURL && (event.newURL !== location.href || event.newURL === handledURL)) return;
      handledURL = location.href;
      const ticket = ++navigation;
      const next = linkedApp();
      const path = location.pathname + location.search;
      const replaceHash = (hash: string) => {
        handledURL = new URL(path + hash, location.href).href;
        history.replaceState(history.state, "", path + hash);
      };
      if (savingProvider) {
        if (next !== target) replaceHash(target);
        return;
      }
      if (!next) {
        setTarget("");
        return;
      }
      const panel = companyPanel.current;
      if (panel) replaceHash(event.oldURL ? new URL(event.oldURL).hash : target);
      const returnTo = location.href;
      leaveBusinessProfile(panel, () => {
        if (ticket !== navigation || panel !== companyPanel.current || location.href !== returnTo) return;
        const shop = user && shopLinkTarget(next);
        if (shop && confirmPlanExit.current?.() === false) {
          if (!panel) replaceHash("");
          return;
        }
        if (panel) {
          replaceHash(next);
          setSettings(false);
        }
        if (user && shop) {
          keepGuestDraft(user.id, text);
          location.reload();
          return;
        }
        setTarget(next);
        setDialog(true);
      });
    };
    window.addEventListener("hashchange", navigate);
    return () => {
      navigation++;
      window.removeEventListener("hashchange", navigate);
    };
  }, [user, text, savingProvider, target]);
  const [drawer,setDrawer] = useState(false);
  const [menuPlan, setMenuPlan] = useState<BrowserPlanEntry>();
  const prompted = useRef(false);
  const consumeDraft = useCallback((accepted: string) => setText(current => current === accepted ? "" : current), []);
  const requireAccount = useCallback(() => { prompted.current = true; setDrawer(false); setDialog(true); }, []);
  const edit = useCallback((next: string,composing: boolean) => {
    setText(next);
    if (!user && next.trim() && !composing && !prompted.current) requireAccount();
  },[user, requireAccount]);
  const dismiss = () => {
    if (location.pathname==="/connect" && user) { location.replace("/"); return; }
    if (target) {
      setTarget("");
      if (linkedApp() === target) history.replaceState(null, "", "/");
    }
    setDialog(false);
  };
  const complete = (session: WebAccount) => {
    bindBrowserSession(session.id, session.environmentId);
    watchSession(session.id);
    scopePictures(session.id);
    if (linkedApp()) {
      keepGuestDraft(session.id, text);
      location.reload();
      return;
    }
    if (location.pathname === "/sign-in") {
      if (session.email && billingTarget) {
        keepGuestDraft(session.id, text);
        location.replace(billingTarget);
        return;
      }
      history.replaceState(null, "", "/" + location.hash);
    }
    if (location.pathname !== "/connect") {
      if (session.webConnected) {
        keepGuestDraft(session.id, text);
        location.reload();
        return;
      }
      setDialog(false);
    }
    setUser(session);
  };
  const toggle = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  const closeDrawer = useCallback(() => {
    setDrawer(false);
    toggle.current?.focus();
  }, []);
  useEffect(() => {
    if (!drawer) return;
    nav.current?.focus();
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") closeDrawer(); };
    const wide = window.matchMedia("(min-width: 768px)");
    const resize = () => { if (wide.matches) setDrawer(false); };
    window.addEventListener("keydown", escape);
    wide.addEventListener("change", resize);
    resize();
    return () => {
      window.removeEventListener("keydown", escape);
      wide.removeEventListener("change", resize);
    };
  }, [drawer, closeDrawer]);
  const action = (label: string, icon: ReactNode, extra = "") =>
    <button type="button" title={label} aria-label={label} className={circle+" "+extra} onClick={requireAccount}>{icon}</button>;
  const profileButton = action(t("sidebar.profile.you"), <UserRound size={16}/>, "bg-ink/[0.06]");
  const modelButton = <button type="button" onClick={requireAccount} data-guest-model={model}
    className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full border border-hairline bg-card px-3 text-[13px] text-ink-secondary shadow-sm hover:text-ink lg:min-h-9">
    <bdi dir="ltr">{model.replace(/^gpt-/, "GPT-").replace(/-astra$/, " Astra")}</bdi>
    <ChevronDown size={12} aria-hidden/>
  </button>;
  const message = t("composer.placeholder.bot", { name: DEFAULT_BOT_NAME });
  return <AccountIconsProvider key={user?.id ?? "guest"} enabled={!!user?.email}>
    <div data-web-guest="" data-look="app" className="relative flex h-full overflow-hidden bg-frame text-ink">
      <button type="button" ref={toggle} data-drawer-toggle="" disabled={drawer} aria-label={t("app.openBotList")} aria-expanded={drawer}
        className={circle+" absolute start-3 top-3 z-20 border border-hairline bg-card md:hidden"} onClick={()=>setDrawer(true)}>
        <Menu size={19}/>
      </button>
      {drawer && <div aria-hidden className="absolute inset-0 z-30 bg-black/40 md:hidden" onClick={closeDrawer}/>}
      <aside aria-label={t("sidebar.aria")} ref={nav} tabIndex={-1} data-sidebar-root="" data-look="sidebar"
        className={(drawer ? "flex " : "hidden ")+"absolute inset-y-0 start-0 z-40 w-[min(100%,360px)] flex-col bg-frame outline-none md:relative md:flex md:w-[280px] md:shrink-0"}>
        <div className="flex h-[60px] items-center justify-end gap-1 px-4">
          <button type="button" className={circle+" me-auto md:hidden"} onClick={closeDrawer} aria-label={t("common.close")}><X size={18}/></button>
          {action(t("inbox.panel.title"),<Inbox size={16}/>)}
          {action(t("sidebar.searchAria"),<Search size={16}/>)}
          {action(t("sidebar.newOrShare"),<Plus size={16}/>)}
        </div>
        <button type="button" className="mx-3 mt-2 flex items-center gap-2 rounded-xl bg-ink/[0.065] p-1.5 text-sm font-medium" onClick={requireAccount}>
          <GuestKen size={42} fallback={avatar} /><span>{DEFAULT_BOT_NAME}</span><WebCeo />
        </button>
        <div className="mt-auto"><BrowserDownloads /></div>
        <div className="flex min-h-[68px] items-center justify-between gap-2 px-4 pb-[env(safe-area-inset-bottom)]">
          {user?.email || menuPlan ? <Suspense fallback={profileButton}>
            <BrowserProfileMenu key={user?.id ?? "guest"} email={user?.email} plan={menuPlan} openAccount={requireAccount}
              openSettings={user?.email ? () => { setDrawer(false); setSettings(true); } : undefined}
              closeDrawerForMenu={() => { if (drawer) closeDrawer(); }} />
          </Suspense> : profileButton}
          <button type="button" className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-full border border-hairline bg-app px-4 text-sm" onClick={requireAccount}>
            <span className="truncate">{t("sidebar.connectApps")}</span><Mail size={13} className="shrink-0 text-ink-tertiary"/>
          </button>
          {action(t("sidebar.nav.skills"),<Sparkles size={16}/>)}
        </div>
      </aside>
      <main data-window-card="" data-look="chat" inert={drawer} className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-app md:rounded-ss-xl md:rounded-se-xl md:rounded-es-xl">
        <StartupBotPlan key={user?.id ?? "guest"} home onMenuPlan={setMenuPlan} draft={text} onDraftTaken={consumeDraft} confirmExit={confirmPlanExit}
          verifyOnSignIn={!!user?.email && user.webConnected === false && !target && location.pathname !== "/connect"}
          languagePicker={<BrowserLanguage compact />} agent={<><GuestKen size={28} fallback={avatar} /><span>{DEFAULT_BOT_NAME}</span><WebCeo /></>}>
        <div className="relative flex min-h-[60px] items-center justify-end gap-2 px-3 md:px-5">
          <div className="absolute start-14 md:start-4"><BrowserLanguage compact /></div>
          <button type="button" aria-label={t("chat.openProfileAria",{name:DEFAULT_BOT_NAME})} onClick={requireAccount}
            className="absolute start-1/2 flex h-10 -translate-x-1/2 items-center gap-2 rounded-full border border-hairline bg-card ps-1.5 pe-3 text-sm font-medium shadow-sm rtl:translate-x-1/2">
            <GuestKen size={28} fallback={avatar} /><span>{DEFAULT_BOT_NAME}</span><WebCeo />
          </button>
          <div className="hidden lg:flex">{modelButton}</div>
          {action(t("task.newShort"),<Plus size={16}/>)}
          {action(t("chat.more"),<Ellipsis size={17}/>,"border border-hairline bg-card lg:hidden")}
        </div>
        <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto px-4 py-[min(14dvh,10rem)] text-center">
          <img alt="" width={64} height={64} className="mb-3 size-16" src="/startupbot-icon-192.png" />
          <h1 className="text-[26px] font-semibold tracking-tight">StartupBot</h1>
          <p className="mt-1 text-[17px] font-semibold text-ink-secondary">{t("brand.slogan")}</p>
        </div>
        <div className="mx-auto flex w-full max-w-[992px] items-end gap-2 px-4 pb-[max(12px,env(safe-area-inset-bottom))] md:pb-4">
          {action(t("common.add"),<Paperclip size={21} aria-hidden/>,"size-11 border border-hairline bg-card md:hidden")}
          <div className="flex min-w-0 flex-1 items-end gap-1.5 rounded-[23px] border border-ink/15 bg-card p-2 shadow-sm">
            {action(t("composer.attachFiles"),<Paperclip size={16} aria-hidden/>,"hidden size-7 bg-ink/[0.06] md:grid")}
            <textarea dir="auto" rows={1} placeholder={message} aria-label={message} value={text}
              className="block max-h-36 min-h-8 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-0.5 py-1 text-base leading-6 placeholder:text-ink-tertiary focus:outline-none md:min-h-7 md:text-sm md:leading-5"
              onChange={e=>{
                const field=e.currentTarget;
                field.style.height="auto";
                field.style.height=field.scrollHeight+"px";
                edit(field.value,(e.nativeEvent as InputEvent).isComposing);
              }}
              onCompositionEnd={e=>edit(e.currentTarget.value,false)}
              onKeyDown={e=>{
                if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){
                  e.preventDefault();
                  requireAccount();
                }
              }}/>
            {text.trim() ? <button type="button" data-composer-send="" aria-label={t("chat.send")} onClick={requireAccount}
              className="grid size-8 place-items-center rounded-full bg-ink text-app md:size-7"><ArrowUp size={18}/></button>
              : action(t("contextMenu.title"),<Gauge size={16}/>,"size-8 bg-ink/[0.06] md:size-7")}
          </div>
        </div>
        </StartupBotPlan>
      </main>
    </div>
    {settings && user?.email && <AccountDialog key={user.id} dismiss={() => setSettings(false)} label={t("settings.title")}>
      <h2 className="mb-4 pe-10 text-lg font-semibold">{t("settings.title")}</h2>
      <div ref={companyPanel} data-settings-look="simple" className="flex min-w-0 flex-col gap-3">
        <AccountAllowance>{menuPlan?.allowance}</AccountAllowance>
        <Suspense fallback={<span role="status">{t("history.loading")}</span>}><AccountCompanySettings /></Suspense>
      </div>
    </AccountDialog>}
    {dialog && <AccountDialog dismiss={dismiss} saving={savingProvider}>
      <BrowserAccount key={target} emailOnly={Boolean((target || billingTarget) && !user)} connector={connector}
        confirmConnect={() => confirmPlanExit.current?.() !== false}
        onProviderWrite={user ? setSavingProvider : undefined}
        confirmSignIn={() => {
          if (confirmPlanExit.current?.() !== false) return true;
          dismiss();
          return false;
        }}
        account={user} offline={offline} onSignedIn={complete} beforeOpen={id=>keepGuestDraft(id,text)} />
    </AccountDialog>}
  </AccountIconsProvider>;
}
