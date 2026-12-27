import { EventEmitter, once } from "node:events";
import WebSocket, { WebSocketServer, type ClientOptions } from "ws";
import { describe, expect, it, vi } from "vitest";
import { lineSession } from "./line-session.ts";
import { createPhotonClient, PHOTON_VERSION, photonCanReply, type PhotonLine } from "./photon.ts";

const id = (type: string, suffix = 1) => "pho_" + type + "_" + String(suffix).padStart(26, "0");
const project = id("prj"), number = "+12025550123", phone = "+12025550199", mail = "owner@example.test";
const time = new Date(Date.now() - 5_000).toISOString(), since = Date.parse(time) - 10_000;
const config = { projectId: project, apiKey: "fixture-only" };
const response = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json", "Photon-Version": PHOTON_VERSION, ...headers },
});

const engineOpen = "0" + JSON.stringify({ sid: "fixture-engine", pingInterval: 25_000, pingTimeout: 20_000 });
const namespaceOpen = '40{"sid":"fixture-namespace"}';
const subscribeAck = (startSeq: number, subject = project) => "430" + JSON.stringify([{
  ok: true, projectId: subject, apiVersion: PHOTON_VERSION, startSeq,
}]);
const notice = (object: unknown, seq: number, extra: Record<string, unknown> = {}) => "42" + JSON.stringify(["delivery", {
  id: id("evt", seq), type: "message.received", apiVersion: PHOTON_VERSION, source: "imessage.photon", data: { projectId: project, object }, ...extra,
}, { seq, replyExpected: false }]);

describe("Photon background iMessage listener (offline)", () => {
  it("uses the authenticated Socket.IO protocol and wakes only for the verified direct iMessage, without exposing event data", async () => {
    const f = fixture(), controller = new AbortController(), wake = vi.fn();
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("fixture listener unavailable");
      const connect = vi.fn((url: string, options: ClientOptions) => {
        expect(url).toBe("wss://api.photon.codes/v1/projects/" + project + "/events/ws?EIO=4&transport=websocket");
        expect(options.followRedirects).toBe(false);
        expect(options.rejectUnauthorized).toBe(true);
        return new WebSocket("ws://127.0.0.1:" + address.port, options);
      });
      function observe(target: EventEmitter, event: string, stage: string) {
        return once(target, event, { signal: AbortSignal.timeout(12_000) }).catch(() => { throw new Error("Missing fixture event at " + stage); });
      }
      const accepted = observe(server, "connection", "connection");
      const client = createPhotonClient(config, f.fetcher, connect);
      expect(client.watch(f.line, mail, f.space.id, wake, controller.signal)).toBeUndefined();
      const [socket, request] = await accepted;
      expect(request.headers.authorization).toBe("Bearer fixture-only");
      async function exchange(frame: string, stage: string) {
        const received = observe(socket, "message", stage);
        socket.send(frame);
        return String((await received)[0]);
      }
      expect(await exchange(engineOpen, "engine")).toBe("40");
      expect(await exchange(namespaceOpen, "namespace")).toBe("420" + JSON.stringify(["subscribe", { startSeq: 0, apiVersion: PHOTON_VERSION }]));
      socket.send(notice(f.inbound, 1));
      socket.send(subscribeAck(4));
      socket.send(notice(f.inbound, 4));
      socket.send(notice(f.inbound, 5, { type: "message.updated" }));
      socket.send(notice(f.inbound, 6, { source: "sms.photon" }));
      socket.send(notice({ ...f.inbound, metadata: { transport: "rcs" } }, 7));
      socket.send(notice({ ...f.inbound, receivedBy: { ...f.agent, handle: phone } }, 8));
      socket.send(notice({ ...f.inbound, sentBy: { ...f.human, handle: phone } }, 9));
      socket.send(notice({ ...f.inbound, space: { ...f.space, id: id("spc", 2) } }, 10));
      socket.send(notice({ ...f.inbound, space: { ...f.space, kind: "group" } }, 11));
      socket.send(notice(f.inbound, 12));
      socket.send(notice(f.inbound, 12));
      socket.send(notice(f.inbound, 13, { id: id("evt", 12) }));
      expect(await exchange("2", "heartbeat")).toBe("3");
      expect(wake.mock.calls).toEqual([[]]);
      expect(f.posts).toHaveLength(0);
      expect(f.queries.some(u => u.pathname.endsWith("/messages"))).toBe(false);
      const closed = observe(socket, "close", "shutdown");
      controller.abort();
      await closed;
      expect(connect).toHaveBeenCalledTimes(1);
    } finally {
      controller.abort();
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
  it("revalidates the binding on reconnect, keeps its cursor and stops after revocation", async () => {
    vi.useFakeTimers();
    const f = fixture(), controller = new AbortController(), wake = vi.fn();
    class Wire extends EventEmitter {
      send = vi.fn();
      terminate = () => this.emit("close");
      frame(value: string) { this.emit("message", Buffer.from(value), false); }
    }
    const first = new Wire(), second = new Wire();
    const connect = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    try {
      const client = createPhotonClient(config, f.fetcher, connect);
      client.watch(f.line, mail, f.space.id, wake, controller.signal);
      await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
      first.frame(engineOpen); first.frame(namespaceOpen); first.frame(subscribeAck(4));
      first.frame(notice(f.inbound, 10));
      first.terminate();
      await vi.advanceTimersByTimeAsync(1100);
      expect(connect).toHaveBeenCalledTimes(2);
      second.frame(engineOpen); second.frame(namespaceOpen);
      expect(second.send).toHaveBeenLastCalledWith("420" + JSON.stringify(["subscribe", { startSeq: 10, apiVersion: PHOTON_VERSION }]));
      second.frame(subscribeAck(20));
      second.frame(notice(f.inbound, 10)); second.frame(notice(f.inbound, 11));
      expect(wake).toHaveBeenCalledTimes(2);
      f.resource.state = "retired";
      second.terminate();
      await vi.advanceTimersByTimeAsync(32_000);
      expect(connect).toHaveBeenCalledTimes(2);
    } finally { controller.abort(); vi.useRealTimers(); }
  });
  it("rejects inactive assignments, wrong peers and aborted sessions before opening a stream", async () => {
    const f = fixture("shared"), controller = new AbortController(), connect = vi.fn(), wake = vi.fn();
    try {
      const client = createPhotonClient(config, f.fetcher, connect);
      client.watch(f.line, mail, f.space.id, wake, AbortSignal.abort());
      client.watch(f.line, phone, f.space.id, wake, controller.signal);
      expect(f.fetcher).not.toHaveBeenCalled();
      f.assignment.optIn.state = "pending";
      client.watch(f.line, mail, f.space.id, wake, controller.signal);
      await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
      expect(connect).not.toHaveBeenCalled();
      expect(wake).not.toHaveBeenCalled();
    } finally { controller.abort(); }
  });
  it("closes the listener after a subscription acknowledgment for another project", async () => {
    const f = fixture(), controller = new AbortController(), wake = vi.fn();
    const socket = Object.assign(new EventEmitter(), { send: vi.fn(), terminate: vi.fn() });
    const connect = vi.fn().mockReturnValue(socket);
    try {
      createPhotonClient(config, f.fetcher, connect).watch(f.line, mail, f.space.id, wake, controller.signal);
      await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
      for (const frame of [engineOpen, namespaceOpen, subscribeAck(2, id("prj", 2)), notice(f.inbound, 3)]) {
        socket.emit("message", Buffer.from(frame), false);
      }
      expect(socket.terminate).toHaveBeenCalledTimes(1);
      expect(wake).not.toHaveBeenCalled();
    } finally { controller.abort(); }
  });
});
function fixture(kind: "dedicated" | "shared" = "dedicated", peer = mail) {
  const resource = { id: id("res"), projectId: project, type: "cosmos_line", state: "active", abilities: ["imessage"], updatedAt: time, detail: { phoneNumber: number } };
  const assignment = { id: id("asg"), projectId: project, platform: "imessage", handle: peer, assignedPhoneNumber: number, createdAt: time,
    optIn: { state: "received", receivedAt: time }, releasedAt: null as string | null };
  const line: PhotonLine = kind === "dedicated" ? { kind, number, resourceId: resource.id, revision: time } :
    { kind, number, peer, assignmentId: assignment.id, revision: time };
  const agent = { projectId: project, platform: "imessage", id: id("usr", 1), handle: number, kind: "agent",
    details: kind === "dedicated" ? { type: kind, resourceId: resource.id } : { type: kind } };
  const human = { projectId: project, platform: "imessage", id: id("usr", 2), handle: peer, kind: "human", details: {} };
  const space = { projectId: project, platform: "imessage", id: id("spc"), kind: "direct", participantIds: [agent.id, human.id] };
  const inbound = { projectId: project, id: id("msg", 1), platform: "imessage", status: "received", createdAt: time, deletedAt: null,
    timestamps: { receivedAt: time }, content: { type: "text", format: "plain", text: "Hello" }, receivedBy: agent, sentBy: human, space, metadata: { transport: "imessage" } };
  const sent = { ...inbound, id: id("msg", 9), status: "dispatched", sentBy: agent };
  const op = { projectId: project, operationId: id("opr"), resourceType: "cosmos_line", type: "resource.provision", state: "running" };
  const posts: { path: string; body: Record<string, unknown>; key: string | null }[] = [];
  const queries: URL[] = [];
  const data = { spaces: [space], agents: [agent], messages: [inbound], assignments: [assignment], next: undefined as string | undefined };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input)), headers = new Headers(init?.headers);
    expect(url.origin).toBe("https://api.photon.codes");
    expect(headers.get("authorization")).toBe("Bearer fixture-only");
    expect(headers.get("photon-version")).toBe(PHOTON_VERSION);
    expect(init?.redirect).toBe("error");
    const prefix = "/v1/projects/" + project;
    expect(url.pathname.startsWith(prefix + "/")).toBe(true);
    const path = url.pathname.slice(prefix.length);
    queries.push(url);
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ path, body, key: headers.get("idempotency-key") });
      if (path === "/platforms/imessage/dedicated") return response(op, 202, { "Retry-After": "15" });
      if (path === "/platforms/imessage/assignments") return response(assignment, 201);
      if (path === "/messages") return response(sent, 202);
    } else {
      if (path === "/platforms/imessage") return response({ mode: kind, dedicatedLineAvailableNow: false, maxUserAssignments: 25 });
      if (path === "/platforms/operations/" + op.operationId) return response({ operation: { ...op, state: "succeeded", resourceId: resource.id }, resource });
      if (path === "/platforms/resources") return response({ resources: [resource] });
      if (path === "/platforms/resources/" + resource.id) return response(resource);
      if (path === "/platforms/imessage/assignments/" + assignment.id) return response(assignment);
      if (path === "/platforms/imessage/assignments") return response({ assignments: data.assignments });
      if (path === "/spaces") return response({ items: data.spaces });
      if (path === "/spaces/" + space.id || path === "/spaces/" + id("spc", 4)) return response(space);
      for (const user of data.agents) if (path === "/users/" + user.id) return response(user);
      if (path === "/users/" + human.id) return response(human);
      if (path === "/messages") return response({ items: data.messages, nextPageToken: data.next });
      if (path === "/messages/" + inbound.id) return response(inbound);
      if (path === "/messages/" + sent.id) return response(sent);
    }
    throw new Error("Unexpected synthetic request");
  });
  const expected = { id: inbound.id, from: peer, spaceId: space.id, text: inbound.content.text, at: Date.parse(time) };
  return { expected, client: createPhotonClient(config, fetcher), fetcher, queries, posts, data, op, line, resource, assignment, agent, human, space, inbound, sent };
}

describe("Photon iMessage Beta transport (offline)", () => {
  it.each([phone, mail])("sends one plain answer for duplicate rows, confirms the receipt and respects STOP for %s", async peer => {
    const f = fixture("shared", peer);
    const generate = vi.fn(async () => "StartupBot: Hello there");
    const finish = vi.fn();
    vi.useFakeTimers();
    const session = lineSession({ ...f.client, watch: vi.fn() }, { peer, line: f.line, space: f.space.id, fallback: false },
      "test", "fixture", () => true, generate, finish);
    try {
      const arrival = new Date().toISOString();
      f.inbound.createdAt = f.inbound.timestamps.receivedAt = arrival;
      f.data.messages = [f.inbound, f.inbound];
      await session.poll();
      expect(session.status.lastReply).toBe("accepted");
      expect(f.posts).toEqual([{ path: "/messages", key: expect.stringMatching(/^[a-f0-9]{64}$/),
        body: { spaceId: f.space.id, senderId: f.agent.id, parentMessageId: f.inbound.id,
          content: { type: "text", format: "plain", text: "Hello there" } } }]);
      f.sent.status = "delivered";
      vi.setSystemTime(Date.now() + 3500);
      await session.poll();
      expect(session.status.lastReply).toBe("delivered");
      const later = new Date().toISOString();
      f.data.messages.unshift({ ...f.inbound, id: id("msg", 2), content: { ...f.inbound.content, text: "STOP" },
        createdAt: later, timestamps: { receivedAt: later } });
      await session.poll();
      await session.poll();
      expect(finish).toHaveBeenCalledExactlyOnceWith("ended");
      expect(generate).toHaveBeenCalledOnce();
      expect(f.posts).toHaveLength(1);
    } finally { session.stop(); vi.useRealTimers(); }
  });

  it("pins the REST version and uses the same permanent key for one dedicated purchase, then polls its operation", async () => {
    const f = fixture();
    expect((await f.client.settings()).mode).toBe("dedicated");
    await expect(f.client.provisionDedicated("")).rejects.toThrow("photon_key_required");
    const a = await f.client.provisionDedicated("logical-order"), replay = await f.client.provisionDedicated("logical-order");
    expect(a).toEqual({ id: f.op.operationId, state: "running", retryAfterMs: 15000 });
    expect(replay).toEqual(a);
    expect(f.posts).toEqual([1, 2].map(() => ({ path: "/platforms/imessage/dedicated", key: "logical-order", body: {} })));
    expect((await f.client.getOperation(a.id)).line).toEqual(f.line);
    expect(await f.client.listLines()).toEqual([f.line]);
    expect(f.queries.at(-1)!.searchParams.get("ability")).toBe("imessage");
    expect(await f.client.isAssigned(f.line)).toBe(true);
    f.resource.state = "retired";
    expect(await f.client.isAssigned(f.line)).toBe(false);
  });
  it("checks a fresh sender before fetching any conversation and never confuses a changed binding with pending", async () => {
    const fresh = "+12025550178", f = fixture("shared", fresh);
    const read = (peer = fresh) => f.client.incoming(f.line, since, undefined, { peer });
    f.assignment.optIn.state = "pending";
    await expect(read(mail)).rejects.toThrow("photon_line_changed");
    expect(f.queries).toHaveLength(0);
    await expect(read()).rejects.toThrow("photon_opt_in_required");
    expect(f.queries).toHaveLength(1);
    expect(f.queries[0]!.pathname).toMatch(/imessage\/assignments\//);
    f.assignment.optIn.state = "received";
    f.data.messages = [];
    expect(await read()).toEqual([]);
    f.inbound.content.text = "SB-123456789";
    f.data.messages = [f.inbound, f.inbound];
    expect(await read()).toEqual([{ ...f.expected, text: f.inbound.content.text }]);
    f.assignment.releasedAt = time;
    await expect(read()).rejects.toThrow("photon_line_changed");
    expect(f.posts).toEqual([]);
  });
  it("pins a renewed shared assignment, never emailing the invite or sending to an unconfirmed handle", async () => {
    const f = fixture("shared");
    f.data.assignments = [];
    const line = await f.client.assignShared(mail);
    expect(line).toEqual(f.line);
    expect(f.posts).toHaveLength(1);
    expect(f.posts[0]).toMatchObject({ path: "/platforms/imessage/assignments", body: { handle: mail }, key: expect.any(String) });
    expect(f.posts[0]!.body).not.toHaveProperty("email");
    f.data.assignments = [f.assignment];
    expect(await f.client.assignShared(mail)).toEqual(line);
    expect(f.posts).toHaveLength(1);
    f.assignment.optIn.state = "pending";
    expect(await f.client.incoming(line, since)).toEqual([]);
    await expect(f.client.reply(line, f.expected, "reply", "key")).rejects.toThrow("photon_opt_in_required");
    f.assignment.releasedAt = time;
    expect(await f.client.isAssigned(line)).toBe(false);
    f.assignment.releasedAt = null;
    f.assignment.createdAt = new Date(Date.parse(time) + 1).toISOString();
    expect(await f.client.isAssigned(line)).toBe(false);
  });
  it("accepts only actual iMessage direct human text for the bound line; repeated IDs are delivered once in deterministic order", async () => {
    const f = fixture();
    f.data.messages = [
      { ...f.inbound, id: id("msg", 2) }, f.inbound, f.inbound,
      { ...f.inbound, id: id("msg", 3), metadata: { transport: "sms" } },
      { ...f.inbound, id: id("msg", 4), space: { ...f.space, kind: "group" } },
      { ...f.inbound, id: id("msg", 5), receivedBy: { ...f.agent, handle: "+12025550188" } },
      { ...f.inbound, id: id("msg", 6), projectId: id("prj", 2) },
    ];
    expect((await f.client.incoming(f.line, since)).map(v => v.id)).toEqual([f.inbound.id, id("msg", 2)]);
    const q = f.queries.find(u => u.pathname.endsWith("/messages"))!.searchParams;
    expect(q.get("resourceId")).toBe(f.line.resourceId);
    expect(q.get("direction")).toBe("received");
    expect(q.get("createdSince")).toBe(new Date(since).toISOString());
    expect(f.posts).toHaveLength(0);
    f.data.next = "cycle";
    await expect(f.client.incoming(f.line, since)).rejects.toThrow("photon_poll_incomplete");
  });
  it("scopes shared polling to the assigned pair's direct Space and its receiving agent; no chat is created", async () => {
    const f = fixture("shared", phone);
    expect((await f.client.incoming(f.line, since))[0]?.from).toBe(phone);
    const q = f.queries.find(u => u.pathname.endsWith("/messages"))!.searchParams;
    expect(q.get("perspectiveUserId")).toBe(f.agent.id);
    expect(q.get("spaceId")).toBe(f.space.id);
    expect(q.has("resourceId")).toBe(false);
    expect(q.has("createdSince")).toBe(false);
    expect(f.queries.find(u => u.pathname.endsWith("/spaces"))!.searchParams.get("participantHandle")).toBe(phone);
    expect(f.posts).toHaveLength(0);
    expect(photonCanReply(f.line, mail, true)).toBe(false);
    expect(photonCanReply(f.line, phone)).toBe(true);
  });
  it("accepts the first challenge created after issuance and received at opt-in, never an older message", async () => {
    const f = fixture("shared", phone);
    const issued = Date.parse(time) + 500, receivedAt = new Date(issued + 200).toISOString();
    f.inbound.createdAt = new Date(issued + 100).toISOString();
    f.assignment.optIn.receivedAt = receivedAt;
    f.inbound.timestamps.receivedAt = receivedAt;
    f.data.messages.push({ ...f.inbound, id: id("msg", 2), timestamps: { receivedAt: new Date(issued + 199).toISOString() } },
      { ...f.inbound, id: id("msg", 3), createdAt: new Date(issued - 1).toISOString() });
    const items = await f.client.incoming(f.line, issued, undefined, { peer: phone });
    expect(items).toEqual([{ ...f.expected, at: Date.parse(receivedAt) }]);
    expect((await f.client.reply(f.line, items[0]!, "Hello", "test")).status).toBe("dispatched");
  });
  it("filters a historical direct space before reading content and rejects two exact pairs", async () => {
    const f = fixture("shared", phone);
    const oldAgent = { ...f.agent, id: id("usr", 3), handle: "+12025550177" };
    f.data.agents.push(oldAgent);
    f.data.spaces.unshift({ ...f.space, id: id("spc", 3), participantIds: [oldAgent.id, f.human.id] });
    expect(await f.client.incoming(f.line, since, undefined, { peer: phone })).toEqual([f.expected]);
    expect(f.queries.filter(u => u.pathname.endsWith("/messages")).map(u => u.searchParams.get("spaceId"))).toEqual([f.space.id]);
    f.queries.length = 0;
    f.data.spaces.push({ ...f.space, id: id("spc", 5) });
    await expect(f.client.incoming(f.line, since, undefined, { peer: phone })).rejects.toThrow("photon_space_ambiguous");
    expect(f.queries.some(u => u.pathname.endsWith("/messages"))).toBe(false);
    expect(f.posts).toHaveLength(0);
  });
  it("rejects a changed shared agent or sender before reading any messages", async () => {
    for (const role of ["agent", "human"] as const) {
      const f = fixture("shared", phone);
      f[role].handle = "+12025550198";
      await expect(f.client.incoming(f.line, since)).rejects.toThrow("photon_line_changed");
      expect(f.queries.some(u => u.pathname.endsWith("/messages"))).toBe(false);
      expect(f.posts).toHaveLength(0);
    }
  });
  it("rejects a mismatched direct conversation before reading its contents", async () => {
    const f = fixture("shared", phone);
    await expect(f.client.incoming(f.line, since, undefined, { peer: phone, spaceId: id("spc", 4) })).rejects.toThrow("photon_line_changed");
    expect(f.queries.some(u => u.pathname.endsWith("/messages"))).toBe(false);
    expect(f.posts).toHaveLength(0);
  });
  it("looks up only the dedicated line and named peer during pairing, then reads only the confirmed Space", async () => {
    const f = fixture();
    expect((await f.client.incoming(f.line, since, undefined, { peer: mail }))).toHaveLength(1);
    const spaces = f.queries.find(u => u.pathname.endsWith("/spaces"))!.searchParams;
    expect(spaces.get("participantHandle")).toBe(mail);
    expect(spaces.get("messageResourceId")).toBe(f.line.resourceId);
    f.queries.length = 0;
    expect((await f.client.incoming(f.line, since, undefined, { peer: mail, spaceId: f.space.id }))).toHaveLength(1);
    const q = f.queries.find(u => u.pathname.endsWith("/messages"))!.searchParams;
    expect(q.get("resourceId")).toBe(f.line.resourceId);
    expect(q.get("spaceId")).toBe(f.space.id);
    f.queries.length = 0;
    await expect(f.client.incoming(f.line, since, undefined, { peer: phone, spaceId: f.space.id })).rejects.toThrow("photon_line_changed");
    expect(f.queries.some(u => u.pathname.endsWith("/messages"))).toBe(false);
  });
  it.each([["dedicated", mail], ["shared", phone]] as const)("replies only to the verified inbound sender as the same %s line", async (kind, peer) => {
    const f = fixture(kind, peer);
    expect(await f.client.reply(f.line, f.expected, "Verified reply", "reply-key")).toEqual({ messageId: f.sent.id, status: "dispatched" });
    expect(f.posts).toEqual([{ path: "/messages", key: "reply-key", body: { senderId: f.agent.id, spaceId: f.space.id, parentMessageId: f.inbound.id,
      content: { type: "text", format: "plain", text: "Verified reply" } } }]);
  });
  it("rechecks the session after the final provider read and before posting", async () => {
    const f = fixture();
    const revoked = vi.fn(() => {
      expect(f.queries.at(-1)?.pathname).toMatch(/\/platforms\/resources\//);
      throw new Error("revoked");
    });
    await expect(f.client.reply(f.line, f.expected, "Answer", "key", undefined, false, revoked)).rejects.toThrow("revoked");
    expect(revoked).toHaveBeenCalledOnce();
    expect(f.posts).toHaveLength(0);
  });
  it("reads a delayed receipt only in the same verified conversation without another send", async () => {
    const f = fixture("shared", phone);
    const read = () => f.client.delivery(f.line, phone, f.space.id, f.sent.id, new AbortController().signal, false);
    f.sent.status = "delivered";
    expect(await read()).toBe("delivered");
    f.sent.metadata = { transport: "sms" };
    await expect(read()).rejects.toThrow("photon_send_uncertain");
    f.sent.metadata = { transport: "imessage" };
    f.sent.space = { ...f.space, id: id("spc", 2) };
    await expect(read()).rejects.toThrow("photon_send_uncertain");
    f.sent.space = { ...f.space, participantIds: [f.agent.id, id("usr", 8)] };
    await expect(read()).rejects.toThrow("photon_send_uncertain");
    expect(f.posts).toHaveLength(0);
  });
  it.each(["sender", "space", "text", "time"])("refuses a changed %s on the final inbound read before dispatch", async field => {
    const f = fixture();
    if (field === "sender") f.inbound.sentBy.handle = "other@example.test";
    if (field === "space") f.inbound.space.id = id("spc", 2);
    if (field === "text") f.inbound.content.text = "Changed";
    if (field === "time") f.inbound.timestamps.receivedAt = new Date(Date.parse(time) + 1).toISOString();
    await expect(f.client.reply(f.line, f.expected, "Hello", "key")).rejects.toThrow("photon_inbound_changed");
    expect(f.posts).toHaveLength(0);
  });
  it("rejects carrier fallback by default; separately consented dedicated phone delivery still requires an iMessage inbound", async () => {
    const f = fixture("dedicated", phone);
    expect(photonCanReply(f.line, phone)).toBe(false);
    expect(photonCanReply(f.line, phone, true)).toBe(true);
    await expect(f.client.reply(f.line, f.expected, "Hello", "k")).rejects.toThrow("photon_carrier_fallback_possible");
    f.inbound.metadata.transport = "rcs";
    await expect(f.client.reply(f.line, f.expected, "Hello", "k", undefined, true)).rejects.toThrow("photon_inbound_changed");
    expect(f.posts).toHaveLength(0);
    f.inbound.metadata.transport = "imessage";
    await f.client.reply(f.line, f.expected, "Hello", "k", undefined, true);
    expect(f.posts).toHaveLength(1);
  });
  it("rechecks live identities, refuses changed membership, and returns an uncertain receipt if the send response is inconsistent", async () => {
    const f = fixture();
    f.fetcher.mockImplementationOnce(async () => response(f.resource))
      .mockImplementationOnce(async () => response(f.inbound))
      .mockImplementationOnce(async () => response({ ...f.space, participantIds: [f.human.id, id("usr", 4)] }));
    await expect(f.client.reply(f.line, f.expected, "Hello", "key")).rejects.toThrow("photon_line_changed");
    expect(f.posts).toHaveLength(0);
    f.sent.space = { ...f.space, id: id("spc", 3) };
    await expect(f.client.reply(f.line, f.expected, "Hello", "key")).rejects.toThrow("photon_send_uncertain");
    expect(f.posts).toHaveLength(1);
  });
  it("recovers once from a transient read and respects cancellation and provider backoff", async () => {
    const f = fixture();
    f.fetcher.mockResolvedValueOnce(response({}, 503));
    await expect(f.client.isAssigned(f.line)).resolves.toBe(true);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    f.fetcher.mockResolvedValueOnce(response({}, 503, { "retry-after": "10" }));
    await expect(f.client.settings()).rejects.toMatchObject({ status: 503 });
    expect(f.fetcher).toHaveBeenCalledTimes(3);
    const controller = new AbortController();
    f.fetcher.mockImplementationOnce(async () => { controller.abort(); throw new Error("offline"); });
    await expect(f.client.settings(controller.signal)).rejects.toThrow();
    expect(f.fetcher).toHaveBeenCalledTimes(4);
  });
  it("never submits without a stable key or after cancellation and never retries a lost send response", async () => {
    const f = fixture();
    await expect(f.client.reply(f.line, f.expected, "Hello", undefined as unknown as string)).rejects.toThrow("photon_reply_invalid");
    await expect(f.client.reply(f.line, f.expected, "Hello", "key", AbortSignal.abort())).rejects.toThrow();
    expect(f.fetcher).not.toHaveBeenCalled();
    const transport = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/messages")) throw new Error("fixture-lost-acknowledgement");
      return f.fetcher(input, init);
    });
    const client = createPhotonClient(config, transport);
    await expect(client.reply(f.line, f.expected, "Hello", "key")).rejects.toThrow("photon_send_uncertain");
    expect(transport.mock.calls.filter(([u, init]) => init?.method === "POST" && String(u).endsWith("/messages"))).toHaveLength(1);
  });
  it("does not follow service URLs, leak provider error detail, or silently accept unversioned responses", async () => {
    const f = fixture();
    await expect(f.client.getOperation("https://other.test/secret")).rejects.toThrow("photon_response_invalid");
    expect(f.fetcher).not.toHaveBeenCalled();
    f.fetcher.mockResolvedValueOnce(response({ code: "UNKNOWN", detail: "private fixture content" }, 403));
    await expect(f.client.settings()).rejects.toMatchObject({ message: "photon_request_rejected", status: 403 });
    f.fetcher.mockResolvedValueOnce(new Response("{}", { headers: { "content-type": "application/json" } }));
    await expect(f.client.settings()).rejects.toThrow("photon_response_invalid");
  });
});
