// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoreProvider, useStore, visibleMessages } from "@/state/store";
import { PlaceChatKeeper } from "@/components/PlacedBotMenu";
import { resetPlaceChatForTest } from "./place-chat";

class Source {
  static opened: Source[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string; lastEventId: string }) => void) | null = null;
  constructor(readonly url: string) { Source.opened.push(this); }
  close() {}
  send(frame: object, lastEventId = "") { this.onmessage?.({ data: JSON.stringify(frame), lastEventId }); }
}

const id = "cloud:scout", threadId = "cloud:t1";
const row = (id: string, parentId?: string) => ({ id, parentId, role: "bot", kind: "text", text: id, at: Number(id.slice(1)) });
const first = row("m1"), missed = row("m2", first.id);
const approval = { ...missed, kind: "options", card: {
  title: "Continue?", subtitle: "", options: ["Allow", "Deny"], requestType: "permission", requestId: "permission-2",
} };
const approved = { ...approval, card: { ...approval.card, answered: "allow", answeredText: "Allow" } };
const bot = (messages = [first], thread = threadId) => ({
  id, threadId: thread, name: "Scout", title: "", description: "", color: "blue", unread: false,
  modelSelection: { instanceId: "local", model: "fixture" }, tasks: [{ threadId: thread, title: "Test", createdAt: 1 }],
  messages, activeLeafId: messages.at(-1)?.id ?? null, hasMore: false,
});

let store: ReturnType<typeof useStore>, root: Root;
function Reader() { store = useStore(); return null; }
const shown = () => store.state.bots.find(b => b.id === id)!;
const visible = () => visibleMessages(shown()).map(item => item.id);
const stream = () => Source.opened.filter(item => item.url.startsWith("/api/places/cloud/events")).at(-1)!;
let pending: ReturnType<typeof Promise.withResolvers<Response>>;
let backgroundReads = 0;
const reread = async () => act(async () => stream().send({ kind: "hello", resumed: false }));
const flush = async () => act(async () => store.dispatch({ type: "error", message: null }));
const answer = async (value: ReturnType<typeof bot>) => {
  await act(async () => pending.resolve(Response.json({ bot: value })));
  await flush();
};
const openBot = async () => act(async () => {
  await new Promise<void>((resolve, reject) => store.dispatch({ type: "openCreatedWorkBot", id, threadId: "cloud:source",
    signal: new AbortController().signal, onSettled: opened => opened ? resolve() : reject(new Error("Did not open")) }));
});

beforeEach(async () => {
  backgroundReads = 0;
  pending = Promise.withResolvers<Response>();
  Source.opened = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", Source);
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.startsWith("/api/bots/cloud%3Ascout?")) {
      if (!new Headers(init?.headers).get("x-omb-background")) return Response.json({ bot: bot() });
      backgroundReads++;
      return pending.promise;
    }
    if (path.startsWith("/api/bots?") || path === "/api/bots") return Response.json({ bots: [], groups: [], sections: [], botQueuedMessages: {}, computerControl: {} });
    if (path === "/api/instances") return Response.json({ instances: [] });
    if (path === "/api/webhooks") return Response.json({ webhooks: [] });
    if (path.startsWith("/api/routines?")) return Response.json({ routines: [], runs: [] });
    return Response.json({});
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(StoreProvider, null, createElement(Reader), createElement(PlaceChatKeeper))));
  await act(async () => Source.opened.find(s => s.url.startsWith("/api/events"))!.send({ kind: "hello", cursor: "s:1", resumed: false }));
  await openBot();
  expect(visible()).toEqual(["m1"]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  resetPlaceChatForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows a work reply sent between the first snapshot and the non-resumed stream", async () => {
  await reread();
  await answer(bot([first, missed]));
  expect(visible()).toEqual(["m1", "m2"]);
});

it("keeps the last approval patch received before its missing row is recovered", async () => {
  await reread();
  stream().send({ kind: "message.patch", threadId, message: approval });
  stream().send({ kind: "message.patch", threadId, message: approved });
  stream().send({ kind: "ping" });
  stream().send({ kind: "message.patch", threadId: "cloud:other", message: approval });
  stream().send({ kind: "message.patch", threadId, message: row("m5") });
  await flush();
  expect(visible()).toEqual(["m1"]);
  stream().send({ kind: "message", threadId, message: row("m3", approval.id) });
  await answer(bot([first, approval]));
  expect(visible()).toEqual(["m1", "m2", "m3"]);
  expect(shown().messages.map(item => item.id)).toEqual(["m1", "m2", "m3"]);
  expect(shown().messages[1]?.card).toEqual(approved.card);
  expect(backgroundReads).toBe(1);
});

it("does not carry a patch to the same id in a new recovery", async () => {
  await reread();
  const stale = pending;
  stream().send({ kind: "message.patch", threadId, message: approved });
  pending = Promise.withResolvers<Response>();
  await reread();
  await answer(bot([first, approval]));
  await act(async () => stale.resolve(Response.json({ bot: bot([first, approved]) })));
  await flush();
  expect(shown().messages[1]?.card).toEqual(approval.card);
});

it.each(["missing", "loaded", "arrived"])("uses the fresh approval state when retrying a failed read (%s row)", async status => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  if (status === "loaded") stream().send({ kind: "message", threadId, message: approval });
  await reread();
  if (status === "arrived") stream().send({ kind: "message", threadId, message: approval });
  stream().send({ kind: "message.patch", threadId, message: approval });
  await act(async () => pending.reject(new TypeError("offline")));
  pending = Promise.withResolvers<Response>();
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  await answer(bot([first, approved]));
  expect(backgroundReads).toBe(2);
  expect(visible()).toEqual(["m1", "m2"]);
  expect(shown().messages[1]?.card).toEqual(approved.card);
});

it("preserves new replies and edited drafts across a retry while honoring patches after the retry starts", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const draft = (editedAt: number) => ({ ...first, text: `draft-${editedAt}`, draftBlock: { botId: id, editedAt, text: `draft-${editedAt}` } });
  stream().send({ kind: "message", threadId, message: approval });
  await reread();
  stream().send({ kind: "message.patch", threadId, message: draft(3) });
  stream().send({ kind: "message", threadId, message: row("m3", approval.id) });
  await act(async () => pending.reject(new TypeError("offline")));
  pending = Promise.withResolvers<Response>();
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  stream().send({ kind: "message.patch", threadId, message: approved });
  stream().send({ kind: "message", threadId, message: row("m4", "m3") });
  await answer(bot([draft(2), approval]));
  expect(visible()).toEqual(["m1", "m2", "m3", "m4"]);
  expect(shown().messages[0]).toMatchObject({ text: "draft-3", draftBlock: draft(3).draftBlock });
  expect(shown().messages[1]?.card).toEqual(approved.card);
  expect(backgroundReads).toBe(2);
});

it("cannot reuse a retry to cross a clear during the backoff", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await reread();
  await act(async () => pending.reject(new TypeError("offline")));
  pending = Promise.withResolvers<Response>();
  stream().send({ kind: "messages.cleared", threadId });
  stream().send({ kind: "message", threadId, message: row("m4") });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  await answer(bot([first, approval]));
  expect(visible()).toEqual(["m4"]);
  expect(backgroundReads).toBe(1);
});

async function resumeStream() {
  const previous = stream();
  await act(async () => {
    previous.onerror?.();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stream()).not.toBe(previous);
    stream().onopen?.();
    stream().send({ kind: "hello", resumed: true });
  });
}

it("repairs a missed reply after resuming at a newer bot frame while the first read was in flight", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  stream().onopen?.();
  await reread();
  expect(backgroundReads).toBe(1);
  const stale = pending;
  pending = Promise.withResolvers<Response>();
  await act(async () => stream().send({ kind: "bot", bot: bot() }, "s:3"));
  await resumeStream();
  expect(stream().url).toContain("since=s%3A3");
  await act(async () => stale.resolve(Response.json({ bot: bot([row("m8")]) })));
  await flush();
  expect(visible()).toEqual(["m1"]);
  expect(backgroundReads).toBe(2);
  await answer(bot([first, missed]));
  expect(visible()).toEqual(["m1", "m2"]);
  await resumeStream();
  expect(backgroundReads).toBe(2);
});

it.each(["transient", "persistent"])("limits background recovery after a %s read failure", async cause => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  stream().onopen?.();
  await reread();
  await act(async () => pending.reject(new TypeError("offline")));
  pending = Promise.withResolvers<Response>();
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(backgroundReads).toBe(2);
  if (cause === "transient") await answer(bot([first, missed]));
  else await act(async () => pending.reject(new TypeError("offline")));
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(backgroundReads).toBe(2);
  if (cause === "persistent") {
    pending = Promise.withResolvers<Response>();
    await resumeStream();
    expect(backgroundReads).toBe(3);
    await answer(bot([first, missed]));
  }
  expect(visible()).toEqual(["m1", "m2"]);
  await resumeStream();
  expect(backgroundReads).toBe(cause === "transient" ? 2 : 3);
});

it("does not count a mismatched transcript as recovered on the next resume", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  stream().onopen?.();
  await reread();
  await answer(bot([row("m4")], "cloud:t2"));
  expect(visible()).toEqual(["m1"]);
  pending = Promise.withResolvers<Response>();
  await resumeStream();
  expect(backgroundReads).toBe(2);
  await answer(bot([first, missed]));
  expect(visible()).toEqual(["m1", "m2"]);
});

it("cancels the delayed retry when the same bot is reopened", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await reread();
  await act(async () => pending.resolve(Response.json({}, { status: 503 })));
  await openBot();
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(backgroundReads).toBe(1);
  expect(visible()).toEqual(["m1"]);
});

it("links a newer streamed reply to its missed parent and keeps live patches", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  stream().onopen?.();
  await reread();
  stream().send({ kind: "message.patch", threadId, message: { ...first, text: "updated" } });
  stream().send({ kind: "message", threadId, message: row("m3", missed.id) });
  await answer(bot([first, missed]));
  expect(visible()).toEqual(["m1", "m2", "m3"]);
  expect(shown().messages[0].text).toBe("updated");
  expect(shown().activeLeafId).toBe("m3");
  await resumeStream();
  expect(backgroundReads).toBe(1);
});

it("does not repeat the streamed reply or move the leaf back on a duplicate snapshot", async () => {
  await reread();
  stream().send({ kind: "message", threadId, message: missed });
  stream().send({ kind: "message", threadId, message: row("m3", missed.id) });
  await answer(bot([first, missed]));
  expect(shown().messages.map(item => item.id)).toEqual(["m1", "m2", "m3"]);
  expect(visible()).toEqual(["m1", "m2", "m3"]);
});

it("retains previously loaded history above the refreshed page", async () => {
  stream().send({ kind: "message", threadId, message: missed });
  await flush();
  await reread();
  await answer({ ...bot([missed, row("m3", missed.id)]), hasMore: true });
  expect(visible()).toEqual(["m1", "m2", "m3"]);
  expect(shown().hasMore).toBe(false);
});

it("ignores a stale response after a later hello restores the same conversation", async () => {
  const stale = pending;
  await reread();
  pending = Promise.withResolvers<Response>();
  await reread();
  await answer(bot([first, missed]));
  await act(async () => stale.resolve(Response.json({ bot: bot() })));
  await flush();
  expect(visible()).toEqual(["m1", "m2"]);
});

it("drops a read overtaken by a history clear even with frames still queued", async () => {
  await reread();
  stream().send({ kind: "message.patch", threadId, message: approved });
  stream().send({ kind: "messages.cleared", threadId });
  stream().send({ kind: "message", threadId, message: row("m4") });
  await answer(bot([first, missed]));
  expect(shown().messages.map(item => item.id)).toEqual(["m4"]);
});

it("ignores a late response after reopening the same Place bot", async () => {
  const previous = stream();
  await reread();
  previous.send({ kind: "message.patch", threadId, message: approved });
  await openBot();
  expect(stream()).not.toBe(previous);
  await answer(bot([first, missed]));
  expect(visible()).toEqual(["m1"]);
});

it.each(["cloud:t2", "s0123abcd:t1", "t1"])("never adopts a snapshot for %s", async other => {
  await reread();
  await answer(bot([row("m4")], other));
  expect(shown().threadId).toBe(threadId);
  expect(visible()).toEqual(["m1"]);
});

it("keeps a newer branch choice while a recovery read is in flight", async () => {
  await reread();
  stream().send({ kind: "thread", threadId, activeLeafId: first.id });
  await answer(bot([first, missed]));
  expect(shown().activeLeafId).toBe(first.id);
});

it("does not replace the history of a successfully resumed stream", async () => {
  await act(async () => stream().send({ kind: "hello", resumed: true }));
  await answer(bot([first, missed]));
  expect(visible()).toEqual(["m1"]);
});
