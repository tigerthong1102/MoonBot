import { expect, it, vi } from "vitest";
import { lineSession } from "./line-session.ts";
import type { PhotonClient, PhotonIncoming } from "./photon.ts";

function conversation() {
  const peer = "test@example.test";
  const line = { kind: "shared" as const, number: "+12025550116", peer };
  const messages: PhotonIncoming[] = [];
  const sent: string[] = [];
  const client = {
    watch: () => {},
    incoming: async () => messages.map(m => ({ ...m })),
    reply: async (_line: unknown, message: PhotonIncoming) => {
      sent.push(message.id);
      return { status: "delivered", messageId: message.id };
    },
  } as unknown as PhotonClient;
  const generate = vi.fn(async () => "Short reply");
  const ended = vi.fn();
  const session = lineSession(client, { peer, line, space: "direct", fallback: false }, "local", "fake", () => true, generate, ended);
  function add(id: string, text: string, at = Date.now()) {
    messages.push({ id, from: peer, spaceId: "direct", at, text });
  }
  return { add, messages, session, sent, generate, ended };
}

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
