import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import type { ProviderInstance } from "../contracts.ts";
import { Store } from "../store.ts";
import type { Target, Incoming } from "../imessage/inbox.ts";
import type { Messages } from "../imessage/messages.ts";
import type { KnowledgeAnswerDeps } from "./knowledge-answers.ts";
import { smsReceivers } from "../imessage/sms-session.ts";
import { createIMessageRoutes } from "./imessage.ts";

const owner: RequestAuth = { kind: "loopback", desktopOwner: true, scopes: ["admin"] };
const address = "+12025550109", destination = "bot@example.test", key = "f".repeat(64);
function fixture(desktop: boolean | (() => boolean) = true, sms?: ReturnType<typeof smsReceivers>) {
  const selection = { instanceId: "fake", model: "fixture" };
  const store = new Store(() => selection);
  const bot = store.createBot({ name: "Bot" });
  const other = store.createBot({ name: "Other" });
  const target: Target = { guid: "iMessage;-;" + address, id: 3,
    chat: { key, name: "", group: false, members: [address], at: Date.now(), unread: true } };
  const recent = vi.fn(() => [target]);
  const messages: Incoming[] = [];
  function add(text: string) {
    const row = messages.length + 1;
    messages.push({ guid: String(row), row, from: address, text, at: Date.now(), destination });
  }
  const send = vi.fn<Messages["send"]>(async () => {});
  const check = vi.fn<Messages["check"]>(async () => {});
  const authorize = vi.fn<Messages["authorize"]>(async () => "account");
  const accessible = vi.fn(() => true);
  const instance = { displayName: "Local" } as ProviderInstance;
  const generate = vi.fn(async () => "Sure");
  const writer = vi.fn<KnowledgeAnswerDeps["writer"]>(() => ({ via: "engine", selection, generateText: generate }));
  const route = createIMessageRoutes({ store, writer, accessible, unavailable: () => null, refusal: () => null, busy: () => false },
    desktop, () => instance, { recent, direct: handle => handle === address ? [target] : [], verify: item => item, history: () => [],
      recentLines: () => [...messages].reverse(), start: () => messages.length,
      watermark: () => messages.length, poll: (_, cursor) => ({ cursor: messages.length, lines: messages.slice(cursor) }) }, { send, check, authorize }, undefined, sms);
  let pauseBody: (() => Promise<void>) | undefined;
  function holdNextBody() {
    let release!: () => void, signal!: () => void;
    const started = new Promise<void>(resolve => { signal = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    pauseBody = () => { signal(); return wait; };
    return { started, release };
  }
  const newTask = () => store.createTask(bot.id, "Another task")!.threadId;
  async function call(body: Record<string, unknown>, auth = owner, method = "POST", thread = bot.threadId, id = bot.id) {
    const path = "/api/bots/" + id + "/imessage";
    const req = new IncomingMessage(new Socket()), res = new ServerResponse(req);
    req.headers["content-type"] = "application/json";
    const copy = structuredClone(body);
    let status = 0, result: any;
    await route({ path, method, auth, req, res, url: new URL(path + "?thread=" + thread, "http://fixture"),
      readBody: async () => {
        const pause = pauseBody;
        pauseBody = undefined;
        if (pause) await pause();
        return copy;
      }, json: (_, code, data) => { status = code; result = data; } });
    if (status === 200 && method === "POST") expect(copy).toEqual({});
    return { status, result };
  }
  const pair = async () => {
    const { result } = await call({ action: "link", address, destination, accept: "texting-v4", sendCode: false });
    add(result.code);
    expect((await call({ action: "verify", id: result.id })).status).toBe(200);
  };
  const preview = async () => {
    await call({ action: "review", accept: "texting-v4" });
    return (await call({ action: "preview", key, text: "hello" })).result.token;
  };
  const start = async () => {
    const { result } = await call({ action: "review", accept: "texting-v4" });
    return call({ action: "start", key, consent: true, token: result.offer.token });
  };
  return { call, newTask, holdNextBody, pair, start, preview, add, send, check, authorize, recent, generate, selection, accessible, other, target, messages };
}
afterEach(() => { vi.useRealTimers(); });

describe("desktop iMessage owner", () => {
  it("refuses first contact from every client without the private desktop capability", async () => {
    const f = fixture();
    const draft = { action: "first", from: "+12025550100", to: "+12025550101", text: "Hello", consent: true, accept: "texting-v4" };
    for (const auth of [{ ...owner, desktopOwner: undefined }, { ...owner, trust: "service" as const }, { ...owner, companionDevice: "phone" }]) {
      expect((await f.call(draft, auth)).status).toBe(403);
    }
    expect((await f.call({ ...draft, consent: false })).status).toBe(400);
    expect((await f.call({ ...draft, accept: "old" })).status).toBe(400);
    f.accessible.mockReturnValue(false);
    expect((await f.call(draft)).status).toBe(403);
  });
  it("does not open Messages for status, remote clients, a service, a shell or an arbitrary target", async () => {
    const f = fixture();
    await f.call({}, owner, "GET");
    for (const auth of [{ ...owner, desktopOwner: undefined }, { ...owner, trust: "service" as const }, { ...owner, companionDevice: "phone" }]) {
      expect((await f.call({ action: "review" }, auth)).status).toBe(403);
    }
    expect((await fixture(false).call({ action: "review", accept: "texting-v4" })).status).toBe(403);
    expect((await f.call({ action: "review" })).status).toBe(400);
    expect((await f.call({ action: "review", accept: "outdated" })).status).toBe(400);
    expect((await f.call({ action: "history", key })).status).toBe(409);
    expect((await f.call({ action: "send", recipient: address, text: "no" })).status).toBe(400);
    expect(f.recent).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it("binds the body, audience, task, expiry and single native consent to exactly one send", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const send = (token: string, patch = {}) => f.call({ action: "send", key, text: "hello", token, consent: true, accept: "texting-v4", ...patch });
    expect((await f.call({ action: "send", key, text: "hello", token: await f.preview(), consent: true })).status).toBe(400);
    expect((await send(await f.preview(), { text: "different" })).status).toBe(409);
    expect((await send(await f.preview(), { key: "a".repeat(64) })).status).toBe(409);
    const expired = await f.preview();
    vi.advanceTimersByTime(121_000);
    expect((await send(expired)).status).toBe(409);
    expect(f.authorize).not.toHaveBeenCalled();
    f.authorize.mockResolvedValueOnce(null);
    const cancelled = await f.preview();
    expect((await send(cancelled)).result.result).toBe("cancelled");
    expect((await send(cancelled)).status).toBe(409);
    expect(f.send).not.toHaveBeenCalled();
    const token = await f.preview();
    const attempts = await Promise.all([send(token), send(token)]);
    expect(attempts.map(a => a.status).sort()).toEqual([200,409]);
    expect(f.send).toHaveBeenCalledOnce();
  });
  it("rechecks revocation after the dialog and never retries an uncertain result", async () => {
    const f = fixture();
    f.send.mockRejectedValueOnce(new Error("sensitive"));
    const body = { action: "send", key, token: await f.preview(), text: "hello", consent: true, accept: "texting-v4" };
    expect((await f.call(body)).result).toEqual({ error: "uncertain" });
    expect((await f.call(body)).status).toBe(409);
    f.authorize.mockImplementationOnce(async () => { f.accessible.mockReturnValue(false); return "mac"; });
    expect((await f.call({ ...body, token: await f.preview() })).status).toBe(409);
    expect(f.send).toHaveBeenCalledOnce();
  });
  it("requires explicit terms, an inbound DM, native approval and the secret delivered to that exact address", async () => {
    const f = fixture();
    const input = { action: "link", address, destination, sendCode: true };
    expect((await f.call(input)).status).toBe(400);
    const link = () => f.call({ ...input, accept: "texting-v4" });
    expect((await link()).result.error).toBe("first_contact");
    f.add("Hi");
    expect((await link()).result.error).toBe("first_contact");
    f.add("START");
    const { result } = await link();
    expect(f.authorize).toHaveBeenCalledOnce();
    expect(f.send).toHaveBeenCalledOnce();
    expect(result.code).toBeUndefined();
    const text = f.send.mock.calls[0]![2];
    expect(text).toMatch(/^SB-\d{9} · 5 min\. Do not share this code\.$/);
    const code = text.split(" · ")[0]!;
    const attempt = (value?: string) => f.call({ action: "verify", id: result.id, ...(value && { code: value }) });
    f.add(code);
    expect((await attempt()).status).toBe(409);
    expect((await attempt("SB-000000000")).status).toBe(409);
    expect((await attempt(code)).result.links).toEqual([{ address, destination }]);
    expect((await attempt(code)).status).toBe(409);
    expect((await link()).status).toBe(429);
  });
  it("requires fresh START, rechecks STOP after the dialog and consumes an uncertain send only once", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const link = () => f.call({ action: "link", address, destination, sendCode: true, accept: "texting-v4" });
    f.add("START");
    f.messages[0]!.destination = "another@example.test";
    expect((await link()).result.error).toBe("first_contact");
    f.add("START");
    f.messages.at(-1)!.at -= 86_400_001;
    expect((await link()).result.error).toBe("first_contact");
    f.add("START");
    f.authorize.mockImplementationOnce(async () => { f.add("STOP"); return "account"; });
    expect((await link()).result.error).toBe("first_contact");
    expect(f.send).not.toHaveBeenCalled();
    f.add("START");
    f.send.mockRejectedValueOnce(new Error("no receipt"));
    expect((await link()).result.error).toBe("uncertain");
    vi.advanceTimersByTime(60_001);
    expect((await link()).result.error).toBe("first_contact");
    expect(f.send).toHaveBeenCalledOnce();
    f.add("START");
    expect((await link()).status).toBe(200);
  });
  it("limits code guesses and all outbound codes per Mac", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const link = () => f.call({ action: "link", address, destination, sendCode: true, accept: "texting-v4" });
    for (let i = 0; i < 5; i++) {
      f.add("START");
      const { result, status } = await link();
      expect(status).toBe(200);
      const code = f.send.mock.lastCall![2].split(" · ")[0]!;
      const verify = (value: string) => f.call({ action: "verify", id: result.id, code: value });
      for (let j = 0; j < 5; j++) expect((await verify("SB-000000000")).status).toBe(409);
      expect((await verify(code)).status).toBe(409);
      vi.advanceTimersByTime(60_001);
    }
    f.add("START");
    expect((await link()).status).toBe(429);
    expect(f.send).toHaveBeenCalledTimes(5);
  });
  it("requires explicit group permission and never reveals or stops a different bot's session", async () => {
    const f = fixture();
    await f.pair();
    const group = { ...f.target, guid: "iMessage;+;group", chat: { ...f.target.chat, key: "a".repeat(64), group: true, members: [address, "other@example.test"] } };
    f.recent.mockReturnValue([f.target, group]);
    const token = (await f.call({ action: "review", accept: "texting-v4" })).result.offer.token;
    const start = { action: "start", key: group.chat.key, token, consent: true };
    expect((await f.call(start)).status).toBe(400);
    expect(f.authorize).not.toHaveBeenCalled();
    expect((await f.call({ ...start, groupConsent: true })).result.session.key).toBe(group.chat.key);
    expect((await f.call({}, owner, "GET", f.other.threadId, f.other.id)).result.session).toBeUndefined();
    await f.call({ action: "stop" }, owner, "POST", f.other.threadId, f.other.id);
    expect((await f.call({}, owner, "GET")).result.session.key).toBe(group.chat.key);
    await f.call({ action: "stop" });
  });
  it("rechecks personal desktop access before dispatch and permits withdrawal after sharing", async () => {
    vi.useFakeTimers();
    const personal = vi.fn(() => true);
    const f = fixture(personal);
    await f.pair();
    expect((await f.start()).status).toBe(200);
    f.add("new question");
    personal.mockReturnValue(false);
    expect((await f.call({}, owner, "GET")).status).toBe(403);
    await vi.advanceTimersByTimeAsync(4100);
    expect(f.generate).not.toHaveBeenCalled();
    expect((await f.call({ action: "unlink" })).result).toEqual({});
    personal.mockReturnValue(true);
    expect((await f.call({}, owner, "GET")).result.links).toEqual([]);
  });
  it("refuses a model change between reviewing the provider and enabling replies", async () => {
    const f = fixture();
    await f.pair();
    const { result } = await f.call({ action: "review", accept: "texting-v4" });
    f.selection.model = "replacement";
    expect((await f.call({ action: "start", key, token: result.offer.token, consent: true })).status).toBe(409);
    expect(f.authorize).not.toHaveBeenCalled();
  });
  it("requires link proof, pins the model, stops on model changes and erases the binding", async () => {
    vi.useFakeTimers();
    const f = fixture();
    expect((await f.start()).status).toBe(409);
    await f.pair();
    expect((await f.start()).result.session.key).toBe(key);
    f.add("What day?");
    await vi.advanceTimersByTimeAsync(4100);
    expect(f.generate).toHaveBeenCalledOnce();
    expect(f.send).toHaveBeenCalledOnce();
    f.selection.model = "different";
    f.add("Another");
    await vi.advanceTimersByTimeAsync(4100);
    expect(f.send).toHaveBeenCalledOnce();
    expect((await f.call({}, owner, "GET")).result.stopped).toBe("changed");
    expect((await f.call({ action: "unlink" })).result.links).toEqual([]);
    expect((await f.start()).status).toBe(409);
  });
});

it("requires the personal desktop owner, separate SMS consent and current terms; cannot send or invoke AI", async () => {
  const source = { listen: vi.fn(), read: vi.fn(() => ({ cursor: 0, lines: [] })), watermark: () => 0 };
  const f = fixture(true, smsReceivers(source));
  const data = { action: "sms-open", destination: "+12025550121", senders: ["+447700900123"], accept: "texting-v4", consent: true };
  expect((await f.call({ ...data, accept: "texting-v2" })).status).toBe(400);
  expect((await f.call({ ...data, consent: false })).status).toBe(400);
  expect((await f.call(data, { ...owner, companionDevice: "phone" })).status).toBe(403);
  expect((await f.call(data, { ...owner, trust: "service" })).status).toBe(403);
  expect(source.read).not.toHaveBeenCalled();
  const result = await f.call(data);
  expect(result.status).toBe(200);
  expect(result.result.sms.peers[0].phrase).toMatch(/^JOIN [A-F0-9]{14}$/);
  expect((await f.call({ action: "sms-check" })).result.sms.messages).toEqual([]);
  expect((await f.call({ action: "sms-close" })).result.sms).toBeNull();
  expect((await f.call({ action: "sms-check" })).result.sms).toBeNull();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.generate).not.toHaveBeenCalled();
});

it("keeps the schema probe local to the owner and never starts a reader", async () => {
  const source = { access: vi.fn(() => "ready" as const), listen: vi.fn(), watermark: vi.fn(), read: vi.fn() };
  const f = fixture(true, smsReceivers(source));
  const body = { action: "sms-access" };
  expect((await f.call(body, { ...owner, companionDevice: "phone" })).status).toBe(403);
  expect((await f.call({ ...body, file: "/tmp/other.db" })).status).toBe(400);
  expect(source.access).not.toHaveBeenCalled();
  expect((await f.call(body)).result).toEqual({ access: "ready" });
  expect(source.access).toHaveBeenCalledOnce();
  expect(source.watermark).not.toHaveBeenCalled();
  expect(source.read).not.toHaveBeenCalled();
});

it("keeps the SMS inbox closed after another task withdraws an outstanding request", async () => {
  const source = { listen: vi.fn(), read: vi.fn(() => ({ cursor: 0, lines: [] })), watermark: vi.fn(() => 0) };
  const f = fixture(true, smsReceivers(source));
  const pause = f.holdNextBody();
  const late = f.call({ action: "sms-open", destination: "+12025550121", senders: ["+447700900123"], accept: "texting-v4", consent: true });
  await pause.started;
  try { expect((await f.call({ action: "sms-close" }, owner, "POST", f.newTask())).status).toBe(200); }
  finally { pause.release(); }
  expect((await late).status).toBe(409);
  expect(source.listen).not.toHaveBeenCalled();
  expect(source.watermark).not.toHaveBeenCalled();
  expect((await f.call({ action: "sms-check" })).result.sms).toBeNull();
});

it.each(["stop", "unlink"])("prevents a delayed verification request from reaching Messages after %s", async action => {
  const f = fixture();
  const pause = f.holdNextBody();
  const late = f.call({ action: "link", address, destination, accept: "texting-v4", sendCode: true });
  await pause.started;
  try { expect((await f.call({ action }, owner, "POST", f.newTask())).status).toBe(200); }
  finally { pause.release(); }
  expect((await late).status).toBe(409);
  expect(f.authorize).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});
