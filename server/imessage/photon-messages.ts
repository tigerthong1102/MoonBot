import { z } from "zod";
import { normalizeIMessageAddress } from "../../shared/imessage.ts";
import { eventId, messageId, parsePhoton, PhotonError, PHOTON_VERSION, projectId, rejectPhoton, resourceId, spaceId, userId, type PhotonHttp } from "./photon-http.ts";
import type { PhotonLine, photonLineOperations } from "./photon-lines.ts";

export type PhotonIncoming = { id: string; spaceId: string; from: string; text: string; at: number };
export type PhotonReceipt = { messageId: string; status: "dispatched" | "accepted" | "delivered" | "failed" };
export type PhotonScope = { peer: string; spaceId?: string };

const person = z.object({ id: userId, projectId, platform: z.literal("imessage"), handle: z.string(), kind: z.enum(["human", "agent"]),
  details: z.object({ type: z.enum(["shared", "dedicated"]).optional(), resourceId: resourceId.optional(), managedBy: z.string().min(1).optional() }) });
const room = z.object({ id: spaceId, projectId, platform: z.literal("imessage"), kind: z.string(), participantIds: z.array(userId).max(32) });
const date = z.iso.datetime();
const listItem = z.object({ createdAt: date }).passthrough();
const route = z.object({ id: messageId, projectId, platform: z.literal("imessage"), status: z.literal("received"), deletedAt: z.null(),
  content: z.object({ type: z.literal("text"), format: z.literal("plain") }),
  metadata: z.object({ transport: z.literal("imessage") }), receivedBy: person, sentBy: person, space: room });
const received = route.extend({ createdAt: date, timestamps: z.object({ receivedAt: date }), content: route.shape.content.extend({ text: z.string() }) });
const receipt = z.object({ id: messageId, platform: z.literal("imessage"), projectId, space: room, sentBy: person,
  status: z.enum(["dispatched", "accepted", "delivered", "failed"]), metadata: z.object({ transport: z.string().optional() }) });
type Identity = z.infer<typeof person>;
type Space = z.infer<typeof room>;
type Inbound = z.infer<typeof received>;

function plain(text: string) {
  return text.length > 0 && text.length <= 4096 && Boolean(text.trim()) &&
    !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text.replace(/\n/g, ""));
}
function pair(space: Space, project: string, a: string, b: string) {
  return space.projectId === project && space.kind === "direct" && a !== b && space.participantIds.length === 2 &&
    space.participantIds.includes(a) && space.participantIds.includes(b);
}
function ownAgent(agent: Identity, line: PhotonLine, project: string) {
  return agent.projectId === project && agent.kind === "agent" && agent.details.type === line.kind && !agent.details.managedBy &&
    normalizeIMessageAddress(agent.handle) === line.number && (line.kind === "shared" ? !agent.details.resourceId : agent.details.resourceId === line.resourceId);
}
function human(user: Identity, project: string, handle: string) {
  return user.projectId === project && user.kind === "human" && !user.details.resourceId && !user.details.managedBy &&
    !user.details.type && normalizeIMessageAddress(user.handle) === handle;
}

/** In Photon v2026-07-01 dedicated phone-to-phone delivery can fall back to RCS/SMS. Shared and email-address replies do not. */
export function photonCanReply(line: PhotonLine, peer: string, allowFallback = false): boolean {
  const address = normalizeIMessageAddress(peer);
  if (!address || address === line.number) return false;
  return line.kind === "shared" ? address === line.peer : line.kind === "dedicated" && (address.includes("@") || allowFallback === true);
}

function inboundPeer(m: z.infer<typeof route>, line: PhotonLine, project: string) {
  const from = normalizeIMessageAddress(m.sentBy.handle);
  if (from && m.projectId === project && ownAgent(m.receivedBy, line, project) && human(m.sentBy, project, from) &&
      from !== line.number && (line.kind !== "shared" || from === line.peer) && pair(m.space, project, m.receivedBy.id, m.sentBy.id)) return from;
}
function source(value: unknown, line: PhotonLine, project: string, since: number, optedAt: number, until: number) {
  const result = received.safeParse(value);
  if (!result.success) return;
  const m = result.data, from = inboundPeer(m, line, project), at = Date.parse(m.timestamps.receivedAt);
  const created = Date.parse(m.createdAt);
  if (!from || !plain(m.content.text) || at < Math.max(since, optedAt) || at > until || created < since || created > until) return;
  return { m, item: { id: m.id, from, spaceId: m.space.id, text: m.content.text, at } };
}
const wakeEnvelope = z.object({ id: eventId, type: z.literal("message.received"), apiVersion: z.literal(PHOTON_VERSION),
  source: z.literal("imessage.photon"), data: z.object({ projectId, object: z.unknown() }) });
export function photonWakeId(value: unknown, line: PhotonLine, project: string, peer: string, space: string) {
  const envelope = wakeEnvelope.safeParse(value);
  if (!envelope.success || envelope.data.data.projectId !== project) return;
  // The event supplies routing fields only. Read the text from the scoped HTTP API after checking the active session.
  const target = route.safeParse(envelope.data.data.object);
  if (target.success && target.data.space.id === space && inboundPeer(target.data, line, project) === peer) return envelope.data.id;
}

async function participantAgent(http: PhotonHttp, s: Space, line: PhotonLine, peer: string, signal?: AbortSignal) {
  if (s.projectId !== http.project || s.kind !== "direct" || s.participantIds.length !== 2 ||
      new Set(s.participantIds).size !== 2) return rejectPhoton("photon_line_changed");
  const participants = await Promise.all(s.participantIds.map(async id => {
    const current = parsePhoton(person, (await http.request("/users/" + id, { signal })).body);
    if (current.id !== id) return rejectPhoton("photon_line_changed");
    return current;
  }));
  if (!participants.some(p => human(p, http.project, peer)) ||
      !participants.some(p => p.projectId === http.project && p.kind === "agent")) return rejectPhoton("photon_line_changed");
  return participants.find(p => ownAgent(p, line, http.project));
}

async function verifyParticipants(http: PhotonHttp, s: Space, line: PhotonLine, peer: string, signal?: AbortSignal) {
  return (await participantAgent(http, s, line, peer, signal)) ?? rejectPhoton("photon_line_changed");
}

export async function verifyPhotonSpace(http: PhotonHttp, line: PhotonLine, peer: string, id: string, signal?: AbortSignal) {
  const s = parsePhoton(room, (await http.request("/spaces/" + parsePhoton(spaceId, id), { signal })).body);
  if (s.id !== id) return rejectPhoton("photon_line_changed");
  await verifyParticipants(http, s, line, peer, signal);
}

export function photonMessageOperations(http: PhotonHttp, lines: ReturnType<typeof photonLineOperations>) {
  function inspector(line: PhotonLine, signal?: AbortSignal) {
    const users = new Map<string, Identity>(), spaces = new Map<string, Space>();
    async function user(id: string) {
      let found = users.get(id);
      if (!found) {
        found = parsePhoton(person, (await http.request("/users/" + id, { signal })).body);
        if (found.id !== id || users.size >= 128) return rejectPhoton("photon_poll_incomplete");
        users.set(id, found);
      }
      return found;
    }
    return async (m: Inbound, from: string) => {
      let live = spaces.get(m.space.id);
      if (!live) {
        live = parsePhoton(room, (await http.request("/spaces/" + m.space.id, { signal })).body);
        if (live.id !== m.space.id || spaces.size >= 64) return rejectPhoton("photon_poll_incomplete");
        spaces.set(live.id, live);
      }
      if (!pair(live, http.project, m.receivedBy.id, m.sentBy.id)) return rejectPhoton("photon_line_changed");
      const [agent, sender] = await Promise.all([user(m.receivedBy.id), user(m.sentBy.id)]);
      if (!ownAgent(agent, line, http.project) || !human(sender, http.project, from)) return rejectPhoton("photon_line_changed");
    };
  }

  async function sharedMessages(line: PhotonLine, since: number, signal?: AbortSignal, knownSpace?: string) {
    // Keep inbound polling read-only. POST /users reconciles handles and requires project:write.
    const spaces = knownSpace ? [parsePhoton(room, (await http.request("/spaces/" + parsePhoton(spaceId, knownSpace), { signal })).body)] :
      await http.pages("/spaces", { platform: "imessage", participantHandle: line.peer! }, "items", room, signal);
    const matches = spaces.filter(s => s.kind === "direct" && s.projectId === http.project && (!knownSpace || s.id === knownSpace));
    if (knownSpace && !matches.length) return rejectPhoton("photon_line_changed");
    if (!matches.length) return [];
    // The handle can have old conversations with other agents. Inspect identities
    // only, and never request message content until the exact pair is unique.
    if (matches.length > 32) return rejectPhoton("photon_poll_incomplete");
    let selected: { id: string; agent: string } | undefined;
    for (const candidate of matches) {
      const agent = await participantAgent(http, candidate, line, line.peer!, signal);
      if (!agent) continue;
      if (selected) return rejectPhoton("photon_space_ambiguous");
      selected = { id: candidate.id, agent: agent.id };
    }
    if (!selected) return rejectPhoton("photon_line_changed");
    const { id, agent } = selected;
    let previous = Infinity;
    return http.pages("/messages", { spaceId: id, perspectiveUserId: agent, direction: "received",
      orderBy: "created_at", order: "desc", includeDeleted: "false" }, "items", listItem, signal, page => {
      for (const m of page) {
        const t = Date.parse(m.createdAt);
        if (t > previous) return rejectPhoton("photon_poll_incomplete");
        previous = t;
        const snapshot = parsePhoton(z.object({ space: z.object({ id: spaceId }) }), m);
        if (snapshot.space.id !== id) return rejectPhoton("photon_response_invalid");
      }
      return previous < since;
    });
  }

  async function dedicatedMessages(line: PhotonLine, since: number, until: number, signal?: AbortSignal, scope?: PhotonScope) {
    const after = new Date(since).toISOString(), before = new Date(until + 1).toISOString();
    let selected: string | undefined;
    if (scope?.spaceId) {
      await verifyPhotonSpace(http, line, scope.peer, scope.spaceId, signal);
      selected = scope.spaceId;
    } else if (scope) {
      const spaces = await http.pages("/spaces", { platform: "imessage", participantHandle: scope.peer, messageResourceId: line.resourceId!,
          messageDirection: "received", messageCreatedSince: after, messageCreatedBefore: before }, "items", room, signal);
      const direct = spaces.filter(s => s.kind === "direct" && s.projectId === http.project);
      if (!direct.length) return [];
      if (direct.length !== 1) return rejectPhoton("photon_space_ambiguous");
      const s = direct[0]!;
      await verifyParticipants(http, s, line, scope.peer, signal);
      selected = s.id;
    }
    const rows = await http.pages("/messages", { resourceId: line.resourceId!, platform: "imessage", direction: "received", includeDeleted: "false",
      orderBy: "created_at", order: "asc", createdSince: after, createdBefore: before, ...(selected ? { spaceId: selected } : {}) }, "items", listItem, signal);
    if (selected && rows.some(row => parsePhoton(z.object({ id: spaceId }), row.space).id !== selected)) return rejectPhoton("photon_line_changed");
    return rows;
  }

  return {
    // Check only the latest outbound ID captured by this session. Never search by text or replay a write.
    async delivery(line: PhotonLine, peer: string, space: string, id: string, signal: AbortSignal, fallback: boolean) {
      if (!photonCanReply(line, peer, fallback) || (await lines.current(line, signal)).optedAt === null)
        return rejectPhoton("photon_line_changed");
      const live = parsePhoton(room, (await http.request("/spaces/" + parsePhoton(spaceId, space), { signal })).body);
      if (live.id !== space) return rejectPhoton("photon_line_changed");
      const agent = await verifyParticipants(http, live, line, peer, signal);
      const sent = parsePhoton(receipt, (await http.request("/messages/" + parsePhoton(messageId, id), { signal })).body);
      const transport = sent.metadata.transport;
      if (sent.id !== id || sent.projectId !== http.project || sent.space.id !== space || sent.sentBy.id !== agent.id ||
          !ownAgent(sent.sentBy, line, http.project) || !pair(sent.space, http.project, live.participantIds[0]!, live.participantIds[1]!) ||
          (transport && transport !== "imessage" && !(line.kind === "dedicated" && fallback && !peer.includes("@") &&
            ["sms", "rcs", "relay_unknown"].includes(transport)))) return rejectPhoton("photon_send_uncertain");
      return sent.status;
    },

    async incoming(line: PhotonLine, sinceMs: number, signal?: AbortSignal, scope?: PhotonScope): Promise<PhotonIncoming[]> {
      const until = Date.now();
      if (!Number.isSafeInteger(sinceMs) || sinceMs < 0 || sinceMs > until) return rejectPhoton("photon_window_invalid");
      if (scope && (normalizeIMessageAddress(scope.peer) !== scope.peer || (line.kind === "shared" && line.peer !== scope.peer))) return rejectPhoton("photon_line_changed");
      // Validate the exact live binding before any history lookup. A scoped poll must
      // distinguish a pending invitation from an empty verified conversation.
      const { optedAt } = await lines.current(line, signal);
      if (optedAt === null) return scope ? rejectPhoton("photon_opt_in_required") : [];
      // The first message can be created before its receipt establishes opt-in.
      const since = line.kind === "shared" ? Math.max(Date.parse(line.revision!), sinceMs) : sinceMs;
      const rows = line.kind === "shared" ? await sharedMessages(line, since, signal, scope?.spaceId) : await dedicatedMessages(line, since, until, signal, scope);
      const inspect = inspector(line, signal), byId = new Map<string, PhotonIncoming>();
      for (const row of rows) {
        const found = source(row, line, http.project, since, optedAt, until);
        if (!found || (scope && found.item.from !== scope.peer)) continue;
        await inspect(found.m, found.item.from);
        const old = byId.get(found.item.id);
        if (old && JSON.stringify(old) !== JSON.stringify(found.item)) return rejectPhoton("photon_poll_incomplete");
        byId.set(found.item.id, found.item);
      }
      if (byId.size && (await lines.current(line, signal)).optedAt !== optedAt) return rejectPhoton("photon_line_changed");
      return [...byId.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },

    async reply(line: PhotonLine, expected: PhotonIncoming, text: string, key: string, signal?: AbortSignal, allowFallback = false,
        beforeSend?: () => void): Promise<PhotonReceipt> {
      if (typeof key !== "string" || !/^[A-Za-z0-9._:-]{1,200}$/.test(key) || !plain(text) || text.length > 1600) return rejectPhoton("photon_reply_invalid");
      const { optedAt } = await lines.current(line, signal);
      if (optedAt === null) return rejectPhoton("photon_opt_in_required");
      const { id, from, spaceId, text: original, at } = expected;
      const raw = await http.request("/messages/" + parsePhoton(messageId, id), { signal });
      const now = Date.now();
      const since = Math.max(now - 86_400_000, line.kind === "shared" ? Date.parse(line.revision!) : 0);
      const found = source(raw.body, line, http.project, since, optedAt, now);
      if (!found || found.item.id !== id || found.item.from !== from || found.item.spaceId !== spaceId ||
          found.item.text !== original || found.item.at !== at) return rejectPhoton("photon_inbound_changed");
      if (!photonCanReply(line, found.item.from, allowFallback)) return rejectPhoton("photon_carrier_fallback_possible");
      const { m } = found;
      await inspector(line, signal)(m, found.item.from);
      if ((await lines.current(line, signal)).optedAt !== optedAt) return rejectPhoton("photon_line_changed");
      const carrierConsent = line.kind === "dedicated" && !found.item.from.includes("@") && allowFallback === true;
      signal?.throwIfAborted();
      // The local grant can change while the provider revalidates this conversation.
      beforeSend?.();
      try {
        const result = await http.request("/messages", { key, signal, status: [202], body: {
          spaceId: m.space.id, senderId: m.receivedBy.id, parentMessageId: id, content: { type: "text", format: "plain", text },
        } });
        const sent = parsePhoton(receipt, result.body);
        const transport = sent.metadata.transport;
        if (sent.projectId !== http.project || sent.space.id !== m.space.id || sent.sentBy.id !== m.receivedBy.id ||
            !ownAgent(sent.sentBy, line, http.project) || !pair(sent.space, http.project, m.sentBy.id, m.receivedBy.id) ||
            (transport && transport !== "imessage" && !(carrierConsent && ["sms", "rcs", "relay_unknown"].includes(transport)))) return rejectPhoton("photon_send_uncertain");
        return { messageId: sent.id, status: sent.status };
      } catch (e) {
        if (e instanceof PhotonError && e.status >= 400 && e.status < 500 && e.status !== 408 &&
            e.code !== "IDEMPOTENCY_REQUEST_IN_PROGRESS") throw e;
        return rejectPhoton("photon_send_uncertain");
      }
    },
  };
}
