import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { activeLocale, subscribeLocale, t } from "@/lib/i18n";
import { discoveryRequest, updateChoices, type Profile, type Action, type Choices } from "@/lib/discovery";
import { UpdateChoices } from "./UpdateChoices";

export function UpdatePrivacy() {
  useSyncExternalStore(subscribeLocale, activeLocale);
  const [profile, set] = useState<Profile>();
  const [busy, loading] = useState(false);
  const [error, fail] = useState(false);
  const [open, toggle] = useState(false);
  const [draftBase, setDraftBase] = useState<Profile>();
  const editor = draftBase && draftBase.owner === profile?.owner ? draftBase : profile;
  const stale = editor?.revision !== profile?.revision;
  function changeEditor(next: boolean) {
    setDraftBase(undefined);
    toggle(next);
  }
  const [version, bump] = useState(0);
  const saveId = useRef(0);
  useEffect(() => {
    const abort = new AbortController();
    const reset = () => {
      saveId.current++;
      loading(false);
      fail(false);
      set(undefined);
      changeEditor(false);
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
    if (!profile || busy || stale) return;
    const id = ++saveId.current;
    loading(true);
    const saved = await updateChoices(profile, action, choices, () => {
      if (id !== saveId.current) return;
      fail(false);
      bump((x) => x + 1);
    }).then(() => true, () => false);
    if (id !== saveId.current) return;
    fail(!saved);
    setDraftBase(undefined);
    if (saved) toggle(false);
    loading(false);
    set(undefined);
    bump((x) => x + 1);
  }
  if (!profile && !error) return null;
  return (
    <div className="px-3 py-3 text-sm">
      <button type="button" className="font-medium hover:underline touch:min-h-11" disabled={busy} aria-expanded={open} onClick={() => changeEditor(!open)}>
        {t("personalUpdates.personalizeWhatsNew")} ·{" "}
        {profile?.settings.enabled ? t("personalUpdates.on") : t("personalUpdates.off")}
      </button>
      {(error || stale) && (
        <button
          type="button"
          className="ms-2 font-medium text-ink underline touch:min-h-11"
          disabled={busy}
          onClick={() => {
            setDraftBase(undefined);
            fail(false);
            bump((x) => x + 1);
          }}
        >
          {t("personalUpdates.refreshPreferences")}
        </button>
      )}
      {open && editor && (
        <UpdateChoices
          key={editor.owner}
          profile={editor}
          busy={busy}
          stale={stale}
          onEdit={() => setDraftBase(editor)}
          close={() => changeEditor(false)}
          save={save}
        />
      )}
    </div>
  );
}
