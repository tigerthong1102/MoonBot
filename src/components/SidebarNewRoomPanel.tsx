// Modified for StartupBot.
import { isPlaceId } from "@/lib/place-chat";
import { jevRoomRoutingOn } from "@/lib/group-routing";
import { newRoomName, newRoomResponder } from "../../shared/new-room";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { track } from "@/lib/analytics";
import { useStoreDispatch, useStoreSelector, sameFields } from "@/state/store-select";
import { t } from "@/lib/i18n";
import { imeComposing } from "@/lib/send-key";
import { randomUuid } from "@/lib/random-uuid";
import { BotPickerList } from "./BotPickerList";
import languages from "../../shared/localization/registry.json";
import { Select } from "./Select";
import { EmailCodeForm } from "./EmailCodeForm";
import { Layer } from "./Layer";
import { FIELD, PRIMARY_WIDE } from "./cloud-buy/parts";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import type { LocaleKey } from "@/locales";

export function NewRoomPanel({ onClose }: { onClose: () => void }) {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(({ bots, config, groups }) => ({ bots, config, groups }), sameFields);
  const bridge = window.ogb?.personalInbox;
  const account = window.ogb?.personalAccount;
  const dialog = useRef<HTMLDivElement>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const [recipientLanguage, setRecipientLanguage] = useState("en");
  const retryInvite = useRef(false);
  const [addressees, setAddressees] = useState("");
  const [name, setName] = useState("");
  const [section, setSection] = useState("");
  const [busy, setBusy] = useState(false);
  const [signIn, setSignIn] = useState(false);
  const [error, setError] = useState<LocaleKey | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useModalDialog(dialog, () => { if (!busy) onClose(); });
  useEffect(() => { if (!bridge) dialog.current?.querySelector<HTMLButtonElement>("button[role=checkbox]")?.focus(); }, [bridge]);
  const emails = [...new Set(addressees.trim().toLowerCase().split(/[\s,;]+/).filter(Boolean).map(address => address.replace(/^@(?=[^@]+@)/, "")))];
  const withPeople = Boolean(bridge && emails.length);
  const byHandle = emails.length === 1 && /^@[a-z][a-z0-9_-]{2,29}$/.test(emails[0]);
  const canMail = withPeople && emails.every(email => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email));
  const bots = state.bots.filter((b) => !b.hidden && !isPlaceId(b.id));
  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const create = async (invite = false) => {
    if (busy) return;
    if (withPeople && bridge) {
      setError(null);
      const title = name.trim();
      if (emails.length > 8 || emails.some(email => email.length > 254) || !(canMail || (byHandle && !title))) {
        setError("personalInbox.invalidInput");
        return;
      }
      if (emails.length > 1 && !title) {
        setError("personalInbox.groupNameRequired");
        return;
      }
      const mail = invite || Boolean(title);
      retryInvite.current = invite;
      const key = JSON.stringify([title, emails, mail, recipientLanguage]);
      if (attempt.current?.key !== key) attempt.current = { key, id: randomUuid() };
      setBusy(true);
      try {
        const result = await bridge.create({ id: attempt.current.id, title, emails, mail, recipientLanguage });
        if (result === "ok") onClose();
        else if (result === "unauthorized" && account) setSignIn(true);
        else setError(result === "invalid_request" ? "personalInbox.invalidInput"
          : result === "contact_unavailable" ? "personalInbox.contactMissing"
          : result === "rate_limited" ? "personalInbox.rateLimit"
          : result === "room_limit_or_conflict" ? "personalInbox.roomLimit"
          : "settings.account.connectionFailed");
      } catch {
        setError("settings.account.connectionFailed");
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!picked.size) return;
    const members = bots.filter(b => picked.has(b.id));
    const memberIds = members.map(b => b.id);
    const sections = new Set(members.map(b => b.section?.trim() ?? ""));
    const department = section.trim() || (sections.size === 1 ? [...sections][0] : undefined);
    dispatch({
      type: "createGroup",
      memberIds,
      name: name.trim() || newRoomName(bots.filter(b => picked.has(b.id)).map(b => b.name), state.groups.map(g => g.name)),
      section: department || undefined,
      setup: { bulletin: "", defaultResponder: newRoomResponder(memberIds, jevRoomRoutingOn(state.config)) },
    });
    track("room_created", { members: picked.size, context: Boolean(section.trim()) });
    onClose();
  };
  const enter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (!imeComposing(event.nativeEvent)) void create();
  };
  const direct = withPeople && emails.length === 1 && !name.trim();
  return (
    <Layer modal><div
      className="ui-scrim fixed inset-0 z-40 flex items-center justify-center p-4"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="new-group-title" tabIndex={-1}
        className="max-h-[90dvh] w-full max-w-[400px] overflow-auto rounded-2xl border border-hairline bg-card p-4 shadow-2xl">
        <h2 id="new-group-title" className="mb-3 text-[17px] font-semibold text-ink">{t(signIn ? "personalInbox.signInTitle" : "sidebar.newChannel.title")}</h2>
        {signIn && account ? <EmailCodeForm direct={account.direct} sendCode={account.sendCode} verifyCode={account.verify} complete={() => {
          setSignIn(false);
          void create(retryInvite.current);
        }} /> : <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); void create(); }}>
        {bridge && <label className="grid gap-1.5 text-sm text-ink">
          {t("personalInbox.contactTarget")}
          <input autoFocus dir="ltr" autoCapitalize="none" autoComplete="off" spellCheck={false} className={FIELD} value={addressees} maxLength={2050}
            aria-describedby={canMail ? "new-group-recipients-hint" : undefined}
            disabled={busy} placeholder={t("personalInbox.contactTarget")} onChange={event => { setAddressees(event.target.value); setRecipientLanguage("en"); setError(null); }}
            onKeyDown={enter} />
        </label>}
        {canMail && <small id="new-group-recipients-hint" className="text-xs text-ink-secondary">{t("personalInbox.emailRecipientsHint")}</small>}
        {canMail && <label className="grid gap-1.5 text-sm text-ink">
          {t("personalInbox.recipientLanguage")}
          <Select name="recipientLanguage" value={recipientLanguage} disabled={busy} onChange={event => setRecipientLanguage(event.target.value)}>
            {languages.map(language => <option key={language.id} value={language.id}>{language.native}</option>)}
          </Select>
        </label>}
        {bridge && (!byHandle || name) && <input
          maxLength={withPeople ? 80 : 100}
          value={name}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={enter}
          aria-label={t("sidebar.newChannel.nameLabel")}
          placeholder={t(withPeople ? "personalInbox.groupName" : "sidebar.newChannel.name")}
          className={FIELD}
        />}
        {!withPeople && <>
        {bridge && <input
          value={section}
          maxLength={60}
          onChange={(e) => setSection(e.target.value)}
          onKeyDown={enter}
          placeholder={t("sidebar.newChannel.context")}
          aria-label={t("sidebar.newChannel.contextAria")}
          className={FIELD}
        />}
        <BotPickerList
          bots={bots}
          allBots={state.bots}
          picked={picked}
          onToggle={toggle}
          emptyHint={t("sidebar.newChannel.emptyHint")}
        />
        </>}
        {error && <p role="alert" className="text-sm text-danger">{t(error)}</p>}
        <button
          type="submit"
          disabled={busy || (!withPeople && !picked.size)}
          className={PRIMARY_WIDE}
        >
          {withPeople ? t(direct ? "personalInbox.openChat" : "personalInbox.createGroup") : picked.size === 0
            ? t("sidebar.newChannel.create")
            : picked.size === 1
              ? t("sidebar.newChannel.createOne")
              : t("sidebar.newChannel.createMany", { count: picked.size })}
        </button>
        {direct && (canMail || byHandle) && <button type="button" disabled={busy}
          className="min-h-11 rounded-xl border border-hairline text-sm font-medium text-ink hover:bg-ink/[0.04]"
          onClick={() => void create(true)}>{t("personalInbox.sendInvitation")}</button>}
        </form>}
      </div>
    </div></Layer>
  );
}
