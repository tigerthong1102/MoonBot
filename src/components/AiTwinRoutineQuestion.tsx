import { useState } from "react";
import { t } from "@/lib/i18n";
import { Select } from "./Select";

export function AiTwinRoutineQuestion({ routine }: { routine: string }) {
  const bridge = window.ogb?.personalInbox;
  const [rooms, setRooms] = useState<{ id: string; title: string }[]>();
  const [members, setMembers] = useState<{ id: string; email: string }[]>([]);
  const [owner, setOwner] = useState(""),
    [room, setRoom] = useState(""),
    [peer, setPeer] = useState("");
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  if (!bridge?.routineQuestionChoices || !bridge.shareRoutineQuestion)
    return null;
  async function act(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await work();
    } catch {
      setMessage(t("personalInbox.routineUnavailable"));
    } finally {
      setBusy(false);
    }
  }
  async function load(id?: string) {
    setRoom(id ?? "");
    setPeer("");
    setMembers([]);
    const list = await bridge!.routineQuestionChoices!(id);
    if (id && list.owner !== owner) throw Error();
    setOwner(list.owner);
    if (id) setMembers(list.members ?? []);
    else setRooms(list.rooms ?? []);
  }
  return (
    <div className="space-y-2">
      <p>{t("personalInbox.routineTerms")}</p>
      <button
        type="button"
        className="ui-button"
        disabled={busy}
        onClick={() => void act(() => load())}
      >
        {t("personalInbox.routineChooseGroup")}
      </button>
      {rooms && (
        <Select
          aria-label={t("personalInbox.routineChooseGroup")}
          disabled={busy}
          value={room}
          onChange={(e) => void act(() => load(e.target.value || undefined))}
        >
          <option value="">{t("personalInbox.routineChooseGroup")}</option>
          {rooms.map((r) => (
            <option value={r.id} key={r.id}>
              {r.title}
            </option>
          ))}
        </Select>
      )}
      {room && (
        <Select
          aria-label={t("personalInbox.routineChoosePeer")}
          disabled={busy}
          value={peer}
          onChange={(e) => setPeer(e.target.value)}
        >
          <option value="">{t("personalInbox.routineChoosePeer")}</option>
          {members.map((m) => (
            <option value={m.id} key={m.id}>
              {m.email}
            </option>
          ))}
        </Select>
      )}
      {peer && (
        <button
          type="button"
          className="ui-button ui-button-primary"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              if (
                await bridge!.shareRoutineQuestion!(routine, owner, room, peer)
              )
                setMessage(t("personalInbox.routineShared"));
            })
          }
        >
          {t("personalInbox.routineShare")}
        </button>
      )}
      <button
        type="button"
        className="ui-button"
        disabled={busy}
        onClick={() =>
          void act(async () => {
            await bridge!.stopRoutineQuestion?.();
            setMessage(t("personalInbox.routineStopped"));
          })
        }
      >
        {t("personalInbox.routineStop")}
      </button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
