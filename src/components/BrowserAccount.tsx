import { SignOutConfirm } from "./settings/SignOutConfirm";
import { AccountAppearance } from "./AccountAppearance";
import { scopePictures } from "@/lib/browser-sent-pictures";
import { connectorLinkTarget } from "@/lib/business-link";
import { DesktopInstallers } from "./BrowserDownloads";
import { useEffect, useRef, useState } from "react";
import { requestOpenRouter } from "@/lib/browser-openrouter";
import { Select } from "./Select";
import directModels from "../../shared/direct-models.json";
import providers from "../../shared/browser-providers.json";
import { desktopPlans, desktopPlanNotice } from "@/lib/browser-plans";
import { ProviderMark } from "./ProviderIcons";
import { productName } from "@/lib/brand";
import { t } from "@/lib/i18n";
import { bindBrowserSession, serverFetch } from "@/lib/relay-server";
import { BrowserEmail, type WebAccount } from "./BrowserEmail";
import { FIELD, LINK, PRIMARY_WIDE } from "./cloud-buy/parts";


const post = (path: string, data: object) => serverFetch(path, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
});

export function watchSession(id: string) {
  const name = "startupbot.web.session";
  try {
    if (localStorage.getItem(name) !== id) {
      const language = localStorage.getItem("omb-language");
      localStorage.clear();
      sessionStorage.clear();
      if (language) localStorage.setItem("omb-language", language);
      localStorage.setItem(name, id);
    }
    // WebKit can clear site data without dispatching a storage event for the session key.
    // Check the current marker, including when a suspended tab returns to the foreground.
    let leaving = false;
    const checkSession = () => {
      if (leaving || localStorage.getItem(name) === id) return;
      leaving = true;
      scopePictures();
      location.replace("/");
    };
    window.addEventListener("storage", checkSession);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) checkSession();
    });
  } catch { /* Storage can be disabled. */ }
  window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
}

type Provider = (typeof providers)[number];
type ProviderCredential = {key:string} | {oauth:{state:string;code:string}};

const vi = () => document.documentElement.lang.startsWith("vi");
function ProviderOptions({ select }: { select(p: Provider): void }) {
  const [expanded, setExpanded] = useState(false);
  return <div className="mt-3 flex w-full flex-col items-center gap-2">
    <div data-provider-grid="" className="flex w-full flex-wrap items-center justify-center gap-2">
      {providers.slice(0, expanded ? providers.length : 9).map(p =>
        <button key={p.id} type="button" className="ui-button ui-button-pill" data-provider={p.id}
          title={desktopPlans[p.id] ?? (p.id === "openrouter" ? "OpenRouter OAuth · API" : p.service + " API")} aria-label={t("onboarding.meet.connectNamed", {name:p.name})}
          onClick={()=>select(p)}>
          {p.id !== "minimax" && <ProviderMark driverKind={p.driver} size={16}/>}
          {p.name}
        </button>
      )}
    </div>
    {!expanded && <button className="ui-button ui-button-ghost ui-button-sm" type="button"
      onClick={()=>setExpanded(true)}>{t("onboarding.meet.seeMore")}</button>}
  </div>;
}

export function BrowserAccount({ offline, account, onSignedIn, beforeOpen, confirmConnect, onProviderWrite, confirmSignIn, emailOnly = false, connector }: {
  offline: boolean; emailOnly?: boolean; account?: WebAccount; connector?: ReturnType<typeof connectorLinkTarget>;
  onSignedIn(account: WebAccount): void; beforeOpen(id: string): void; confirmConnect?(): boolean;
  onProviderWrite?(pending: boolean): void;
  confirmSignIn?(): boolean;
}) {
  const [choice,setChoice] = useState<Provider>();

  return <section data-connector-setup={connector?.slug} className="mx-auto flex w-full max-w-[570px] flex-col items-center py-2 text-center text-ink">
    <header className="mb-4 text-center">
      <img src="/startupbot-icon-192.png" className="mx-auto mb-2 size-14 sm:size-[72px]" alt="" />
      <h1 className="text-[28px] font-normal leading-[34px] tracking-tight">{productName()}</h1>
      <p className="mt-1 text-[17px] font-semibold leading-6">{connector ? t("onboarding.meet.connectNamed", {name:connector.label}) : t("brand.slogan")}</p>
    </header>
    {choice && !emailOnly ? <ConnectModel key={choice.id} choice={choice} account={account}
      beforeOpen={beforeOpen} confirmConnect={confirmConnect} onProviderWrite={onProviderWrite} cancel={()=>setChoice(undefined)} connector={connector} /> : <>
    {!account ? <div className="w-full min-w-0 text-start">
    {offline && <p role="alert" className="mb-4 text-sm text-danger">{t("settings.account.connectionFailed")}</p>}
    <BrowserEmail onSignedIn={onSignedIn} confirmSignIn={confirmSignIn} />
      {!emailOnly && <p className="mt-3 text-center text-[12px] leading-4 text-ink-secondary">{t("onboarding.meet.orConnect")}</p>}
    </div> : <>
      {account.email && !connector && <AccountAppearance />}
      {account.email && <p className="break-all text-sm text-ink-secondary">{account.email}</p>}
      <h2 className="mt-2 text-base font-medium">{connector ? t("apps.browser.setupAI", {name:connector.label}) : t("cloudSetup.engine.title")}</h2>
    </>}
    {!emailOnly && <ProviderOptions select={setChoice}/>}
    {account && <AccountActions/>}
    </>}
  </section>;
}

function AccountActions() {
  const [error,setError] = useState(false);
  const [confirm,setConfirm] = useState(false);
  async function signOut() {
    const response = await post("/api/auth/logout", {}).catch(()=>null);
    if (response?.ok) { scopePictures(); localStorage.clear(); location.replace("/"); }
    else setError(true);
  }
  return <div className="mt-3 grid gap-2 text-sm">
    {location.pathname === "/connect" && <>
      <a href="/">{t("common.cancel")}</a>
      <button className={LINK} type="button" onClick={async () => {
        const response = await serverFetch("/api/web/provider", { method:"DELETE" }).catch(()=>null);
        if (response?.ok) location.replace("/");
        else setError(true);
      }}>{t("keys.removeKey")}</button>
    </>}
    <button className={LINK} type="button" onClick={()=>setConfirm(true)}>{t("settings.account.signOutShort")}</button>
    {confirm && <SignOutConfirm browser here={location.host} onConfirm={signOut} onClose={()=>setConfirm(false)}/>}
    {error && <p role="alert">{t("settings.account.connectionFailed")}</p>}
  </div>;
}

export function ConnectModel({ choice, account, beforeOpen, confirmConnect, onProviderWrite, cancel, manage, connector }: {
  manage?: "add" | "replace" | "another";
  confirmConnect?(): boolean;
  onProviderWrite?(pending: boolean): void;
  connector?: ReturnType<typeof connectorLinkTarget>;
  choice: Provider; account?: WebAccount; beforeOpen(id:string): void; cancel(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [model,setModel] = useState("");
  const [suggestion,setSuggestion] = useState("");
  const choices = new Set<string>(directModels[choice.id as keyof typeof directModels] ?? [choice.model]);
  if (suggestion) choices.add(suggestion);
  const isVi = vi();
  const [popupLink,setPopupLink] = useState("");
  const [waiting,setWaiting] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(()=>()=>pending.current?.abort(), []);
  const router = choice.id === "openrouter";
  async function connect(credential: ProviderCredential) {
    if (confirmConnect?.() === false) return;
    onProviderWrite?.(true);
    try {
      await saveProvider(credential);
    } finally {
      onProviderWrite?.(false);
    }
  }
  async function saveProvider(credential: ProviderCredential) {
    // A paid chat can open setup with existing API keys. Omitting manage replaces them all.
    const response = await post(account || manage ? "/api/web/provider" : "/api/web/temporary", {
      ...credential, provider:choice.id, ...(model ? {model} : {autoModel:true}), manage:manage ?? (account ? "add" : undefined),
    });
    if (response.ok) {
      const result = await response.json();
      // Settings writes rotate the browser session even after the sheet closes.
      if (!manage && !form.current) return;
      if (!result.connected || !result.id) throw Error();
      if (manage) return beforeOpen(result.id);
      if (account && account.id !== result.id) bindBrowserSession(result.id, account.environmentId);
      if (!account || account.id !== result.id) watchSession(result.id);
      beforeOpen(result.id);
      if (connector && location.pathname === "/" && connectorLinkTarget(location.hash)?.slug === connector.slug) return location.reload();
      return location.replace("/");
    }
    if (response.status === 409) {
      if (response.headers.get("x-startupbot-workspace-changed") === "1") {
        setError(isVi ? "Phiên đăng nhập đã thay đổi. Tải lại trang để tiếp tục." : "Your session changed. Refresh the page to continue.");
        return;
      }
      const {suggest} = await response.json();
      if (typeof suggest === "string" && suggest) {
        setSuggestion(suggest);
        setModel(suggest);
        setError(isVi ? "Hãy kiểm tra mô hình thay thế ở trên và xác nhận để kết nối." : "Check the available model above and confirm to connect.");
        return;
      }
    }
    setError(response.status === 422 && "key" in credential ? (isVi ? "Kiểm tra khóa API và quyền dùng mô hình." : "Check your API key and model access.") :
      response.status === 429 ? t("personalInbox.rateLimit") : t("settings.account.connectionFailed"));
  }
  async function signIn() {
    if (pending.current || busy) return;
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setBusy(true);
    setWaiting(true);
    const timer = setTimeout(()=>controller.abort(), 600000);
    try {
      const oauth = await requestOpenRouter(controller.signal, setPopupLink);
      if (controller.signal.aborted) return;
      setWaiting(false);
      setPopupLink("");
      await connect({oauth});
    } catch {
      if (!controller.signal.aborted) setError(t("settings.account.connectionFailed"));
    } finally {
      clearTimeout(timer);
      setPopupLink("");
      setWaiting(false);
      setBusy(false);
      pending.current = null;
    }
  }
  const plan = desktopPlans[choice.id];
  const [useKey, setUseKey] = useState(manage==="replace");
  if (plan && !useKey && !manage) return <div className="grid w-full max-w-[420px] gap-3 text-sm" data-plan={choice.id}>
    <h2 className="flex items-center justify-center gap-2 text-base font-semibold">
      <ProviderMark driverKind={choice.driver} size={20}/><bdi>{plan}</bdi>
    </h2>
    <p className="text-balance leading-5 text-ink-secondary">{desktopPlanNotice(document.documentElement.lang)}</p>
    {!connector && <DesktopInstallers/>}
    <button className="ui-button ui-button-lg min-h-11 w-full whitespace-normal" type="button"
      data-api-choice="" onClick={() => setUseKey(true)}>{t("postiz.useKey")}</button>
    <button className={LINK + " min-h-11"} type="button" onClick={cancel}>{t("common.cancel")}</button>
  </div>;
  return <form ref={form} className="grid w-full max-w-[420px] gap-3 text-start text-sm" onSubmit={async event => {
    event.preventDefault();
    if (busy) return;
    const key = String(new FormData(event.currentTarget).get("apiKey") || "").trim();
    setBusy(true);
    setError("");
    try {
      await connect({key});
    } catch { setError(t("settings.account.connectionFailed")); }
    finally { setBusy(false); }
  }}>
    <h2 className="flex items-center justify-center gap-2 text-base font-semibold">
      {choice.id !== "minimax" && <ProviderMark driverKind={choice.driver} size={18}/>}
      {choice.name}
    </h2>
    {manage && plan && <><p className="leading-5 text-ink-secondary">{plan} · {desktopPlanNotice(document.documentElement.lang)}</p><DesktopInstallers/></>}
    <div data-web-default="" className="grid min-w-0 gap-2">
      <span className="font-medium">{t("model.simple.model")}</span>
      <Select aria-label={t("model.simple.model")} data-connect-model="" className="w-full min-w-0" dir="ltr"
        value={model} disabled={busy} onChange={event => { setModel(event.target.value); setError(""); }}>
        <option value="">{t("browserAI.automatic")}</option>
        {Array.from(choices, id => <option key={id} value={id}>{id}</option>)}
      </Select>
    </div>
    {router && <>
      <p className="leading-5 text-ink-secondary">{t("keys.openrouter.desc")}</p>
      {popupLink ? <a className={LINK} href={popupLink} target="_blank" rel="noopener noreferrer">OpenRouter OAuth ↗</a>
        : <button data-openrouter-oauth="" type="button" className={PRIMARY_WIDE} disabled={busy}
          onClick={signIn}>{waiting ? t("mcp.auth.waiting") : t("onboarding.meet.connectNamed", {name:"OpenRouter"}) + " ↗"}</button>}
    </>}
    <label className="grid gap-2 font-medium">{choice.service} · {t("apiInstances.key")}
      <input className={FIELD + " web-credential"} required type="password" dir="ltr" spellCheck={false} autoCapitalize="none" name="apiKey" placeholder={choice.service + " " + t("apiInstances.key")} autoComplete="off" maxLength={512} readOnly={busy} />
    </label>
    <a className={LINK} href={choice.keys} target="_blank" rel="noopener noreferrer">{t("browserAI.getKey")} · {choice.service} ↗</a>
    {!manage && !account && <p className="leading-5">{t("browserAI.history")}</p>}
    <p className="leading-5 text-ink-secondary">
      {t("browserAI.encrypted")}
      {choice.id === "openai" && <> {t("browserAI.subscription")}</>}
      {(account || manage) && <> {t("browserAI.context")}</>}
    </p>
    {error && <p role="alert" className="text-danger">{error}</p>}
    <button type="submit" className={router ? "ui-button ui-button-lg min-h-11 w-full whitespace-normal" : PRIMARY_WIDE} disabled={busy}>{busy ? "…" : router ? t("postiz.useKey") : t("onboarding.meet.connectNamed", { name: choice.service })}</button>
    <button type="button" className={LINK} disabled={busy && !waiting} onClick={()=>{pending.current?.abort();cancel();}}>{t("common.cancel")}</button>
  </form>;
}
