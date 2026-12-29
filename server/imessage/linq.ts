import { z } from "zod";
import { IMESSAGE_LENGTH, isIMessagePhone, isIMessageStop, normalizeIMessageAddress } from "../../shared/imessage.ts";
import { lineCanReply } from "./line-policy.ts";
import { checked, invalidLinq, linqHttp } from "./linq-http.ts";
import type { PhotonIncoming as Incoming, PhotonLine as Line, PhotonReceipt as Receipt, PhotonScope as Scope } from "./photon.ts";

const id = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/);
const cursor = z.string().min(1).max(2048).nullish();
const phone = z.object({ id, phone_number: z.string(), line_type: z.string().optional(), line_status: z.string() });
const participant = z.object({ handle: z.string(), is_me: z.boolean().nullish(), service: z.string(),
  status: z.string().nullish(), left_at: z.string().nullish() });
const chat = z.object({ id, health_status: z.object({ status: z.string() }).optional(), is_group: z.boolean(), is_archived: z.boolean(), handles: z.array(participant).max(128) });
const deliveryStatus = z.enum(["pending", "queued", "sent", "delivered", "received", "read", "failed"]);
const instant = z.iso.datetime({ offset: true });
const message = z.object({ id, chat_id: id, is_from_me: z.boolean(), created_at: instant,
  sent_at: instant.nullish(), reconciled_at: instant.nullish(),
  service: z.string().nullish(), from: z.string().nullish(), from_handle: participant.nullish(),
  parts: z.array(z.object({ type: z.string(), value: z.unknown().optional() })).nullish(),
  is_delivered: z.boolean().optional(), is_read: z.boolean().optional(), delivery_status: deliveryStatus.optional() });
const posted = z.object({ chat_id: id, message: z.object({ id, service: z.string().nullish(),
  from_handle: participant.nullish(), delivery_status: deliveryStatus }) });
type Message = z.infer<typeof message>;

function direct(room: z.infer<typeof chat>, number: string, peer: string) {
  return room.health_status?.status !== "OPTED_OUT" && !room.is_group && !room.is_archived && room.handles.length === 2 && room.handles.every(h =>
    (!h.status || h.status === "active") && !h.left_at && h.service === "iMessage" &&
    normalizeIMessageAddress(h.handle) === (h.is_me === true ? number : peer)) &&
    room.handles.filter(h => h.is_me === true).length === 1;
}
function from(m: Message, handle: string) {
  const sender = m.from_handle;
  return (!sender || (sender.is_me == null || sender.is_me === m.is_from_me) && normalizeIMessageAddress(sender.handle) === handle) &&
    (!m.from || normalizeIMessageAddress(m.from) === handle) && Boolean(sender || m.from);
}
function inbound(m: Message, peer: string, space: string): Incoming | undefined {
  if (m.chat_id !== space) return invalidLinq();
  if (m.is_from_me || !from(m, peer) || !m.parts?.length || (m.delivery_status && m.delivery_status !== "received")) return;
  const created = Date.parse(m.created_at);
  // A carrier fallback or an attachment must not hide a matching sender's opt-out.
  // Only the stop signal may cross this boundary, never a proof or model prompt.
  if (m.parts.some(p => p.type === "text" && typeof p.value === "string" &&
      (isIMessageStop(p.value) || /^(?:UNSUBSCRIBE|CANCEL|END|QUIT|OPT[ -]?OUT)$/i.test(p.value.trim())))) {
    return { id: m.id, spaceId: space, from: peer, text: "STOP", at: created };
  }
  // Linq v3 can reconcile old messages into a new session. Never use them as proof or prompts.
  if (m.reconciled_at || m.service !== "iMessage" || (m.from_handle && m.from_handle.service !== "iMessage") || m.parts.length !== 1) return;
  const [part] = m.parts;
  if (part?.type !== "text" || typeof part.value !== "string" || !part.value.trim()) return;
  const at = !m.sent_at ? created : Math.min(created, Date.parse(m.sent_at));
  return { id: m.id, spaceId: space, from: peer, text: part.value, at };
}
function allowedService(service: string | null | undefined, peer: string, fallback: boolean) {
  return service === "iMessage" || (fallback && isIMessagePhone(peer) && (service === "SMS" || service === "RCS"));
}

export function createLinqClient(apiKey: string, pool: ReadonlySet<string>, transport: typeof fetch = fetch) {
  const request = linqHttp(apiKey, transport);
  async function listLines(signal?: AbortSignal): Promise<Line[]> {
    const data = checked(z.object({ phone_numbers: z.array(phone).max(4096) }), await request("/phone_numbers", signal));
    const lines: Line[] = [];
    const seen = new Set<string>();
    for (const row of data.phone_numbers) {
      const number = row.phone_number;
      if (!pool.has(number)) continue;
      if (seen.has(number) || seen.has(row.id)) return invalidLinq();
      seen.add(number); seen.add(row.id);
      if (row.line_status === "ACTIVE" && row.line_type === "iMessage") {
        lines.push({ kind: "dedicated", number, resourceId: row.id, revision: row.id });
      }
    }
    return lines;
  }
  async function isAssigned(line: Line, signal?: AbortSignal) {
    return line.kind === "dedicated" && pool.has(line.number) && (await listLines(signal)).some(l =>
      l.number === line.number && l.resourceId === line.resourceId && l.revision === line.revision);
  }
  async function live(line: Line, peer: string, space: string, signal?: AbortSignal) {
    if (normalizeIMessageAddress(peer) !== peer || peer === line.number || !await isAssigned(line, signal)) return invalidLinq();
    const current = checked(chat, await request("/chats/" + checked(id, space), signal));
    if (current.id !== space || !direct(current, line.number, peer)) return invalidLinq();
  }
  async function find(line: Line, peer: string, signal?: AbortSignal) {
    if (!await isAssigned(line, signal)) return invalidLinq();
    const query: Record<string, string> = { from: line.number, to: peer, limit: "50" };
    let selected: string | undefined;
    for (let page = 0; page < 5; page++) {
      const data = checked(z.object({ chats: z.array(chat).max(50), next_cursor: cursor }), await request("/chats", signal, query));
      for (const room of data.chats) {
        if (!direct(room, line.number, peer)) continue;
        if (selected && selected !== room.id) return invalidLinq();
        selected = room.id;
      }
      if (!data.next_cursor) return selected;
      query.cursor = data.next_cursor;
    }
    return invalidLinq();
  }
  async function incoming(line: Line, since: number, signal?: AbortSignal, scope?: Scope) {
    if (!scope?.peer || normalizeIMessageAddress(scope.peer) !== scope.peer || scope.peer === line.number ||
        !Number.isSafeInteger(since) || since < 0 || since > Date.now()) return invalidLinq();
    const { peer } = scope;
    const space = scope.spaceId ?? await find(line, peer, signal);
    if (!space) return [];
    return snapshot(line, peer, space, since, signal, true);
  }
  async function snapshot(line: Line, peer: string, space: string, since: number, signal: AbortSignal | undefined,
      retry: boolean): Promise<Incoming[]> {
    await live(line, peer, space, signal);
    const rows = new Map<string, Incoming>();
    const query: Record<string, string> = { limit: "50" };
    let latest = Infinity;
    const pageSchema = z.object({ messages: z.array(message).max(50), next_cursor: cursor });
    const route = "/chats/" + space + "/messages";
    let head: Message[] = [];
    for (let page = 0; page < 6; page++) {
      const batch = checked(pageSchema, await request(route, signal, query));
      if (!page) head = batch.messages;
      for (const row of batch.messages) {
        const when = Date.parse(row.created_at);
        if (when > latest && (page > 0 || batch.next_cursor)) return invalidLinq();
        latest = when;
        const item = inbound(row, peer, space);
        if (!item || item.at < since) continue;
        // A later page or retry cannot revoke an opt-out already observed in this session.
        if (isIMessageStop(item.text)) return [item];
        const prior = rows.get(item.id);
        if (prior && (prior.at !== item.at || prior.text !== item.text)) return invalidLinq();
        rows.set(item.id, item);
      }
      if (!batch.next_cursor || batch.messages.some(m => Date.parse(m.created_at) < since)) {
        if (page) {
          // A STOP or edit can land on the first page while older pages load.
          await live(line, peer, space, signal);
          const newest = checked(pageSchema, await request(route, signal, { limit: "50" }));
          const relevant = (messages: Message[]) => messages.map(row => inbound(row, peer, space))
            .filter((item): item is Incoming => !!item && item.at >= since);
          const current = relevant(newest.messages);
          const stop = current.find(item => isIMessageStop(item.text));
          if (stop) return [stop];
          if (JSON.stringify(current) !== JSON.stringify(relevant(head))) {
            if (!retry) return invalidLinq();
            return snapshot(line, peer, space, since, signal, false);
          }
        }
        return [...rows.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
      }
      query.cursor = batch.next_cursor;
    }
    return invalidLinq();
  }
  async function reply(line: Line, expected: Incoming, text: string, key: string, signal?: AbortSignal, fallback = false,
      beforeSend?: () => void, recheck?: () => Promise<void>): Promise<Receipt> {
    if (!/^[0-9a-f]{64}$/.test(key) || !text.trim() || text.length > IMESSAGE_LENGTH || !beforeSend) return invalidLinq();
    const { from: peer, spaceId: space } = expected;
    if (!lineCanReply(line, peer, fallback)) return invalidLinq();
    await live(line, peer, space, signal);
    const item = inbound(checked(message, await request("/messages/" + checked(id, expected.id), signal)), peer, space);
    if (!item || item.id !== expected.id || item.at !== expected.at || item.text !== expected.text) return invalidLinq();
    // The session's scoped scan includes live assignment and participant checks.
    if (recheck) await recheck();
    else await live(line, peer, space, signal);
    signal?.throwIfAborted();
    beforeSend();
    const ack = checked(posted, await request("/chats/" + space + "/messages", signal, undefined,
      { message: { parts: [{ type: "text", value: text }], idempotency_key: key } }));
    if (ack.chat_id !== space || (ack.message.service && !allowedService(ack.message.service, peer, fallback)) ||
        (ack.message.from_handle && (ack.message.from_handle.is_me === false ||
          normalizeIMessageAddress(ack.message.from_handle.handle) !== line.number))) return invalidLinq();
    return { messageId: ack.message.id, status: ack.message.delivery_status === "failed" ? "failed" : "accepted" };
  }
  async function delivery(line: Line, peer: string, space: string, receipt: string, signal: AbortSignal, fallback: boolean, expectedText?: string): Promise<Receipt["status"]> {
    if (!lineCanReply(line, peer, fallback)) return invalidLinq();
    await live(line, peer, space, signal);
    const sent = checked(message, await request("/messages/" + checked(id, receipt), signal));
    if (sent.id !== receipt || sent.chat_id !== space || !sent.is_from_me || !from(sent, line.number) ||
        !sent.delivery_status || sent.delivery_status === "received") return invalidLinq();
    if (expectedText !== undefined && sent.parts != null &&
        (sent.parts.length !== 1 || sent.parts[0]?.type !== "text" || sent.parts[0]?.value !== expectedText)) return invalidLinq();
    if (sent.delivery_status === "failed") return "failed";
    if (sent.service == null && ["pending", "queued", "sent"].includes(sent.delivery_status)) return "accepted";
    if (!allowedService(sent.service, peer, fallback)) return invalidLinq();
    return sent.delivery_status === "delivered" || sent.delivery_status === "read" ? "delivered" : "accepted";
  }
  return { listLines, isAssigned, incoming, reply, replyWithScan: reply, delivery };
}
