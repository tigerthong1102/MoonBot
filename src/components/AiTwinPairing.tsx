import { useState } from "react";
import { t } from "@/lib/i18n";

export function AiTwinPairing() {
  const bridge = window.ogb?.personalInbox;
  const [ticket, setTicket] = useState<{ id: string; fingerprint: string; origin: string }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  if (!bridge?.startTwinPairing || !bridge.confirmTwinPairing) return null;
  async function act(confirmation?: { id: string; fingerprint: string }) {
    setBusy(true);
    setNotice("");
    try {
      if (confirmation) {
        if (!(await bridge!.confirmTwinPairing!(confirmation.id, confirmation.fingerprint)))
          throw new Error("pairing_unavailable");
        setTicket(undefined);
        setNotice(t("personalInbox.pairFinish"));
      } else {
        setTicket(undefined);
        setTicket(await bridge!.startTwinPairing!());
      }
    } catch {
      setNotice(t("personalInbox.pairError"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>{t("personalInbox.pairTitle")}</summary>
      <p>{t("personalInbox.pairPurpose")}</p>
      <button type="button" className="ui-button" disabled={busy} onClick={() => void act()}>
        {t("personalInbox.pairStart")}
      </button>
      {ticket && (
        <div className="grid min-w-0 gap-2">
          <p>{t("personalInbox.pairDesktopHelp")}</p>
          <code dir="ltr" className="break-all">
            {ticket.origin}
          </code>
          <label>
            {t("personalInbox.pairCode")}{" "}
            <code dir="ltr" className="select-all break-all">
              {ticket.id}
            </code>
          </label>
          <label>
            {t("personalInbox.pairFingerprint")}{" "}
            <code dir="ltr" className="select-all break-all">
              {ticket.fingerprint}
            </code>
          </label>
          <p>{t("personalInbox.pairCompare")}</p>
          <button type="button" className="ui-button" disabled={busy} onClick={() => void act(ticket)}>
            {t("personalInbox.pairMatch")}
          </button>
        </div>
      )}
      <p role="status">{notice}</p>
    </details>
  );
}
