import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { activeLocale, t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { TEXTING_TERMS, botContact, normalizeIMessageAddress, type IMessageChallenge, type IMessageLink, type IMessageState } from "../../shared/imessage";
import { SETTINGS_INPUT, SettingsField } from "./SettingsPrimitives";

type Consent = { accepted: boolean; onAccept(value: boolean): void };

export function IMessageTermsConsent({ accepted, onAccept, disabled }: Consent & { disabled: boolean }) {
  const legal = "https://startupbot.ai/" + (activeLocale() === "vi" ? "vi" : "en") + "/";
  return <label className="flex items-start gap-2">
    <input type="checkbox" checked={accepted} disabled={disabled} onChange={e => onAccept(e.target.checked)} />
    <span>{t("imessage.agree")} <a className="underline" href={legal + "terms/#texting"} target="_blank" rel="noreferrer">{t("imessage.terms")}</a>
    {t("imessage.read")} <a className="underline" href={legal + "privacy/#texting"} target="_blank" rel="noreferrer">{t("imessage.privacy")}</a>.</span>
  </label>;
}

export function IMessageLinkForm({ path, links, onUpdate, accepted, onAccept }: Consent & {
  path: string; links: IMessageLink[]; onUpdate(state: IMessageState): void;
}) {
  const vi = activeLocale() === "vi";
  const [apple, setApple] = useState(false);
  const [country, setCountry] = useState(vi ? "+84" : "+1");
  const [value, setValue] = useState("");
  const [code, setCode] = useState("");
  const local = value.trim();
  const address = apple || local.startsWith("+") ? local : country.trim() + (country.trim() === "+84" ? local.replace(/^0/, "") : local);
  const [destination, setDestination] = useState(links[0]?.destination ?? "");
  const [challenge, setChallenge] = useState<IMessageChallenge>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (!challenge) return;
    const timer = setTimeout(() => {
      setChallenge(undefined); setCode(""); setNotice(t("imessage.expired"));
    }, Math.max(0, challenge.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [challenge]);
  const linkedDestination = links[0]?.destination;
  useEffect(() => { if (linkedDestination) setDestination(linkedDestination); }, [linkedDestination]);
  const normalized = value.trim() ? normalizeIMessageAddress(address) : null;
  const contact = botContact(destination);
  async function run(action: "link" | "verify" | "unlink", sendCode = false) {
    if (abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setNotice("");
    try {
      const data = action === "link" ? { action, address, destination, sendCode, accept: accepted ? TEXTING_TERMS : undefined } :
        action === "verify" ? { action, id: challenge?.id, ...(!challenge?.code && { code: "SB-" + code }) } : { action };
      const result = await api<IMessageChallenge & IMessageState>(path,
        { signal: controller.signal, method: "POST", timeoutMs: 125_000,
          headers: { "content-type": "application/json", "accept-language": vi ? "vi" : "en" }, body: JSON.stringify(data) });
      if (controller.signal.aborted) return;
      if (action === "link") { setChallenge(result); setCode(""); }
      else {
        setChallenge(undefined);
        setValue(""); setCode("");
        if (action === "unlink") setDestination("");
        onUpdate(result);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error instanceof ApiError ? error.body?.error : undefined;
      setNotice(t(code === "first_contact" ? "imessage.first" : code === "wait" ? "imessage.wait" :
        code === "cancelled" ? "imessage.cancelled" : code === "automation" ? "imessage.automation" :
        code === "uncertain" || (action === "link" && sendCode && !code) ? "imessage.uncertain" : code === "messages_access" ? "imessage.access" : code === "not_linked" ? "imessage.notLinked" : "imessage.error"));
      if (challenge && challenge.expires <= Date.now()) setChallenge(undefined);
    } finally {
      abort.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const blocked = busy || !accepted || !contact || !normalized || apple !== normalized.includes("@") ||
    normalized === normalizeIMessageAddress(destination) || links.some(link => link.address === normalized);
  return <div className="flex flex-col gap-2">
    {links.length > 0 && <>
      <p>{t("imessage.linked")} <bdi>{links.map(item => item.address).join(", ")}</bdi></p>
      <button className="ui-button self-start" type="button" disabled={busy} onClick={() => void run("unlink")}>{t("imessage.unlink")}</button>
    </>}
    {notice && <p role="status">{notice}</p>}
    {challenge ? <>
      {!challenge.code ? <SettingsField label={t("imessage.enter", { address: challenge.address })}>
        <input className={SETTINGS_INPUT} dir="ltr" inputMode="numeric" autoComplete="one-time-code" value={code}
          onChange={e => setCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 9))} />
      </SettingsField> : <>
        <p>{t("imessage.challenge", { address: challenge.address, target: challenge.destination,
          time: new Date(challenge.expires).toLocaleTimeString() })}</p>
        <QRCodeSVG value={"startupbot-imessage-v1:" + JSON.stringify({ address: challenge.address, destination: challenge.destination,
          code: challenge.code, expires: challenge.expires })} size={208} level="M" marginSize={4} aria-label={t("imessage.link")} />
        <p>{t("imessage.ios")}</p>
        <strong dir="ltr" className="select-text font-mono text-[16px]">{challenge.code}</strong>
      </>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ui-button" disabled={busy} onClick={() => { setChallenge(undefined); setCode(""); setNotice(""); }}>{t("common.cancel")}</button>
        <button type="button" className="ui-button" disabled={busy || (!challenge.code && code.length !== 9)} onClick={() => void run("verify")}>{t("imessage.verify")}</button>
      </div>
    </> : <>
      <SettingsField label={t("imessage.destination")}>
        <input dir="ltr" className={SETTINGS_INPUT} maxLength={254} autoComplete="off" spellCheck={false} value={destination}
          disabled={busy || links.length > 0} onChange={e => { setDestination(e.target.value); onAccept(false); }} />
      </SettingsField>
      <SettingsField label={t(apple ? "imessage.apple" : "imessage.number")} hint={t("imessage.format")}>
        <div className="flex min-w-0 gap-2" dir="ltr">
          {!apple && <input className={SETTINGS_INPUT + " max-w-20"} value={country} maxLength={4} type="tel"
            aria-label={t("imessage.country")} disabled={busy} onChange={e => { setCountry(e.target.value); onAccept(false); }} />}
          <input className={SETTINGS_INPUT + " min-w-0"} maxLength={254} autoComplete="off" spellCheck={false} value={value}
            aria-label={t("imessage.address")} type={apple ? "email" : "tel"} disabled={busy} onChange={e => { setValue(e.target.value); onAccept(false); }} />
        </div>
      </SettingsField>
      <button type="button" className="self-start underline" disabled={busy}
        onClick={() => { setApple(!apple); setValue(""); onAccept(false); setNotice(""); }}>
        {t(apple ? "imessage.usePhone" : "imessage.useEmail")}</button>
      <p>{t("imessage.startFromPhone")}</p>
      <p>{t("imessage.fees")}</p>
      <IMessageTermsConsent accepted={accepted} onAccept={onAccept} disabled={busy} />
      <button type="button" className="ui-button self-start" disabled={blocked}
        onClick={() => void run("link", true)}>{t("imessage.sendCode")}</button>
      <button type="button" className="self-start underline" disabled={blocked}
        onClick={() => void run("link")}>{t("imessage.qr")}</button>
    </>}
    {contact && !challenge && links.length > 0 && <figure className="flex flex-wrap items-center gap-3">
      <QRCodeSVG value={contact} size={144} level="M" marginSize={4} aria-hidden="true" className="rounded-lg" />
      <figcaption className="min-w-0 flex-1 break-words">{t("imessage.contact")} <bdi>{destination}</bdi></figcaption>
    </figure>}
  </div>;
}
