import { expect, it } from "vitest";
import { addForkOptimistic, reduceForkPanel, removeForkOptimistic, type ForkPanelState } from "./fork-panel";
import { initialState, reducer, type AppState, type Message } from "./store";

const source: Message = { id: "source", role: "user", kind: "text", text: "Start", at: 1, parentId: null };
const panel = (): ForkPanelState => ({
  kind: "bot", ownerId: "bot", threadId: "fork", messages: [source], activeLeafId: source.id,
  loading: false, loadId: "load-1", loadFailed: false,
});
const state = (forkPanel = panel()): AppState => ({
  forkPanel, bots: [{ id: "bot", threadId: "main" }], groups: [],
}) as unknown as AppState;

it("reconciles a send in the fork panel and keeps an off-leaf insertion off the visible path", () => {
  const sent = addForkOptimistic(state(), { type: "send", botId: "bot", threadId: "fork", text: "Continue", sendId: "send-1" });
  expect(sent.forkPanel?.messages.at(-1)?.id).toBe("optimistic-send-1");
  const confirmed: Message = { id: "confirmed", role: "user", kind: "text", text: "Continue", at: 2, parentId: source.id, sendId: "send-1" };
  const arrived = reduceForkPanel(sent, { type: "forkPanelMessage", threadId: "fork", message: confirmed });
  expect(arrived.forkPanel?.messages.map((message) => message.id)).toEqual(["source", "confirmed"]);
  expect(arrived.forkPanel?.activeLeafId).toBe("confirmed");
  const offLeaf: Message = { id: "artifact", role: "bot", kind: "text", text: "Late", at: 3, parentId: source.id };
  const late = reduceForkPanel(arrived, { type: "forkPanelMessage", threadId: "fork", message: offLeaf });
  expect(late.forkPanel?.activeLeafId).toBe("confirmed");
});

it("restores the fork leaf after a failed optimistic send", () => {
  const sent = addForkOptimistic(state(), { type: "send", botId: "bot", threadId: "fork", text: "Continue", sendId: "send-1" });
  const removed = removeForkOptimistic(sent, { type: "optimisticMessageRemoved", threadId: "fork", sendId: "send-1" });
  expect(removed.forkPanel?.messages).toEqual([source]);
  expect(removed.forkPanel?.activeLeafId).toBe(source.id);
});

it("removes a failed bot fork send before buffering background thread events", () => {
  const start = {
    ...initialState,
    bots: [{ id: "bot", threadId: "main", messages: [], tasks: [{ threadId: "fork" }] }],
    forkPanel: panel(),
  } as unknown as AppState;
  const sent = addForkOptimistic(start, { type: "send", botId: "bot", threadId: "fork", text: "Continue", sendId: "send-1" });
  const removed = reducer(sent, { type: "optimisticMessageRemoved", threadId: "fork", sendId: "send-1" });
  expect(removed.forkPanel?.messages).toEqual([source]);
  expect(removed.forkPanel?.activeLeafId).toBe(source.id);
});

it("switches to the selected branch in the panel while keeping the source thread selected", () => {
  const alternate: Message = { ...source, id: "alternate", at: 2 };
  const answer: Message = { ...source, id: "answer", role: "bot", at: 3, parentId: alternate.id };
  const start = {
    ...initialState,
    bots: [{ id: "bot", threadId: "main", activeLeafId: "main-leaf" }],
    forkPanel: { ...panel(), messages: [source, alternate, answer] },
  } as unknown as AppState;
  const switched = reducer(start, { type: "switchBranch", botId: "bot", threadId: "fork", messageId: alternate.id });
  expect(switched.forkPanel?.activeLeafId).toBe(answer.id);
  expect(switched.bots[0]?.activeLeafId).toBe("main-leaf");
});

it("ignores a stale load failure after retrying the same fork", () => {
  const retry = reduceForkPanel(state(), { type: "openForkPanel", kind: "bot", ownerId: "bot", threadId: "fork", loadId: "load-2" });
  expect(reduceForkPanel(retry, { type: "forkPanelLoadFailed", threadId: "fork", loadId: "load-1" })).toBe(retry);
  const failed = reduceForkPanel(retry, { type: "forkPanelLoadFailed", threadId: "fork", loadId: "load-2" });
  expect(failed.forkPanel).toMatchObject({ loading: false, loadFailed: true });
});

it("prefers a live patch over an older fetched copy while loading", () => {
  const loading = reduceForkPanel(state(), { type: "openForkPanel", kind: "bot", ownerId: "bot", threadId: "fork", loadId: "load-2" });
  const live: Message = { ...source, text: "Updated" };
  const updated = reduceForkPanel(loading, { type: "forkPanelMessage", threadId: "fork", message: live, patch: true });
  const loaded = reduceForkPanel(updated, { type: "forkPanelLoaded", threadId: "fork", loadId: "load-2", messages: [source], activeLeafId: source.id });
  expect(loaded.forkPanel).toMatchObject({ loading: false, activeLeafId: source.id });
  expect(loaded.forkPanel?.messages[0]?.text).toBe("Updated");
});

it("updates a web side panel from its own snapshot without duplicating an in-flight send", () => {
  const sent = addForkOptimistic(state(), { type: "send", botId: "bot", threadId: "fork", text: "Photo", sendId: "q" });
  const refresh = { type: "forkPanelRefresh" as const, threadId: "fork", loadId: "load-1",
    held: new Set(sent.forkPanel!.messages.map(m => m.id)),
    page: { messages: [source], activeLeafId: source.id, hasMore: false } };
  expect(reducer(sent, { ...refresh, loadId: "stale" })).toBe(sent);
  expect(reducer(sent, refresh).forkPanel?.messages).toEqual(sent.forkPanel?.messages);
  const confirmed = { ...source, id: "q1", sendId: "q", webPhoto: true, webGallery: { names: ["q.jpg"], auto: false } };
  const reply: Message = { id: "r", parentId: "q1", role: "bot", kind: "text", text: "Read the photo", at: 3 };
  const next = reducer(sent, { ...refresh, page: { ...refresh.page, messages: [source, confirmed, reply], activeLeafId: reply.id } });
  expect(next.forkPanel?.messages).toEqual([source, confirmed, reply]);
  expect(next.forkPanel?.activeLeafId).toBe("r");
  expect(reducer(next, refresh)).toBe(next);
  const receipt = { ...confirmed, webGallery: undefined };
  expect(reducer(next, { type: "forkPanelMessage", threadId: "fork", message: receipt })).toBe(next);
});

it.each([false, true])("keeps one pending or confirmed send across a partial refresh (confirmed %s)", (confirmed) => {
  const sent = addForkOptimistic(state(), { type: "send", botId: "bot", threadId: "fork", text: "Photo", sendId: "q" });
  const other: Message = { ...source, id: "other", parentId: source.id, at: 2, text: "From another device" };
  const arrived = reduceForkPanel(sent, { type: "forkPanelMessage", threadId: "fork", message: other });
  const saved: Message = { ...source, id: "saved", sendId: "q", parentId: source.id, at: 3, text: "Photo" };
  const messages = confirmed ? [other, saved] : [other];
  const next = reducer(arrived, { type: "forkPanelRefresh", threadId: "fork", loadId: "load-1",
    held: new Set(arrived.forkPanel!.messages.map(m => m.id)),
    page: { messages, activeLeafId: messages.at(-1)!.id, hasMore: true } });
  const expected = confirmed ? saved : sent.forkPanel!.messages.at(-1)!;
  expect(next.forkPanel?.messages).toEqual([source, other, expected]);
  expect(next.forkPanel?.activeLeafId).toBe(expected.id);
});
