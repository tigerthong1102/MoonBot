import { useEffect, useId, useRef, useState } from "react";
import { Mail } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { AGENTMAIL_CONSENT, EMAIL_READ_TOOL_NAMES, EMAIL_SLUG, type EmailConnectRequest, type EmailSignInHint } from "../../shared/email";
import { TEXTING_TERMS } from "../../shared/imessage";
import { activeLocale, t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import type { Bot } from "@/state/store";
import { EmailConnectForm } from "./EmailCard";
import { isConnectorToolsRecordShape } from "@/lib/connector-grants";
import type { BotPatch } from "./bot-settings/useBotSettingsDerived";
import { botMailChanged } from "./bot-settings/bot-mail-availability";
import { CommandLine, SettingsFoldRow, SettingsMark } from "./SettingsPrimitives";

type Option = { id: string; name: string; revision: string };
type Status = { disconnected?: boolean; disconnectedRevision?: string; address?: string; assignment?: string;
  sending: boolean; allowed: boolean; routines: Option[]; active?: string; until?: number; interruptedAt?: number; checkAccess?: boolean;
  managed?: { available: boolean; connected: boolean; known: boolean; domain?: string } };
type Action = { useShared: true; disconnectedRevision: string } | { routine: null } | { routine: string; revision: string };

function MailboxHandoff({ address }: { address: string }) {
  // TextingAddress.isMailbox rejects mailto header separators even after percent decoding.
  const scannable = address.length <= 320 && !address.startsWith(".") && !address.includes("..") && !address.includes(".@") &&
    /^[a-zA-Z0-9.!$%*+'=^_`{|}~/-]{1,200}@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/u.test(address);
  if (!scannable) return <div dir="ltr"><CommandLine command={address} copyLabel={t("common.copy")} /></div>;
  return <>
    <p dir="ltr" className="select-text break-words font-medium">{address}</p>
    <QRCodeSVG value={"mailto:" + encodeURIComponent(address).replace("%40", "@")} marginSize={4} size={144} level="M" className="rounded-lg" aria-hidden="true" />
  </>;
}

type AddressProps = {
  bot: Pick<Bot, "name" | "id" | "connectorScopes" | "connectorTools" | "composio"> & { busy?: boolean };
  patch?: (change: BotPatch) => void;
};

// A first mailbox has no Connected apps row yet. Change only this bot's missing
// Email permission. Preserve all account limits and never enable a disabled app family.
function mailReadGrant({ connectorScopes: scopes, connectorTools: tools, composio }: AddressProps["bot"]): BotPatch | undefined {
  if (composio === false || (tools !== undefined && !isConnectorToolsRecordShape(tools))) return;
  const existing = tools?.[EMAIL_SLUG]?.tools;
  const needsTools = tools !== undefined && existing !== "*" && !existing?.includes("EMAIL_READ_MESSAGE");
  if (!needsTools && (!scopes || scopes.apps[EMAIL_SLUG])) return;
  return {
    ...(scopes && { connectorScopes: { ...scopes, apps: { ...scopes.apps, [EMAIL_SLUG]: scopes.apps[EMAIL_SLUG] ?? "read" as const } } }),
    ...(needsTools && { connectorTools: { ...tools, [EMAIL_SLUG]: { tools: [...new Set([...(existing ?? []), ...EMAIL_READ_TOOL_NAMES])] } } }),
  };
}

export function BotAddressSettings(props: AddressProps) {
  return <AddressPanel key={props.bot.id} {...props} />;
}

function AddressPanel({ bot, patch }: AddressProps) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status>();
  const [accepted, setAccepted] = useState(false);
  const [providerAccepted, setProviderAccepted] = useState(false);
  const [claimFailed, setClaimFailed] = useState(false);
  const [error, setError] = useState<"botAddress.failed" | "botAddress.denied" | "imessage.ownerOnly" | "cloudAccount.signInAgain">();
  const [busy, setBusy] = useState(false);
  const id = useId();
  const pending = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const path = "/api/email/bot-address/" + encodeURIComponent(bot.id);
  const legal = "https://startupbot.ai/" + (activeLocale() === "vi" ? "vi" : "en") + "/";
  const domain = status?.managed?.domain;
  const grant = patch && status?.allowed === false && !status.address ? mailReadGrant(bot) : undefined;
  const disconnectedRevision = status?.disconnectedRevision;
  function lostAccess(reason: unknown) {
    if (!(reason instanceof ApiError) || (reason.status !== 403 && reason.status !== 401)) return false;
    setStatus(undefined);
    setAccepted(false);
    setProviderAccepted(false);
    setClaimFailed(false);
    setError(reason.status === 401 ? "cloudAccount.signInAgain" : reason.body?.error === "bot_email_permission_required"
      ? "botAddress.denied" : "imessage.ownerOnly");
    return true;
  }
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!open || !status?.active || !status.until) return;
    const controller = new AbortController();
    let reading = false;
    const refresh = async () => {
      if (pending.current || reading) return;
      const before = sequence.current;
      reading = true;
      try {
        const result = await api<Status>(path, { signal: controller.signal, background: true });
        if (!controller.signal.aborted && before === sequence.current) { setStatus(result); setError(undefined); }
      } catch (reason) {
        if (!controller.signal.aborted && before === sequence.current && !lostAccess(reason)) setError("botAddress.failed");
      }
      finally { reading = false; }
    };
    const interval = setInterval(() => void refresh(), 30_000);
    const expiry = setTimeout(() => void refresh(), Math.max(0, status.until - Date.now()) + 1);
    return () => { controller.abort(); clearInterval(interval); clearTimeout(expiry); };
  }, [open, path, status?.active, status?.until]);

  async function update(method: "GET" | "PUT" | "DELETE", action?: Action) {
    if (pending.current) return;
    const reviewed = method === "DELETE" || (action && "routine" in action);
    if (reviewed && !status?.assignment) { setError("botAddress.failed"); return; }
    const body = reviewed ? { ...action, assignment: status?.assignment } : action;
    const controller = new AbortController();
    pending.current = controller;
    sequence.current++;
    setBusy(true);
    setError(undefined);
    try {
      const result = await api<Status>(path, { method, ...(body && { body: JSON.stringify(body) }), signal: controller.signal });
      if (!controller.signal.aborted) {
        setStatus(result);
        if (method === "DELETE" || (action && "useShared" in action)) botMailChanged(bot.id);
        if (method === "DELETE") { setAccepted(false); setProviderAccepted(false); }
      }
    } catch (reason) { if (!controller.signal.aborted && !lostAccess(reason)) setError("botAddress.failed"); }
    finally { pending.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  async function connect(fields: EmailConnectRequest | { provider: "agentmail"; domain: string; consent: typeof AGENTMAIL_CONSENT }) {
    const refusal = { error: t("botAddress.failed") };
    if (pending.current || !accepted || !status?.allowed) return refusal;
    if ("provider" in fields && (!providerAccepted || !status.managed?.available || fields.domain !== status.managed.domain)) return refusal;
    const controller = new AbortController();
    pending.current = controller;
    sequence.current++;
    setBusy(true);
    setError(undefined);
    setClaimFailed(false);
    try {
      const result = await api<{ ok: true; value: Status } | { ok: false; needsServer?: boolean; signIn?: EmailSignInHint }>(path, {
        method: "POST", body: JSON.stringify({ ...fields, accept: TEXTING_TERMS }), signal: controller.signal, timeoutMs: 150_000,
      });
      if (!result.ok) {
        if ("provider" in fields && !controller.signal.aborted) setClaimFailed(true);
        if (result.signIn?.app === "outlook") return { error: t("botAddress.noPassword") };
        return { ...refusal, needsServer: result.needsServer, signIn: result.signIn };
      }
      if (!controller.signal.aborted) {
        setStatus(result.value); setAccepted(false); setProviderAccepted(false);
        botMailChanged(bot.id);
      }
      return null;
    } catch (reason) {
      if (!controller.signal.aborted && !lostAccess(reason) && "provider" in fields) setClaimFailed(true);
      return refusal;
    }
    finally { pending.current = null; if (!controller.signal.aborted) setBusy(false); }
  }

  return <SettingsFoldRow panelId={id} id="bot-address" title={t("botAddress.title")} subtitle={t("botAddress.subtitle", { bot: bot.name })}
    leading={<SettingsMark><Mail size={18} /></SettingsMark>} open={open}
    onToggle={() => {
      if (busy) return;
      if (!open) void update("GET");
      setOpen(!open); setStatus(undefined); setAccepted(false); setProviderAccepted(false); setError(undefined); setClaimFailed(false);
    }}>
    {open && <div className="flex flex-col gap-3 px-4 pb-4 text-[13px] text-ink">
      <p>{t("botAddress.scope", { bot: bot.name })}</p>
      {error && <p role="alert">{t(error)}</p>}
      {status && !status.allowed && (grant && patch ? <>
        <p>{t("botAddress.grantRead", { bot: bot.name })}</p>
        <button type="button" data-grant-mail-read className="ui-button self-start" disabled={busy || bot.busy}
          onClick={() => patch(grant)}>{t("email.title")} · {t("botAccess.scopes.read")}</button>
      </> : <p>{t("botAddress.denied")}</p>)}
      {status?.disconnected && status.allowed && <>
        <p>{disconnectedRevision ? t("botAddress.sharedScope", { bot: bot.name }) : t("botAddress.disconnected")}</p>
        {disconnectedRevision && <button className="ui-button self-start" type="button" disabled={busy}
          onClick={() => void update("PUT", { useShared: true, disconnectedRevision })}>{t("botAddress.shared")}</button>}
      </>}
      {status?.address ? <>
        <MailboxHandoff address={status.address} />
        {!status.sending && <p>{t("botAddress.readOnly")}</p>}
        {status.managed?.connected && <p>{t("botAddress.managedDetails")}</p>}
        {status.interruptedAt && status.allowed && <p role="alert">{t(status.checkAccess ? "botAddress.checkAccess" : "botAddress.interrupted", {
          time: new Date(status.interruptedAt).toLocaleTimeString(activeLocale()) })}</p>}
        {status.active && status.until ? <>
          <p role="status">{t("botAddress.active", { name: status.routines.find(r => r.id === status.active)?.name ?? "",
            time: new Date(status.until).toLocaleTimeString(activeLocale()) })}</p>
          <button className="ui-button self-start" type="button" disabled={busy} onClick={() => void update("PUT", { routine: null })}>{t("botAddress.pause")}</button>
        </> : status.allowed && <>
          <p>{t("botAddress.routines")}</p>
          {status.routines.map(r => <button type="button" key={r.id} disabled={busy} className="ui-button self-start"
            onClick={() => void update("PUT", { routine: r.id, revision: r.revision })}>{t("botAddress.watch", { name: r.name })}</button>)}
        </>}
        <button className="ui-button self-start" type="button" disabled={busy} onClick={() => void update("DELETE")}>
          {t("email.disconnect", { address: status.address })}</button>
      </> : status?.allowed && <>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={accepted} disabled={busy} onChange={event => setAccepted(event.target.checked)} />
          <span>{t("imessage.agree")} <a className="underline" href={legal + "terms/#texting"} target="_blank" rel="noopener noreferrer">{t("imessage.terms")}</a>
            {t("imessage.read")} <a className="underline" href={legal + "privacy/#texting"} target="_blank" rel="noopener noreferrer">{t("imessage.privacy")}</a>.</span>
        </label>
        {status.managed?.available && domain ? <>
          <p>{t("botAddress.managedDetails")} <a className="underline" target="_blank" rel="noopener noreferrer" href="https://www.agentmail.to/pricing">{t("botAddress.managedPricing")}</a></p>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={providerAccepted} disabled={busy} onChange={event => setProviderAccepted(event.target.checked)} />
            <span>{t("botAddress.managedAccept")}</span>
          </label>
          <button className="ui-button self-start" type="button" disabled={busy || !accepted || !providerAccepted}
            onClick={() => void connect({ provider: "agentmail", domain, consent: AGENTMAIL_CONSENT })}>
            {t(status.managed.known ? "botAddress.managedReconnect" : "botAddress.managedCreate", { domain })}</button>
          {claimFailed && <p role="alert">{t("botAddress.managedFailed")}</p>}
        </> : <p>{t("botAddress.managedUnavailable")}</p>}
        <p className="font-medium">{t("botAddress.managedManual")}</p>
        <fieldset className="min-w-0" disabled={!accepted || busy}><EmailConnectForm submit={connect} /></fieldset>
      </>}
      {(status?.address || status?.allowed === false || error === "botAddress.failed" || error === "botAddress.denied") && <button type="button" disabled={busy} className="ui-button self-start"
        onClick={() => void update("GET")}>{t("organization.refresh")}</button>}
    </div>}
  </SettingsFoldRow>;
}
