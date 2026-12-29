import { useEffect, useId, useRef, useState } from "react";
import { Phone } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { LINE_CONSENT, type LineState } from "../../shared/imessage-service";
import { botContact, isIMessagePhone, normalizeIMessageAddress, TEXTING_TERMS } from "../../shared/imessage";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { TextingPhoneField, defaultTextingPhoneDraft, textingPhoneNumber } from "./TextingPhoneField";
import { IMessageTermsConsent } from "./IMessageLinkForm";
import { SETTINGS_INPUT, SettingsField, SettingsFoldRow, SettingsMark } from "./SettingsPrimitives";

function accessNotice(error: unknown) {
  if (!(error instanceof ApiError)) return;
  if (error.status === 401) return t("cloudAccount.signInAgain");
  if (error.status === 403 && error.body?.error !== "billing") return t("imessage.ownerOnly");
}

type Action = "pair" | "verify" | "review" | "start" | "stop" | "unlink";

export function BotLineSettings({ bot }: { bot: { id: string; threadId: string; name: string } }) {
  const path = "/api/bots/" + encodeURIComponent(bot.id) + "/imessage-line?thread=" + encodeURIComponent(bot.threadId);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<LineState>();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [apple, setApple] = useState(false);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState(defaultTextingPhoneDraft);
  const [dedicated, setDedicated] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [approved, setApproved] = useState(false);
  const [paid, setPaid] = useState(false);
  const [carrier, setCarrier] = useState(false);
  const [notice, setNotice] = useState("");
  const [readNotice, setReadNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const seq = useRef(0);
  const kind = state?.kind ?? (dedicated && state?.canOrder ? "dedicated" : "shared");
  const address = apple ? (email.includes("@") ? normalizeIMessageAddress(email) : null) : textingPhoneNumber(phone);
  function clearSender() {
    setEmail(""); setPhone(defaultTextingPhoneDraft()); reset();
  }
  const purchase = kind === "dedicated" && state?.canOrder === true;
  const fallback = kind === "dedicated" && isIMessagePhone(address);
  const pairing = state?.pairing, session = state?.session, offer = state?.offer;
  const mayBeRunning = Boolean(session) || unconfirmed;
  const lastReply = session?.lastReply ?? state?.lastReply;
  const permitted = accepted && approved;
  const contact = state?.number ? botContact(state.number) : null;
  function reset() {
    setAccepted(false); setApproved(false); setPaid(false); setCarrier(false); setNotice("");
  }
  useEffect(() => {
    const abort = new AbortController();
    let reading = false;
    async function refresh() {
      if (reading || request.current) return;
      const rev = seq.current;
      reading = true;
      try {
        const result = await api<LineState>(path, { signal: abort.signal, background: true });
        if (typeof result?.configured !== "boolean") throw new Error("invalid_line_state");
        if (rev === seq.current && !abort.signal.aborted) {
          setState(result);
          setUnconfirmed(false);
          setReadNotice("");
        }
      } catch (error) {
        if (rev === seq.current && !abort.signal.aborted) {
          setState(undefined);
          const denied = accessNotice(error);
          const transient = !(error instanceof ApiError) || error.status >= 500 || [408, 429].includes(error.status);
          setUnconfirmed(transient && mayBeRunning);
          if (!transient) clearSender();
          setReadNotice(denied ?? t("line.failed"));
        }
      } finally { reading = false; }
    }
    void refresh();
    const timer = open || mayBeRunning ? setInterval(() => void refresh(), 6000) : undefined;
    return () => { clearInterval(timer); abort.abort(); };
  }, [path, open, mayBeRunning]);
  useEffect(() => () => request.current?.abort(), []);
  async function act(action: Action) {
    const revoke = action === "stop" || action === "unlink";
    if (request.current || (!revoke && !permitted)) return;
    if (action === "pair" && (!address || (purchase && !paid) || (fallback && !carrier))) return;
    const controller = new AbortController();
    request.current = controller;
    seq.current++;
    setBusy(true); setNotice(""); setReadNotice("");
    try {
      const input = revoke ? { action } : { action, provider: LINE_CONSENT, accept: TEXTING_TERMS,
        ...(action === "pair" ? { kind, peer: address, purchase, fallback } : {}),
        ...(action === "start" ? { token: offer?.token, consent: true } : {}) };
      const result = await api<LineState>(path, { method: "POST", headers: { "content-type": "application/json" },
        signal: controller.signal, timeoutMs: 65_000, body: JSON.stringify(input) });
      if (controller.signal.aborted) return;
      setState(result); setUnconfirmed(false); setPaid(false); setCarrier(false);
      if (revoke) { clearSender(); setState(await api<LineState>(path, { signal: controller.signal })); }
    } catch (err) {
      if (controller.signal.aborted) return;
      const reason = err instanceof ApiError ? err.body?.error : undefined;
      const denied = accessNotice(err);
      if (denied) {
        setState(undefined); setUnconfirmed(false); clearSender(); setReadNotice(denied); return;
      }
      setNotice(t(action === "verify" && reason === "awaiting_first_message" ? "line.awaitingFirst" :
        reason === "not_linked" ? "line.proofMissing" : reason === "model" ? "imessage.model" :
        reason === "line_inventory_denied" ? "line.inventoryDenied" :
        reason === "inventory" ? "line.inventory" : reason === "busy" ? "line.busy" : reason === "wait" ? "line.wait" : "line.failed"));
      setPaid(false);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <SettingsFoldRow id="bot-line" panelId={id} title={t("line.title")}
    subtitle={!open && readNotice ? readNotice : session ? t("imessage.running", { time: new Date(session.until).toLocaleTimeString(), count: session.remaining }) :
      state?.number ?? t("line.subtitle", { bot: bot.name })}
    leading={<SettingsMark><Phone size={18} /></SettingsMark>} open={open} onToggle={() => {
      if (busy) return;
      reset(); setOpen(!open);
    }}>
    {open && <section className="flex flex-col gap-3 px-4 pb-4 text-[13px] text-ink">
      {readNotice && <p role="alert">{readNotice}</p>}
      {notice && !readNotice && <p role="alert">{notice}</p>}
      {unconfirmed && <button type="button" className="ui-button self-start" disabled={busy} onClick={() => void act("stop")}>{t("imessage.stop")}</button>}
      {state && !state.configured && <>
        <p>{t("line.setup")}</p>
        <a href="https://docs.linqapp.com/channel/imessage/getting-started/authentication/" className="self-start underline" target="_blank" rel="noreferrer">{t("line.connect")}</a>
      </>}
      {state?.busy && <>
        <p role="status">{t("line.busy")}</p>
        <button type="button" className="ui-button self-start" disabled={busy} onClick={() => void act("unlink")}>{t("imessage.unlink")}</button>
      </>}
      {state?.configured && !state.busy && <>
        <p className="text-ink-secondary">{t("line.notice")} <a className="underline" href="https://dashboard.linqapp.com/"
          target="_blank" rel="noreferrer">{t("line.pricing")}</a></p>
        {state.order && <p role="status">{t(state.order === "pending" ? "line.pending" : "line.failed")}</p>}
        {state.stopped && <p role="status">{t(`imessage.${state.stopped}`)}</p>}
        {lastReply && <p role="status">{t(lastReply === "delivered" ? "line.delivered" : "line.accepted")}</p>}
        {(session ? session.skipped : state.skipped) && <p role="status">{t("line.skipped")}</p>}
        {session ? <>
          <p className="break-words"><bdi>{session.peer}</bdi> · {session.provider} · {session.model}</p>
          <button type="button" className="ui-button self-start" disabled={busy} onClick={() => void act("stop")}>{t("imessage.stop")}</button>
        </> : <>
          {!pairing && !state.linked && <>
            {state.canOrder && !state.kind && <label className="flex items-start gap-2">
              <input type="checkbox" checked={dedicated} disabled={busy} onChange={e => { setDedicated(e.target.checked); reset(); }} />
              {t("line.dedicated")}</label>}
            <p>{t(kind === "shared" ? "line.shared" : "line.personal")}</p>
            {apple ? <SettingsField label={t("imessage.apple")}>
              <input dir="ltr" type="email" autoComplete="off" maxLength={254} spellCheck={false} className={SETTINGS_INPUT}
                aria-label={t("imessage.address")} value={email} disabled={busy} onChange={e => { setEmail(e.target.value); reset(); }} />
            </SettingsField> : <TextingPhoneField label={t("imessage.number")} countryLabel={t("imessage.country")} disabled={busy}
              draft={phone} onChange={next => { setPhone(next); reset(); }} />}
            {address && <bdi dir="ltr" className="break-all text-ink-secondary tabular-nums">{address}</bdi>}
            <button type="button" className="self-start underline" disabled={busy} onClick={() => { clearSender(); setApple(!apple); }}>
              {t(apple ? "imessage.usePhone" : "imessage.useEmail")}</button>
          </>}
          <p className="text-ink-secondary">{t("line.background")}</p>
          <IMessageTermsConsent accepted={accepted} onAccept={setAccepted} disabled={busy} />
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={approved} disabled={busy} onChange={e => setApproved(e.target.checked)} />
            {t("line.agree")}</label>
          {pairing && state.number ? <>
            <p>{t("line.send", { peer: pairing.peer, number: state.number, time: new Date(pairing.expires).toLocaleTimeString() })}</p>
            <strong className="select-text font-mono" dir="ltr">{pairing.phrase}</strong>
            {pairing.phrase.endsWith(" ALLOW SMS") && <p>{t("line.fallback")}</p>}
            <QRCodeSVG value={(pairing.phrase.endsWith(" ALLOW SMS") ? "startupbot-imessage-v2:" : "startupbot-imessage-v1:") +
              JSON.stringify({ address: pairing.peer, destination: state.number, code: pairing.phrase, expires: pairing.expires })}
              size={190} level="M" marginSize={4} aria-label={t("imessage.link")} />
            <button className="ui-button self-start" type="button" disabled={busy || !permitted}
              onClick={() => void act("verify")}>{t("line.check")}</button>
          </> : state.linked ? <>
            <p>{t("imessage.linked")} <bdi>{state.linked}</bdi> · <bdi>{state.number}</bdi></p>
            {contact && <QRCodeSVG value={contact} size={144} marginSize={4} aria-label={t("line.contact")} />}
            {kind === "dedicated" && isIMessagePhone(state.linked) && <p>{t("line.fallback")}</p>}
            {offer && <p>{t("line.consent", { peer: state.linked, model: offer.provider + " / " + offer.model })}</p>}
            <button type="button" className="ui-button self-start" disabled={busy || !permitted}
              onClick={() => void act(offer ? "start" : "review")}>{t(offer ? "line.start" : "line.review")}</button>
          </> : <>
            {purchase && <label className="flex items-start gap-2">
              <input type="checkbox" checked={paid} disabled={busy} onChange={e => setPaid(e.target.checked)} />
              {t("line.charge")}</label>}
            {fallback && <label className="flex items-start gap-2">
              <input type="checkbox" checked={carrier} disabled={busy} onChange={e => setCarrier(e.target.checked)} />
              {t("line.fallback")}</label>}
            <button className="ui-button ui-button-primary self-start" type="button" onClick={() => void act("pair")}
              disabled={busy || !address || !permitted || (purchase && !paid) || (fallback && !carrier) || state.order === "failed"}>
              {t(purchase ? "line.order" : state.order === "pending" ? "line.status" : "line.assign")}</button>
          </>}
        </>}
        {(state.number || state.linked || state.pairing) && <button type="button" className="ui-button self-start"
          disabled={busy} onClick={() => void act("unlink")}>{t("imessage.unlink")}</button>}
      </>}
    </section>}
  </SettingsFoldRow>;
}
