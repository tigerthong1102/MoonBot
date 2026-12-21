import { useEffect, useState, useSyncExternalStore } from "react";
import { activeLocale, subscribeLocale } from "@/lib/i18n";
import { discoveryRequest, updateChoices, type Profile, type Action, type Choices } from "@/lib/discovery";
import { UpdateChoices } from "./UpdateChoices";

export function UpdatePrivacy() {
  const vi = useSyncExternalStore(subscribeLocale, activeLocale).startsWith("vi");
  const text = (a: string, b: string) => (vi ? b : a);
  const [profile, set] = useState<Profile>();
  const [busy, loading] = useState(false);
  const [error, fail] = useState(false);
  const [open, toggle] = useState(false);
  const [version, bump] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    const reset = () => {
      set(undefined);
      toggle(false);
      bump((x) => x + 1);
    };
    const off = window.ogb?.personalAccount?.onChange?.(reset);
    void discoveryRequest({ action: "profile" }, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) set((value ?? undefined) as Profile | undefined);
      })
      .catch(() => {
        if (!abort.signal.aborted) fail(true);
      });
    return () => {
      abort.abort();
      off?.();
    };
  }, [version]);
  async function save(action: Action, choices?: Choices) {
    if (!profile || busy) return;
    loading(true);
    try {
      await updateChoices(profile, action, choices);
      fail(false);
      toggle(false);
    } catch {
      fail(true);
    } finally {
      loading(false);
      set(undefined);
      bump((x) => x + 1);
    }
  }
  if (!profile && !error) return null;
  return (
    <div className="px-3 py-3 text-sm">
      <button type="button" className="font-medium hover:underline" aria-expanded={open} onClick={() => toggle(!open)}>
        {text("Personalize What’s new", "Cá nhân hóa Có gì mới")} ·{" "}
        {profile?.settings.enabled ? text("On", "Bật") : text("Off", "Tắt")}
      </button>
      {open && profile && (
        <UpdateChoices profile={profile} vi={vi} busy={busy} close={() => toggle(false)} save={save} />
      )}
      {error && (
        <button
          type="button"
          className="text-danger"
          onClick={() => {
            fail(false);
            bump((x) => x + 1);
          }}
        >
          {text("Refresh preferences", "Tải lại sở thích")}
        </button>
      )}
    </div>
  );
}
