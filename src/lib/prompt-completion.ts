import { sensitiveTwinLesson } from "../../shared/ai-twin-sensitive";
import type { Message } from "@/state/store";
import type { SuggestionRow } from "../../shared/suggested-reply";

const withheld = /[\p{Cc}\p{Cf}@=<>\u2028\u2029]|\p{N}{4}|[\w-]{24}|https?:|«redacted|••••/iu;

/** Read only the visible personal conversation. No separate prompt history is stored. */
export function completePrompt(rows: readonly SuggestionRow[], draft: string): string | null {
  if (draft.length > 158 || draft.trim().length < 4 || !/^\p{L}/u.test(draft) || withheld.test(draft)) return null;
  const prefix = draft.toLowerCase();
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 100); --i) {
    const row = rows[i];
    if (row.role !== "user" || row.kind !== "text" || row.automated || row.aside || row.peerAsk || row.from || row.stoppedBy) continue;
    const item = row as Partial<Message>;
    if (!item.sendId || item.id?.startsWith("optimistic-") || item.queued || item.channelMode === "goal" || item.sender ||
      item.via || item.fromApp || item.replyToId || item.roomRequest || item.comm || item.askedBy || item.routedBy ||
      item.secret || item.signIn || item.card || item.routineRun || item.attachments?.length || item.hasImage ||
      item.webDocuments || item.webPhoto || item.media || item.inbox || item.relay || item.handoff || item.workBotCopy) continue;
    const text = row.text;
    if (!text || text.length > 160 || text.length <= draft.length + 1 || text !== text.trim()) continue;
    if (text.slice(0, draft.length).toLowerCase() !== prefix || withheld.test(text)) continue;
    if (sensitiveTwinLesson({ question: text, answer: "" })) continue;
    return draft + text.slice(draft.length);
  }
  return null;
}
