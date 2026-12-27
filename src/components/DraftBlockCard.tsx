import { useState } from "react";

import { useCopyFeedback } from "@/lib/copy-text";
import { appendComposerDraft } from "@/lib/drafts";
import { t } from "@/lib/i18n";
import { relayLink } from "@/lib/relay-server";
import { sessionEnded } from "@/lib/session-ended";
import { api, type Message } from "@/state/store";
import { useOptionalStoreRef } from "@/state/store-ref";
import { DRAFT_BLOCK_LIMITS, DRAFT_BLOCK_PATH, type DraftBlockSaveReceipt } from "../../shared/draft-block";
import { returnFocusToComposer } from "./AskCard";

type Props = { botId: string; threadId?: string; message: Message; viewOnly?: boolean };

/** Text a bot wrote for the person to reuse, edited in place: Save keeps their version, Copy and Use in message take it
 * elsewhere. `viewOnly` (a room): shown, copied, never edited. */
export function DraftBlockCard(props: Props) {
  const { botId, threadId, message, viewOnly } = props;
  const key = JSON.stringify([botId, threadId, message.id, message.draftBlock!.botId, !!viewOnly]);
  return <DraftEditor key={key} {...props} />;
}

function DraftEditor({ botId, threadId, message, viewOnly }: Props) {
  const store = useOptionalStoreRef();
  const incoming = message.draftBlock!;
  const [draft, setDraft] = useState({ block: incoming, text: incoming.text, conflict: false });
  const { block, text, conflict } = draft;
  const changed = text !== block.text;
  const revision = block.editedAt ?? 0;
  if ((incoming.editedAt ?? 0) > revision || (incoming.editedAt === block.editedAt && incoming.text !== block.text)) {
    setDraft({ block: incoming, text: changed ? text : incoming.text, conflict: changed && text !== incoming.text });
  }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { state: copied, copy } = useCopyFeedback(text);
  const live = !viewOnly && Boolean(threadId);
  const save = async () => {
    if (saving || conflict || !threadId || viewOnly || sessionEnded()) return;
    // Pin this session's dispatch and transcript before the request, even if the user leaves chat.
    const link = relayLink();
    const clearRevision = store?.state().clearRevisions[threadId] ?? 0;
    const deletionRevision = store?.state().botDeletionRevision[botId] ?? 0;
    setSaving(true);
    setError(null);
    try {
      const receipt = await api<DraftBlockSaveReceipt>(DRAFT_BLOCK_PATH, {
        method: "POST", headers: { "content-type": "application/json", "If-Match": `"draft-${revision}"` },
        body: JSON.stringify({ threadId, messageId: message.id, text }),
      });
      if (sessionEnded() || relayLink() !== link) return;
      if (receipt?.ok !== true) throw Error(t("common.tryAgain"));
      const saved = receipt.draftBlock;
      if (saved === undefined) return;
      const next = saved?.editedAt;
      if (saved?.botId !== block.botId || typeof saved.text !== "string" || !saved.text.trim() ||
          saved.text.length > DRAFT_BLOCK_LIMITS.text || next === undefined || !Number.isSafeInteger(next) || next <= revision) {
        throw Error(t("common.tryAgain"));
      }
      store?.dispatch({
        type: "draftBlockSaved", botId, threadId, messageId: message.id, at: message.at,
        author: saved.botId, text: saved.text, editedAt: next, clearRevision, deletionRevision,
      });
      setDraft(current => {
        // The live patch may arrive before the receipt, even for a subsequent save on another device.
        const latest = (current.block.editedAt ?? 0) >= next ? current.block : { ...block, text: saved.text, editedAt: next };
        const local = current.text === text ? latest.text : current.text;
        const different = latest.editedAt !== next || latest.text !== saved.text;
        return { block: latest, text: local, conflict: different && local !== latest.text };
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const button = "ui-button ui-button-sm";
  return (
    <div data-draft-block={message.id}
      className="flex w-full max-w-[600px] flex-col gap-2 rounded-2xl border border-hairline/45 bg-card px-3.5 py-3 shadow-sm">
      <div className="flex items-baseline gap-2 text-[12px] font-medium text-ink-tertiary">
        <bdi dir="auto" className="min-w-0 truncate">{block.title || t("chat.draftBlock.title")}</bdi>
        {block.editedAt && <span className="shrink-0 font-normal">{t("chat.draftBlock.edited")}</span>}
      </div>
      {live
        ? <textarea dir="auto" rows={Math.min(14, Math.max(4, text.split("\n").length + 1))} value={text} maxLength={DRAFT_BLOCK_LIMITS.text}
            aria-label={block.title || t("chat.draftBlock.title")} disabled={saving} onChange={event => {
              const value = event.target.value;
              setDraft(current => ({ ...current, text: value, conflict: current.conflict && value !== current.block.text }));
            }}
            className="w-full resize-y rounded-lg bg-inset px-2 py-1.5 text-[14px] leading-relaxed text-ink outline-none" />
        : <p dir="auto" className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words text-[14px] leading-relaxed text-ink">{block.text}</p>}
      <div className="flex flex-wrap gap-2">
        {live && changed && (
          <>
            <button type="button" disabled={saving || conflict || !text.trim()} onClick={() => void save()} className={`${button} ui-button-primary`}>{t(saving ? "common.saving" : "common.save")}</button>
            <button type="button" disabled={saving} onClick={() => { setDraft({ block, text: block.text, conflict: false }); setError(null); }} className={button}>{t("common.cancel")}</button>
          </>
        )}
        <button type="button" onClick={copy} className={button}>
          {t(copied === "copied" ? "chat.draftBlock.copied" : copied === "failed" ? "chat.draftBlock.copyFailed" : "chat.draftBlock.copy")}
        </button>
        {live && (
          <button type="button" disabled={!text.trim()} className={button} onClick={() => {
            appendComposerDraft(`bot:${botId}:${threadId}`, text);
            returnFocusToComposer();
          }}>{t("chat.draftBlock.useInMessage")}</button>
        )}
      </div>
      {live && conflict && (
        <div role="alert" className="text-[13px] text-ink-secondary">
          {t("chat.draftBlock.edited")}
          <p dir="auto" className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{block.text}</p>
        </div>
      )}
      {error && <p role="alert" dir="auto" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}
