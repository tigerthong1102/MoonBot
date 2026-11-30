import { AiTwinGeneratedRelease } from "./AiTwinGeneratedRelease";
import { AiTwinExactRelease } from "./AiTwinExactRelease";
import { useRef, useState } from "react";
import { t } from "@/lib/i18n";

type PairingIdentity = { id: string; fingerprint: string };

export type TwinPairingPanelState = {
  ticket?: PairingIdentity & { origin: string; exactAvailable?: boolean; generatedAvailable?: boolean };
  confirmation?: "pending" | "confirmed" | "failed";
  startRequest?: symbol;
  startFailed?: boolean;
  open?: boolean;
};

export type TwinPairingPanelUpdate =
  | ((state: TwinPairingPanelState) => TwinPairingPanelState)
  | { request: symbol; ticket?: TwinPairingPanelState["ticket"] }
  | { ticket: PairingIdentity; confirmed: boolean };

export function updateTwinPairingPanel(state: TwinPairingPanelState, update: TwinPairingPanelUpdate): TwinPairingPanelState {
  if (typeof update === "function") return update(state);
  if ("request" in update) {
    if (state.startRequest !== update.request) return state;
    return { ...state, startRequest: undefined, startFailed: !update.ticket, ticket: update.ticket };
  }
  if (state.confirmation !== "pending" ||
      state.ticket?.id !== update.ticket.id ||
      state.ticket.fingerprint !== update.ticket.fingerprint) return state;
  return { ...state, confirmation: update.confirmed ? "confirmed" : "failed" };
}

export function AiTwinPairing({ state: saved, onChange }: {
  state?: TwinPairingPanelState;
  onChange?: (update: TwinPairingPanelUpdate) => void;
} = {}) {
  const bridge = window.ogb?.personalInbox;
  const [local, setLocal] = useState<TwinPairingPanelState>({});
  const { ticket, confirmation, startRequest, startFailed, open = false } = onChange ? saved ?? {} : local;
  const update = onChange ?? ((change: TwinPairingPanelUpdate) => setLocal(state => updateTwinPairingPanel(state, change)));
  const [generatedAvailable, setGeneratedAvailable] = useState(false);
  const [manageOnly, setManageOnly] = useState(false);
  const [exactAvailable, setExactAvailable] = useState(false);
  const running = useRef(false);
  if (!bridge?.startTwinPairing || !bridge.confirmTwinPairing) return null;
  const busy = startRequest !== undefined || confirmation === "pending";
  const notice = startFailed || confirmation === "failed" ? t("personalInbox.pairError") :
    confirmation === "confirmed" ? t("personalInbox.pairFinish") : "";

  async function act(review?: PairingIdentity) {
    if (busy || running.current) return;
    running.current = true;
    const request = Symbol();
    try {
      if (review) {
        update(state => ({ ...state, confirmation: "pending" }));
        const confirmed = await bridge!.confirmTwinPairing!(review.id, review.fingerprint);
        update({ ticket: review, confirmed });
      } else {
        update(state => ({ ...state, startRequest: request, startFailed: false, confirmation: undefined, ticket: undefined }));
        const next = await bridge!.startTwinPairing!();
        update({ request, ticket: next });
      }
    } catch {
      update(review ? { ticket: review, confirmed: false } : { request });
    } finally {
      running.current = false;
    }
  }
  return (
    <details open={open}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        const opened = event.currentTarget.open;
        update(state => Boolean(state.open) === opened ? state : { ...state, open: opened });
        if (!opened) return;
        void bridge.generatedStatus?.()
          .then(s => { setGeneratedAvailable(s.available || s.pendingRecovery === true); setManageOnly(s.manageOnly === true); }).catch(() => {});
        void bridge.exactStatus?.()
          .then(s => setExactAvailable(s.available || s.pendingRecovery === true)).catch(() => {});
      }}
    >
      <summary>{t("personalInbox.pairTitle")}</summary>
      <p>{t("personalInbox.pairPurpose")}</p>
      <button type="button" className="ui-button" disabled={busy} onClick={() => void act()}>
        {t("personalInbox.pairStart")}
      </button>
      {ticket && confirmation !== "confirmed" && (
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
      {(exactAvailable || ticket?.exactAvailable) && <AiTwinExactRelease paired={!!ticket?.exactAvailable} />}
      {(generatedAvailable || ticket?.generatedAvailable) && <AiTwinGeneratedRelease paired={!!ticket?.generatedAvailable && !manageOnly} />}
      <p role="status">{notice}</p>
    </details>
  );
}
