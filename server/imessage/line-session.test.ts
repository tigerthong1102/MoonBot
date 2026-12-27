import { expect, it, vi } from "vitest";
import { lineSession } from "./line-session.ts";
import type { PhotonClient, PhotonIncoming } from "./photon.ts";

function conversation() {
  const peer = "test@example.test";
  const line = { kind: "shared" as const, number: "+12025550116", peer };
  const messages: PhotonIncoming[] = [];
  const sent: string[] = [];
  const client = {
    watch: vi.fn<PhotonClient["watch"]>(),
    incoming: vi.fn<PhotonClient["incoming"]>(async () => messages.map(m => ({ ...m }))),
    delivery: vi.fn<PhotonClient["delivery"]>(async () => "delivered"),
    reply: vi.fn<PhotonClient["reply"]>(async (_line, message, _text, _key, signal, _fallback, beforeSend) => {
      signal?.throwIfAborted();
      beforeSend?.();
      sent.push(message.id);
      return { status: "accepted", messageId: "receipt-" + message.id };
    }),
  };
  const generate = vi.fn(async () => "Short reply");
  const ended = vi.fn();
  const session = lineSession(client, { peer, line, space: "direct", fallback: false }, "local", "fake", () => true, generate, ended);
  function add(id: string, text: string, at = Date.now()) {
    messages.push({ id, from: peer, spaceId: "direct", at, text });
  }
  return { add, messages, session, sent, generate, ended, client };
}

it("never replays an ambiguous send when the response is lost after dispatch", async () => {
  const f = conversation();
  try {
    f.client.reply.mockImplementationOnce(async (_line, item, _text, _key, _signal, _fallback, beforeSend) => {
      beforeSend?.();
      f.sent.push(item.id);
      throw new Error("Lost response");
    });
    f.add("one", "Hello");
    await f.session.poll();
    await f.session.poll();
    expect(f.sent).toEqual(["one"]);
    expect(f.ended).toHaveBeenCalledExactlyOnceWith("uncertain");
    expect(f.client.reply).toHaveBeenCalledOnce();
    expect(f.generate).toHaveBeenCalledOnce();
  } finally { f.session.stop(); }
});

it("reports an unconfirmed receipt when the delivery lookup fails without repeating a send", async () => {
  vi.useFakeTimers();
  const f = conversation();
  try {
    f.client.delivery.mockRejectedValueOnce(new Error("Receipt unavailable"));
    f.add("one", "Hello");
    await f.session.poll();
    expect(f.session.status.lastReply).toBe("accepted");
    vi.setSystemTime(Date.now() + 3100);
    await f.session.poll();
    await f.session.poll();
    expect(f.client.delivery).toHaveBeenCalledOnce();
    expect(f.client.delivery.mock.calls[0]!.slice(1, 4)).toEqual(["test@example.test", "direct", "receipt-one"]);
    expect(f.ended).toHaveBeenCalledExactlyOnceWith("uncertain");
    expect(f.sent).toEqual(["one"]);
    expect(f.client.reply).toHaveBeenCalledOnce();
  } finally { f.session.stop(); vi.useRealTimers(); }
});

it("retains a burst across two slow replies without reviving a late old message or sending twice", async () => {
  vi.useFakeTimers();
  const f = conversation();
  const start = Date.now();
  try {
    f.add("one", "First?");
    f.generate.mockImplementationOnce(async () => {
      f.add("two", "Second?");
      f.add("three", "Third?");
      await f.session.poll();
      vi.setSystemTime(start + 61_000);
      return "First answer";
    });
    await f.session.poll();
    f.generate.mockImplementationOnce(async () => {
      vi.setSystemTime(start + 122_000);
      f.add("old", "Late arrival", start);
      return "Second answer";
    });
    await f.session.poll();
    await f.session.poll();
    await f.session.poll();
    expect(f.sent).toEqual(["one", "two", "three"]);
    expect(f.generate).toHaveBeenCalledTimes(3);
  } finally { f.session.stop(); vi.useRealTimers(); }
});

it("keeps all 20 turns available after pending questions are edited and deleted", async () => {
  vi.useFakeTimers();
  const f = conversation();
  try {
    f.add("one", "Hello");
    f.add("two", "Before");
    f.add("three", "Removed");
    await f.session.poll();
    f.messages[1]!.text = "Edited";
    f.messages.pop();
    await f.session.poll();
    f.add("three", "Removed");
    for (let i = 0; i < 19; i++) f.add("question-" + i, "Next?");
    for (let i = 0; i < 19; i++) await f.session.poll();
    expect(f.sent).toEqual(["one", ...Array.from({ length: 19 }, (_, i) => "question-" + i)]);
    expect(f.session.status.remaining).toBe(0);
    expect(f.session.status.lastReply).toBe("accepted");
    f.add("extra", "One more?");
    const reads = f.client.incoming.mock.calls.length;
    vi.setSystemTime(Date.now() + 3100);
    await f.session.poll();
    expect(f.client.delivery).toHaveBeenCalledTimes(20);
    expect(f.session.status.lastReply).toBe("delivered");
    expect(f.client.incoming).toHaveBeenCalledTimes(reads);
    expect(f.generate).toHaveBeenCalledTimes(20);
    expect(f.ended).toHaveBeenCalledExactlyOnceWith("ended");
  } finally { f.session.stop(); vi.useRealTimers(); }
});

it("keeps a newer question when an older background read overlaps the pre-send check", async () => {
  vi.useFakeTimers();
  const f = conversation();
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { resolve, promise };
  }
  const answer = deferred<string>();
  const background = deferred<PhotonIncoming[]>();
  try {
    f.add("one", "First?");
    f.generate.mockReturnValueOnce(answer.promise);
    const first = f.session.poll();
    await vi.advanceTimersByTimeAsync(0);
    f.client.incoming.mockReturnValueOnce(background.promise);
    const stale = [...f.messages];
    const older = f.session.poll();
    await vi.advanceTimersByTimeAsync(0);
    f.add("two", "Second?");
    answer.resolve("Here.");
    await vi.advanceTimersByTimeAsync(0);
    background.resolve(stale);
    await Promise.all([first, older]);
    await f.session.poll();
    expect(f.sent).toEqual(["one", "two"]);
  } finally { f.session.stop(); vi.useRealTimers(); }
});

it("ignores mention commands in direct chats but honors a mention-prefixed STOP", async () => {
  const f = conversation();
  try {
    f.add("mention", "  @StartupBot, hello");
    f.add("just-name", "@startupbot");
    await f.session.poll();
    f.add("stop", "@StartupBot: STOP");
    await f.session.poll();
    expect(f.ended).toHaveBeenCalledExactlyOnceWith("ended");
    expect(f.generate).not.toHaveBeenCalled();
    expect(f.sent).toEqual([]);
  } finally { f.session.stop(); }
});

it("drops changed and removed queued questions and honors STOP before generating another answer", async () => {
  vi.useFakeTimers();
  const f = conversation();
  try {
    f.add("one", "Hello");
    f.add("two", "Before edit");
    f.add("three", "Before deletion");
    await f.session.poll();
    f.messages[1]!.text = "After edit";
    f.messages.pop();
    await f.session.poll();
    f.add("four", "Still there?");
    f.add("five", "STOP");
    await f.session.poll();
    expect(f.sent).toEqual(["one"]);
    expect(f.generate).toHaveBeenCalledOnce();
    expect(f.ended).toHaveBeenCalledWith("ended");
  } finally { f.session.stop(); vi.useRealTimers(); }
});

it("checks the first receipt before a burst can hide its failure or trigger a second model call", async () => {
  const f = conversation();
  try {
    f.add("one", "First question");
    f.add("two", "Second question");
    f.client.delivery.mockResolvedValueOnce("failed");
    await f.session.poll();
    await f.session.poll();
    expect(f.sent).toEqual(["one"]);
    expect(f.generate).toHaveBeenCalledOnce();
    expect(f.client.delivery.mock.calls[0]![3]).toBe("receipt-one");
    expect(f.ended).toHaveBeenCalledExactlyOnceWith("uncertain");
  } finally { f.session.stop(); }
});

it("waits for a pending delivery before using that reply in another turn", async () => {
  vi.useFakeTimers();
  const f = conversation();
  try {
    f.add("one", "First question");
    f.add("two", "Second question");
    f.client.delivery.mockResolvedValueOnce("accepted");
    await f.session.poll();
    await f.session.poll();
    await f.session.poll();
    expect(f.sent).toEqual(["one"]);
    expect(f.client.delivery).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 6100);
    await f.session.poll();
    expect(f.sent).toEqual(["one", "two"]);
    expect(f.client.delivery).toHaveBeenCalledTimes(2);
  } finally { f.session.stop(); vi.useRealTimers(); }
});
