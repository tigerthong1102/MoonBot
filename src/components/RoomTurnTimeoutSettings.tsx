import { SETTINGS_INLINE_INPUT, SettingRow } from "./SettingsPrimitives";
import { cn } from "@/lib/cn";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  MAX_ROOM_TURN_TIMEOUT_MINUTES,
  MIN_ROOM_TURN_TIMEOUT_MINUTES,
  parseRoomTurnTimeoutMinutes,
  roomTurnTimeoutMinutes,
} from "@/lib/room-turn-timeout";
import { api, type ConfigStatus } from "@/state/store";
import { t } from "@/lib/i18n";
import { serverRequestScopeRevision, subscribeServerRequestScope } from "@/lib/relay-server";
import { useStoreDispatch, useStoreSelector, useStoreStateReader } from "@/state/store-select";

interface TimeoutDraft { value: string; since: number; transport: number }
interface TimeoutSave { draft: TimeoutDraft; controller: AbortController }
const currentScope = (draft: TimeoutDraft, since: number, transport: number) =>
  draft.since === since && draft.transport === transport;

export function RoomTurnTimeoutSettings() {
  const confirmedMinutes = useStoreSelector((s) => roomTurnTimeoutMinutes(s.config));
  const since = useStoreSelector((s) => s.roomTimeoutRevision ?? 0);
  const loaded = useStoreSelector((s) => s.config !== null);
  const transport = useSyncExternalStore(subscribeServerRequestScope, serverRequestScopeRevision, serverRequestScopeRevision);
  const dispatch = useStoreDispatch();
  const readState = useStoreStateReader();
  const reader = useRef(readState);
  reader.current = readState;
  const [draft, setDraft] = useState<TimeoutDraft | null>(null);
  const draftRef = useRef<TimeoutDraft | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<TimeoutSave | null>(null);
  const saveInFlight = useRef<TimeoutSave | null>(null);

  const value = loaded && draft && currentScope(draft, since, transport) ? draft.value : String(confirmedMinutes);
  const savingHere = saving !== null && currentScope(saving.draft, since, transport);
  function updateDraft(next: TimeoutDraft | null) {
    draftRef.current = next;
    setDraft(next);
  }
  function clearDraft() {
    updateDraft(null);
    setError("");
  }
  function stillCurrent(candidate: TimeoutDraft) {
    const state = reader.current();
    return state.config !== null && currentScope(candidate, state.roomTimeoutRevision ?? 0, serverRequestScopeRevision());
  }
  function retire(ticket: TimeoutSave) {
    // Detach first: cancellation cannot promise rollback, and a reply from the previous scope must not unlock this one.
    if (saveInFlight.current !== ticket) return;
    saveInFlight.current = null;
    setSaving(null);
    ticket.controller.abort();
  }

  useEffect(() => {
    const ticket = saveInFlight.current;
    if (ticket && (!loaded || !currentScope(ticket.draft, since, transport))) {
      saveInFlight.current = null;
      setSaving(null);
      ticket.controller.abort();
    }
    const held = draftRef.current;
    if (held && (!loaded || !currentScope(held, since, transport))) {
      draftRef.current = null;
      setDraft(null);
      setError("");
    }
  }, [loaded, since, transport]);

  const save = async () => {
    const pending = saveInFlight.current;
    if (pending) {
      if (stillCurrent(pending.draft)) return;
      retire(pending);
    }
    const held = draftRef.current;
    if (!held) return;
    // The draft belongs to the settings shown when it was edited, not whatever workspace is open at blur.
    if (!stillCurrent(held)) { clearDraft(); return; }
    const parsed = parseRoomTurnTimeoutMinutes(held.value);
    if (!parsed.ok) {
      setError(t("settings.roomTurns.range"));
      return;
    }
    const ticket = { draft: held, controller: new AbortController() };
    saveInFlight.current = ticket;
    setSaving(ticket);
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PUT",
        body: JSON.stringify({ rooms: { turnTimeoutMinutes: parsed.minutes } }),
        signal: ticket.controller.signal,
      });
      if (saveInFlight.current !== ticket) return;
      if (!stillCurrent(held)) { if (draftRef.current === held) clearDraft(); return; }
      if (config?.rooms?.turnTimeoutMinutes !== parsed.minutes) {
        setError(t("settings.roomTurns.error"));
        return;
      }
      dispatch({ type: "roomTurnTimeoutSaved", since: held.since, minutes: parsed.minutes });
      if (draftRef.current === held) clearDraft();
    } catch (cause) {
      if (saveInFlight.current !== ticket) return;
      if (stillCurrent(held)) setError(cause instanceof Error ? cause.message : t("settings.roomTurns.error"));
      else if (draftRef.current === held) clearDraft();
    } finally {
      if (saveInFlight.current === ticket) {
        saveInFlight.current = null;
        setSaving(null);
      }
    }
  };

  return (
    <SettingRow title={t("settings.limits.groupTurn")} subtitle={t("settings.limits.groupTurnLine")}
      message={error ? <span id="room-turn-timeout-error" role="alert" className="text-danger">{error}</span> : undefined}>
      {/* The field and its unit fill the card's 160 px control column, so the field starts where the selects do. */}
      <span className="flex w-[160px] items-center gap-2 text-[13px] leading-5 text-ink-secondary">
        <input
          id="room-turn-timeout"
          type="number"
          min={MIN_ROOM_TURN_TIMEOUT_MINUTES}
          max={MAX_ROOM_TURN_TIMEOUT_MINUTES}
          step={1}
          inputMode="numeric"
          value={value}
          disabled={savingHere || !loaded}
          aria-label={t("settings.limits.groupTurn")}
          aria-invalid={Boolean(error)}
          title={t("settings.roomTurns.help")}
          onChange={(event) => {
            const next = { value: event.target.value, since, transport };
            const pending = saveInFlight.current;
            if (pending && !stillCurrent(pending.draft)) retire(pending);
            if (saveInFlight.current) return;
            // A coalesced frame may already have changed the store before this rendered input catches up.
            if (!stillCurrent(next) || (draftRef.current && !stillCurrent(draftRef.current))) { clearDraft(); return; }
            updateDraft(next);
            setError("");
          }}
          onBlur={() => void save()}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          className={cn(SETTINGS_INLINE_INPUT, "w-auto min-w-0 flex-1", error && "border-danger/60")}
        />
        {t("settings.roomTurns.minutes")}
      </span>
    </SettingRow>
  );
}
