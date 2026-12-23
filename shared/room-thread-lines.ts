import { ROOM_THREAD_FIRST_CHARS, ROOM_THREAD_LATEST, ROOM_THREAD_LATEST_CHARS, ROOM_THREAD_REPLIERS,
  type RoomThreadLine, type RoomThreadSpeaker, type RoomThreadSummary } from "./room-threads.ts";

type Who = { role: string; botId: string | null; senderId: string | null; senderName: string | null };
export type LineRow = Who & { threadId: string; row: number; at: number; text: string | null };
export type SpeakerRow = Who & { threadId: string; lines: number; lastRow: number; lastAt: number };

function speakerOf(who: Who): RoomThreadSpeaker {
  if (who.role === "bot" && who.botId) return { botId: who.botId };
  return { person: { ...(who.senderId ? { id: who.senderId } : {}), ...(who.senderName ? { name: who.senderName } : {}) } };
}

function clamp(row: LineRow, chars: number): RoomThreadLine {
  // SQLite's substr counts characters, not UTF-16 units: cut the same way so an emoji at the limit stays whole.
  const text = [...(row.text ?? "")];
  return { text: text.slice(0, chars).join(""), ...(text.length > chars ? { clipped: true as const } : {}), speaker: speakerOf(row), at: Number(row.at) };
}

const sameSpeaker = (a: Who, b: Who) => a.role === b.role && a.botId === b.botId && a.senderId === b.senderId && a.senderName === b.senderName;

export function assembleRoomThreads(ids: readonly string[], firstRows: LineRow[], speakerRows: SpeakerRow[], lastRows: LineRow[]): RoomThreadSummary[] {
  const firsts = new Map(firstRows.map((row) => [row.threadId, row]));
  const speakers = new Map<string, SpeakerRow[]>();
  for (const row of speakerRows) speakers.set(row.threadId, [...(speakers.get(row.threadId) ?? []), row]);
  const latestRows = new Map<string, LineRow[]>();
  for (const row of lastRows) (latestRows.get(row.threadId) ?? latestRows.set(row.threadId, []).get(row.threadId)!).push(row);
  return ids.map((threadId) => {
    const first = firsts.get(threadId);
    if (!first) return { threadId, first: null, replies: 0, lastReplyAt: null, repliers: [] };
    const after = (speakers.get(threadId) ?? []).flatMap((row) => {
      const lines = sameSpeaker(row, first) ? Number(row.lines) - 1 : Number(row.lines);
      return lines > 0 ? [{ ...row, lines }] : [];
    }).sort((a, b) => Number(b.lastRow) - Number(a.lastRow));
    const latest = (latestRows.get(threadId) ?? []).filter((row) => Number(row.row) !== Number(first.row))
      .sort((a, b) => Number(a.row) - Number(b.row)).slice(-ROOM_THREAD_LATEST).map((row) => clamp(row, ROOM_THREAD_LATEST_CHARS));
    return {
      threadId,
      first: clamp(first, ROOM_THREAD_FIRST_CHARS),
      replies: after.reduce((sum, row) => sum + row.lines, 0),
      lastReplyAt: after.length > 0 ? Math.max(...after.map((row) => Number(row.lastAt))) : null,
      repliers: after.slice(0, ROOM_THREAD_REPLIERS).map(speakerOf),
      ...(latest.length > 0 ? { latest } : {}),
    };
  });
}
