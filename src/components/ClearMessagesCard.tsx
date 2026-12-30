// Modified for StartupBot.
import { useEffect, useId, useRef, useState } from "react";
import type { SettingsCardData } from "../../shared/app-settings";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { ASK_BUTTON_SHAPE, ASK_SECONDARY_BUTTON } from "./AskCard";

export function ClearMessagesCard({ botId, threadId, messageId, card }: {
  botId: string; threadId?: string; messageId: string; card: Extract<SettingsCardData, { id: "clear-messages" }>;
}) {
  const dispatch = useStoreDispatch();
  const cancel = useRef<HTMLButtonElement>(null);
  const presented = useRef<string | null>(null);
  const question = useId();
  const [saving, setSaving] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState("");
  const busy = useStoreSelector((state) => state.bots.find((bot) => bot.id === botId)?.tasks?.find((task) => task.threadId === threadId)?.busy);
  const live = useStoreSelector((state) => {
    const bot = state.bots.find(candidate => candidate.id === botId);
    const panel = state.forkPanel;
    const messages = panel?.kind === "bot" && panel.ownerId === botId && panel.threadId === threadId
      ? panel.messages : bot?.threadId === threadId ? bot?.messages : undefined;
    const last = messages?.findLast(row => row.role === "user" || row.settingsCard?.id === "clear-messages");
    return last?.id === messageId && last.settingsCard?.id === "clear-messages"
      && last.settingsCard.threadId === threadId && !last.settingsCard.cancelled;
  });
  useEffect(() => {
    if (!live) return;
    const button = cancel.current;
    if (!button || button.disabled || presented.current === messageId) return;
    presented.current = messageId;
    const active = document.activeElement;
    const chat = button.closest('[data-look="chat"]');
    if (active === document.body || (chat?.contains(active) && active instanceof HTMLTextAreaElement &&
      active.closest("[data-composer-row]") && !active.value)) {
      button.focus({ preventScroll: true });
    }
  }, [busy, live, messageId, threadId]);
  if (expired || card.cancelled || card.threadId !== threadId) {
    return <p>{card.cancelled ? t("chat.clearMessages.cancelled") : t("chat.clearMessages.expired")}</p>;
  }
  async function answer(decision: "confirm" | "cancel") {
    setSaving(true);
    setError("");
    try {
      const result = await api<{ cleared: boolean }>(`/api/bots/${encodeURIComponent(botId)}/tasks/${encodeURIComponent(card.threadId)}/clear-messages`, {
        method: "POST", body: JSON.stringify({ decision, messageId }),
      });
      if (result.cleared) dispatch({ type: "notice", notice: { kind: "note", botName: null, text: t("chat.clearMessages.done") } });
    } catch (cause) {
      if (cause instanceof ApiError && cause.body?.code === "clear_expired") setExpired(true);
      else if (cause instanceof ApiError && cause.body?.code === "clear_queued") setError(t("chat.clearMessages.queued"));
      else setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div data-settings-card="clear-messages" role="group" aria-labelledby={question} className="flex max-w-[600px] flex-col gap-2">
      <p id={question}>{t("chat.clearMessages.question")}</p>
      {busy && <p role="status">{t("chat.clearMessages.wait")}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" ref={cancel} disabled={busy || saving} className={ASK_SECONDARY_BUTTON} onClick={() => void answer("cancel")}>{t("common.cancel")}</button>
        <button type="button" disabled={busy || saving} className={`${ASK_BUTTON_SHAPE} bg-danger text-danger-ink enabled:hover:ring-2 enabled:hover:ring-danger/40 focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-40`} onClick={() => void answer("confirm")}>{t("chat.clearMessages.confirm")}</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
