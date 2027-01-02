// @vitest-environment happy-dom
// A My Cloud bot opened in place, in this page's real store: its conversation comes in under its place's ids, its live
// frames land in it exactly as this page's own do, a fresh read of this computer's server keeps it, and it leaves the
// store (its stream with it) once the person chooses another bot.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoreProvider, useStore } from "@/state/store";
import { PlaceChatKeeper } from "@/components/PlacedBotMenu";
import { closePlaceBot, openPlaceBot, openPlacedBotThere, placedWords, resetPlaceChatForTest } from "./place-chat";
import { resetPlacesTogetherForTest, usePlacesTogether } from "./places-together";
import { liveReplies, resetLiveReplies } from "@/state/live-reply";

class Source {
  static made: Source[] = [];
  url: string; closed = false;
  onopen: (() => void) | null = null; onerror: (() => void) | null = null; onmessage: ((event: { data: string; lastEventId?: string }) => void) | null = null;
  constructor(url: string) { this.url = url; Source.made.push(this); }
  close() { this.closed = true; }
  say(frame: unknown, id = "") { this.onmessage?.({ data: JSON.stringify(frame), lastEventId: id }); }
}
const local = () => Source.made.filter((source) => source.url.startsWith("/api/events")).at(-1)!;
const placed = (place = "cloud") => Source.made.filter((source) => source.url.startsWith(`/api/places/${place}/events`)).at(-1)!;

const ledger = { id: "ledger", name: "Ledger", threadId: "l1", title: "", description: "", color: "orange", notifications: true, unread: false, createdAt: 1,
  modelSelection: { instanceId: "claude", model: "opus" }, tasks: [{ threadId: "l1", title: "Invoices", createdAt: 1 }], messages: [] };
const scout = { id: "cloud:scout", name: "Scout", threadId: "cloud:t1", title: "", description: "", color: "blue", notifications: true, unread: false, createdAt: 1, chiefOfStaff: true,
  modelSelection: { instanceId: "claude", model: "opus" }, tasks: [{ threadId: "cloud:t1", title: "Flats", createdAt: 1 }],
  messages: [{ id: "m1", role: "bot", kind: "text", text: "Four flats under budget.", at: 1 }] };

const SERVER = "s0123abcd";
const onServer = { ...scout, id: `${SERVER}:scout`, threadId: `${SERVER}:t1`, tasks: [{ threadId: `${SERVER}:t1`, title: "Flats", createdAt: 1 }] };

let store!: ReturnType<typeof useStore>;
function Reader() { store = useStore(); return null; }
let root: Root;
const asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((done) => setTimeout(done, 0)); });
const bots = () => store.state.bots.map((bot) => bot.id);

beforeEach(async () => {
  Source.made = [];
  asked.length = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", Source);
  vi.stubGlobal("fetch", async (path: unknown) => {
    const url = String(path);
    asked.push(url);
    if (url === "/api/instances") return Response.json({ instances: [] });
    if (url === "/api/webhooks") return Response.json({ webhooks: [] });
    if (url.startsWith("/api/routines?")) return Response.json({ routines: [], runs: [] });
    const body = url.startsWith("/api/bots/cloud%3Ascout") ? { bot: scout } : url.startsWith(`/api/bots/${SERVER}%3Ascout`) ? { bot: onServer } : url.startsWith("/api/bots?") || url === "/api/bots" ? { bots: [ledger, { ...ledger, id: "git", name: "Git", threadId: "g1", tasks: [{ threadId: "g1", title: "Notes", createdAt: 1 }] }], groups: [], sections: [], botQueuedMessages: {}, computerControl: {} } : {};
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  window.ogb = { placesTogether: { openInPlace: async () => ({ ok: true }), open: vi.fn(async () => true) } } as never;
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(StoreProvider, null, createElement(Reader), createElement(PlaceChatKeeper))));
  await act(async () => local().say({ kind: "hello", cursor: "s:1", resumed: false }));
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  resetPlaceChatForTest();
  resetLiveReplies();
  vi.unstubAllGlobals();
  delete (window as { ogb?: unknown }).ogb;
});

it("opens in the store under its place's ids, takes its live frames, survives a fresh read and leaves when another bot is chosen", async () => {
  expect(bots()).toEqual(["ledger", "git"]);
  let opened: string | undefined;
  await act(async () => { opened = await openPlaceBot("scout", store.dispatch); });
  await settle();
  expect(opened).toBe("here");
  expect(store.state.selectedId).toBe("cloud:scout");
  expect(bots()).toContain("cloud:scout");
  const shown = store.state.bots.find((bot) => bot.id === "cloud:scout")!;
  expect(shown.chiefOfStaff).toBe(false);
  expect(shown.messages.map((message) => message.id)).toEqual(["m1"]);

  // A turn's message on the bot's own stream lands in its conversation, by the conversation's place id.
  expect(placed().url).toBe("/api/places/cloud/events?bot=cloud%3Ascout");
  await act(async () => placed().say({ kind: "message", threadId: "cloud:t1", message: { id: "m2", role: "bot", kind: "text", text: "Trains at 9.", at: 2 } }, "s:9"));
  await settle();
  expect(store.state.bots.find((bot) => bot.id === "cloud:scout")!.messages.map((message) => message.id)).toEqual(["m1", "m2"]);

  // This computer's own stream starting over reads its server again: the bot open in place stays, and stays chosen.
  await act(async () => local().say({ kind: "hello", cursor: "s:2", resumed: false }));
  await settle();
  expect(bots()).toEqual(["ledger", "git", "cloud:scout"]);
  expect(store.state.selectedId).toBe("cloud:scout");

  // Choosing another bot lets it go, and its stream with it.
  await act(async () => store.dispatch({ type: "select", id: "ledger" }));
  await settle();
  expect(bots()).toEqual(["ledger", "git"]);
  expect(placed().closed).toBe(true);
  expect((window.ogb!.placesTogether!.open as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
});

it("My Cloud going to sleep closes its stream quietly; the person's next click opens it again", async () => {
  await act(async () => { await openPlaceBot("scout", store.dispatch); });
  await settle();
  const first = placed();
  await act(async () => first.say({ kind: "power", state: "sleeping" }));
  expect(first.closed).toBe(true);
  expect(Source.made.filter((source) => source.url.startsWith("/api/places/")).length).toBe(1);
  await act(async () => { window.dispatchEvent(new Event("pointerdown")); });
  expect(placed()).not.toBe(first);
  expect(store.state.error ?? null).toBeNull();
});

it("a click overtaken by the person choosing something else lands nowhere", async () => {
  let release!: (value: { ok: boolean }) => void;
  window.ogb = { placesTogether: { openInPlace: () => new Promise((done) => { release = done; }), open: vi.fn(async () => true) } } as never;
  let opened: Promise<string> | undefined;
  await act(async () => { opened = openPlaceBot("scout", store.dispatch); });
  await act(async () => store.dispatch({ type: "select", id: "git" }));
  await act(async () => { release({ ok: true }); });
  expect(await opened).toBe("overtaken");
  expect(store.state.selectedId).toBe("git");
  expect(bots()).toEqual(["ledger", "git"]);
});

function pendingPlaceChoices() {
  const lookup = Promise.withResolvers<Response>();
  const ready = Promise.withResolvers<{ ok: boolean }>();
  const onSettled = vi.fn(), open = vi.fn(async () => true);
  const original = fetch;
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.startsWith("/api/bots/cloud%3Ascout?") ? lookup.promise : original(path, init));
  window.ogb = { placesTogether: { openInPlace: () => ready.promise, open } } as never;
  const recover = () => store.dispatch({ type: "openCreatedWorkBot", threadId: "cloud:origin",
    id: scout.id, signal: new AbortController().signal, onSettled });
  const sidebar = () => openPlaceBot("scout", store.dispatch, SERVER);
  return { recover, sidebar, lookup, ready, onSettled, open };
}

it.each(["success", "expired", "error"])("keeps a later sidebar click while the earlier recovered lookup finishes first (%s)", async reply => {
  const { recover, sidebar, lookup, ready, onSettled, open } = pendingPlaceChoices();
  let picked!: Promise<string>;
  await act(async () => { recover(); picked = sidebar(); });
  await act(async () => {
    if (reply === "error") lookup.reject(new Error("offline"));
    else lookup.resolve(reply === "expired" ? Response.json({ code: "place_signin" }, { status: 502 }) : Response.json({ bot: scout }));
  });
  await settle();
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false, "overtaken");
  expect(placed()).toBeUndefined();
  expect(bots()).not.toContain(scout.id);
  expect(asked).not.toContain("/api/bots/cloud%3Ascout/read");
  await act(async () => { ready.resolve({ ok: true }); expect(await picked).toBe("here"); });
  expect(store.state.selectedId).toBe(onServer.id);
  expect(open).not.toHaveBeenCalled();
});

it.each([true, false])("keeps a later recovered click when the earlier sidebar bridge answers first (ready=%s)", async ok => {
  const { recover, sidebar, lookup, ready, onSettled, open } = pendingPlaceChoices();
  let picked!: Promise<string>;
  await act(async () => { picked = sidebar(); recover(); });
  await act(async () => { ready.resolve({ ok }); expect(await picked).toBe("overtaken"); });
  expect(asked.some(path => path.includes(`/api/bots/${SERVER}%3Ascout`))).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(bots()).not.toContain(onServer.id);
  await act(async () => lookup.resolve(Response.json({ bot: scout })));
  await settle();
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
  expect(store.state.selectedId).toBe(scout.id);
  expect(placed()?.url).toContain("bot=cloud%3Ascout");
});

it.each(["pending", "switched"])("does not override the same bot's newer conversation while a sidebar lookup is %s", async state => {
  await act(async () => store.dispatch({ type: "select", id: ledger.id }));
  const original = fetch, task = Promise.withResolvers<Response>(), lookup = Promise.withResolvers<Response>();
  const second = { ...ledger, threadId: "l2", tasks: [...ledger.tasks, { threadId: "l2", title: "Delivery", createdAt: 2 }] };
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    if (path.startsWith("/api/bots/ledger/tasks/l2")) return task.promise;
    if (path.startsWith("/api/bots/cloud%3Ascout?")) return lookup.promise;
    return original(path, init);
  });
  let selected!: Promise<string>;
  await act(async () => { selected = openPlaceBot("scout", store.dispatch); });
  await act(async () => store.dispatch({ type: "switchTask", botId: ledger.id, threadId: second.threadId }));
  if (state === "switched") await act(async () => task.resolve(Response.json({ bot: second })));
  const current = store.state.bots.find(bot => bot.id === ledger.id)!;
  expect(current.switchingTo ?? current.threadId).toBe(second.threadId);
  await act(async () => { lookup.resolve(Response.json({ bot: scout })); await selected; });
  if (state === "pending") await act(async () => task.resolve(Response.json({ bot: second })));
  expect(await selected).toBe("overtaken");
  expect(store.state.selectedId).toBe(ledger.id);
  expect(store.state.bots.find(bot => bot.id === ledger.id)?.threadId).toBe(second.threadId);
  expect(placed()).toBeUndefined();
  expect(window.ogb!.placesTogether!.open).not.toHaveBeenCalled();
});

it("replaces a rejected own-server session after the proxy has already discarded it", async () => {
  const original = fetch, onSettled = vi.fn();
  let session: "missing" | "rejected" | "new" = "missing";
  const openInPlace = vi.fn(async (id: string, fresh: boolean, place: string) => {
    if (id !== "scout" || place !== SERVER) return { ok: false };
    session = fresh ? "new" : "rejected";
    return { ok: true };
  });
  window.ogb = { placesTogether: { openInPlace, open: vi.fn() } } as never;
  const lookup = vi.fn(async () => {
    if (session === "missing") return Response.json({ code: "place_unsupported" }, { status: 404 });
    if (session === "rejected") return Response.json({ code: "place_signin" }, { status: 502 });
    return Response.json({ bot: onServer });
  });
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.startsWith(`/api/bots/${SERVER}%3Ascout?`) ? lookup() : original(path, init));
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: `${SERVER}:origin`, id: onServer.id,
    signal: new AbortController().signal, onSettled }));
  await settle();
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
  expect(openInPlace).toHaveBeenCalledExactlyOnceWith("scout", true, SERVER);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(store.state.selectedId).toBe(onServer.id);
});

it.each([
  ["cloud", 502, "place_signin", true], [SERVER, 502, "place_signin", true],
  ["cloud", 503, "place_closed", false], [SERVER, 503, "place_closed", false],
  [SERVER, 404, "place_unsupported", true],
] as const)("renews the exact %s session once for %i %s with fresh=%s", async (place, status, code, fresh) => {
  const id = `${place}:scout`;
  const original = fetch;
  const openInPlace = vi.fn(async () => ({ ok: true })), open = vi.fn(), onSettled = vi.fn();
  window.ogb = { placesTogether: { openInPlace, open } } as never;
  const lookup = vi.fn().mockResolvedValueOnce(Response.json({ code }, { status }))
    .mockResolvedValueOnce(Response.json({ bot: place === "cloud" ? scout : onServer }));
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.startsWith(`/api/bots/${encodeURIComponent(id)}?`) ? lookup() : original(path, init));
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: `${place}:origin`, id,
    signal: new AbortController().signal, onSettled }));
  await settle();
  expect(openInPlace.mock.calls).toEqual([place === "cloud" ? ["scout", fresh] : ["scout", fresh, place]]);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
  expect(store.state.selectedId).toBe(id);
  expect(open).not.toHaveBeenCalled();
});

it("renews through the listed source when the work bot is newer than the Place roster", async () => {
  await act(async () => { await openPlaceBot("scout", store.dispatch); });
  await settle();
  const original = fetch;
  const openInPlace = vi.fn(async (botId: string) => ({ ok: botId === "scout" }));
  const onSettled = vi.fn();
  window.ogb = { placesTogether: { openInPlace } } as never;
  const target = { ...scout, id: "cloud:atlas", threadId: "cloud:next", tasks: [], messages: [] };
  const lookup = vi.fn().mockResolvedValueOnce(Response.json({ code: "place_signin" }, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ bot: target }));
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.startsWith("/api/bots/cloud%3Aatlas?") ? lookup() : original(path, init));
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: scout.threadId, id: target.id,
    signal: new AbortController().signal, onSettled }));
  await settle();
  expect(openInPlace).toHaveBeenCalledExactlyOnceWith("scout", true);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
  expect(store.state.selectedId).toBe(target.id);
  expect(bots()).not.toContain(scout.id);
});

it("does not open a recovered bot if the source was removed before the lookup finished", async () => {
  await act(async () => { await openPlaceBot("scout", store.dispatch); });
  await settle();
  const original = fetch, pending = Promise.withResolvers<Response>(), onSettled = vi.fn();
  const target = { ...scout, id: "cloud:atlas", threadId: "cloud:next", tasks: [], messages: [] };
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.startsWith("/api/bots/cloud%3Aatlas?") ? pending.promise : original(path, init));
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: scout.threadId, id: target.id,
    targetThreadId: target.threadId, signal: new AbortController().signal, onSettled }));
  await act(async () => closePlaceBot(scout.id));
  expect(bots()).not.toContain(scout.id);
  await act(async () => pending.resolve(Response.json({ bot: target })));
  await settle();
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false, "overtaken");
  expect(bots()).not.toContain(target.id);
  expect(asked).not.toContain("/api/bots/cloud%3Aatlas/read");
});

it.each(["cancelled", "overtaken", "refused"])("stops after a %s session renewal without a second read or native fallback", async cause => {
  const ready = Promise.withResolvers<{ ok: boolean }>();
  const controller = new AbortController(), onSettled = vi.fn(), open = vi.fn();
  const openInPlace = vi.fn(() => ready.promise);
  window.ogb = { placesTogether: { openInPlace, open } } as never;
  const original = fetch;
  const lookup = vi.fn(async () => Response.json({ code: "place_closed" }, { status: 503 }));
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.startsWith("/api/bots/cloud%3Ascout?") ? lookup() : original(path, init));
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: "cloud:origin", id: scout.id,
    signal: controller.signal, onSettled }));
  await settle();
  expect(openInPlace).toHaveBeenCalledExactlyOnceWith("scout", false);
  await act(async () => {
    if (cause === "cancelled") controller.abort();
    if (cause === "overtaken") store.dispatch({ type: "select", id: "git" });
    ready.resolve({ ok: cause !== "refused" });
  });
  await settle();
  if (cause === "overtaken") expect(onSettled).toHaveBeenCalledExactlyOnceWith(false, "overtaken");
  else expect(onSettled).toHaveBeenCalledExactlyOnceWith(false);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  expect(placed()).toBeUndefined();
});

it.each([
  [403, "place_signin", 0], [409, "place_closed", 0], [502, "unknown", 0], [503, "place_signin", 0], [502, "place_signin", 1],
  [404, "place_unsupported", 0], [404, "unknown", 0], [503, "place_closed", 1],
] as const)("limits recovery for %i %s to %i session renewals", async (status, code, renewals) => {
  const original = fetch;
  const openInPlace = vi.fn(async () => ({ ok: true })), open = vi.fn(), onSettled = vi.fn();
  window.ogb = { placesTogether: { openInPlace, open } } as never;
  const lookup = vi.fn(async () => Response.json({ code }, { status }));
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.startsWith("/api/bots/cloud%3Ascout?") ? lookup() : original(path, init));
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: "cloud:origin", id: scout.id,
    signal: new AbortController().signal, onSettled }));
  await settle();
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false);
  expect(openInPlace).toHaveBeenCalledTimes(renewals);
  expect(lookup).toHaveBeenCalledTimes(1 + renewals);
  expect(open).not.toHaveBeenCalled();
  expect(placed()).toBeUndefined();
});

it.each([
  [{ code: "place_unsupported" }, 1], [{ error: "no such bot" }, 0], [{ code: "unknown" }, 0],
] as const)("limits retries when a server answers 404 %j", async (body, retries) => {
  const original = fetch, onSettled = vi.fn(), open = vi.fn();
  const openInPlace = vi.fn(async () => ({ ok: true }));
  window.ogb = { placesTogether: { openInPlace, open } } as never;
  const lookup = vi.fn(async () => Response.json(body, { status: 404 }));
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.startsWith(`/api/bots/${SERVER}%3Ascout?`) ? lookup() : original(path, init));
  const start = asked.length;
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: `${SERVER}:origin`, id: onServer.id,
    signal: new AbortController().signal, onSettled }));
  await settle();
  expect(lookup).toHaveBeenCalledTimes(1 + retries);
  expect(openInPlace.mock.calls).toEqual(retries ? [["scout", true, SERVER]] : []);
  expect(asked.slice(start).some(path => path.startsWith("/api/bots?"))).toBe(false);
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false);
  expect(open).not.toHaveBeenCalled();
});

it.each(["cloud", SERVER])("opens a recovered %s bot with its validated snapshot before the sidebar lists it", async (place) => {
  const openInPlace = vi.fn(async () => ({ ok: false }));
  const open = vi.fn(async () => false);
  window.ogb = { placesTogether: { openInPlace, open } } as never;
  const id = `${place}:scout`;
  const onSettled = vi.fn();
  expect(bots()).not.toContain(id);
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: `${place}:origin`, id, signal: new AbortController().signal, onSettled }));
  await settle();
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
  expect(store.state.selectedId).toBe(id);
  expect(store.state.bots.find(bot => bot.id === id)?.threadId).toBe(`${place}:t1`);
  expect(Source.made.some(source => source.url === `/api/places/${place}/events?bot=${encodeURIComponent(id)}`)).toBe(true);
  expect(asked.some(path => path.startsWith(`/api/bots/${encodeURIComponent(id)}?messages=`))).toBe(true);
  expect(asked.some(path => path.endsWith("/respond"))).toBe(false);
  expect(openInPlace).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it.each(["wrong-place", "hidden", "wrong-thread", "unreadable", "cancelled", "overtaken"])(
  "rejects a %s recovered bot without changing selection or starting a stream", async cause => {
    const controller = new AbortController();
    const onSettled = vi.fn();
    const original = fetch;
    const bot = cause === "hidden" ? { ...scout, hidden: true } : cause === "wrong-thread" ? { ...scout, threadId: "t1" } : scout;
    const lookup = vi.fn(async () => new Response(JSON.stringify({ bot }), {
      status: cause === "unreadable" ? 403 : 200, headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", (path: string, init?: RequestInit) => path.startsWith("/api/bots/cloud%3Ascout?") ? lookup() : original(path, init));
    await act(async () => {
      store.dispatch({ type: "openCreatedWorkBot", threadId: cause === "wrong-place" ? `${SERVER}:origin` : "cloud:origin",
        id: scout.id, signal: controller.signal, onSettled });
      if (cause === "cancelled") controller.abort();
      if (cause === "overtaken") store.dispatch({ type: "select", id: "git" });
    });
    await settle();
    if (cause === "overtaken") expect(onSettled).toHaveBeenCalledExactlyOnceWith(false, "overtaken");
    else expect(onSettled).toHaveBeenCalledExactlyOnceWith(false);
    expect(lookup).toHaveBeenCalledTimes(cause === "wrong-place" ? 0 : 1);
    expect(bots()).not.toContain(scout.id);
    expect(placed()).toBeUndefined();
    expect(store.state.selectedId).not.toBe(scout.id);
    if (cause === "overtaken") expect(store.state.selectedId).toBe("git");
  },
);

async function exhaustInitialStream(waitAfter = 0, place = "cloud") {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => {
      for (const delay of [1_000, 2_000]) {
        const failed = placed(place);
        failed.onerror?.();
        await vi.advanceTimersByTimeAsync(delay);
        expect(placed(place)).not.toBe(failed);
      }
      placed(place).onerror?.();
      if (waitAfter) await vi.advanceTimersByTimeAsync(waitAfter);
    });
  } finally {
    vi.useRealTimers();
  }
}

it.each(["cloud", SERVER])("keeps the approved %s thread in place when the native bot row now points elsewhere", async place => {
  const bot = place === "cloud" ? scout : onServer;
  const openedThreads: string[] = [];
  let listedThread = bot.threadId;
  const onSettled = vi.fn(), open = vi.fn(async () => { openedThreads.push(listedThread); return true; });
  window.ogb = { placesTogether: { openInPlace: async () => ({ ok: true }), open } } as never;
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: `${place}:origin`, id: bot.id,
    targetThreadId: bot.threadId, signal: new AbortController().signal, onSettled }));
  await settle();
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);
  listedThread = `${place}:t2`;
  await exhaustInitialStream(5_000, place);
  expect(open).not.toHaveBeenCalled();
  expect(placed(place).closed).toBe(false);
  await act(async () => {
    placed(place).onopen?.();
    placed(place).say({ kind: "message", threadId: bot.threadId, message: { id: "m2", role: "bot", kind: "text", text: "Ready.", at: 2 } });
  });
  const selected = store.state.bots.find(row => row.id === store.state.selectedId);
  expect(selected?.threadId).toBe(bot.threadId);
  expect(selected?.messages.at(-1)?.id).toBe("m2");
  await openPlacedBotThere(bot.id);
  expect(openedThreads).toEqual([listedThread]);
  expect(open.mock.calls).toEqual([place === "cloud" ? ["scout"] : ["scout", place]]);
});

it.each(["refused", "rejected", "threw"])("keeps an unlisted work bot live when its native fallback is %s", async outcome => {
  const open = vi.fn(() => {
    if (outcome === "threw") throw new Error("no bridge");
    if (outcome === "rejected") return Promise.reject(new Error("not listed"));
    return Promise.resolve(false);
  });
  const openInPlace = vi.fn(async () => ({ ok: false }));
  window.ogb = { placesTogether: { openInPlace, open } } as never;
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: "cloud:origin", id: scout.id,
    signal: new AbortController().signal, onSettled: vi.fn() }));
  await settle();
  await exhaustInitialStream(5_000);
  expect(open).toHaveBeenCalledExactlyOnceWith("scout");
  expect(placed().closed).toBe(false);
  expect(placed().url).toContain("cloud%3Ascout");
  await act(async () => {
    placed().onopen?.();
    placed().say({ kind: "message", threadId: scout.threadId, message: { id: "m2", role: "bot", kind: "text", text: "Ready.", at: 2 } });
  });
  expect(store.state.bots.find(bot => bot.id === scout.id)?.messages.at(-1)?.id).toBe("m2");
});

it("restores the current stream without a second window when a newer sidebar fallback fails", async () => {
  await act(async () => { await openPlaceBot("scout", store.dispatch); });
  const ready = Promise.withResolvers<{ ok: boolean }>();
  const open = vi.fn(async () => false);
  window.ogb = { placesTogether: { openInPlace: () => ready.promise, open } } as never;
  let selected!: Promise<string>;
  await act(async () => { selected = openPlaceBot("scout", store.dispatch, SERVER); });
  await exhaustInitialStream();
  expect(open).not.toHaveBeenCalled();
  await act(async () => { ready.resolve({ ok: false }); expect(await selected).toBe("failed"); });
  await settle();
  expect(open).toHaveBeenCalledExactlyOnceWith("scout", SERVER);
  expect(store.state.selectedId).toBe(scout.id);
  expect(placed().closed).toBe(false);
});

it("defers a failed stream while Files is open and recovers only when returning to the chat", async () => {
  await act(async () => { await openPlaceBot("scout", store.dispatch); });
  await act(async () => store.dispatch({ type: "showFiles" }));
  await exhaustInitialStream();
  expect(store.state.activeView).toBe("files");
  expect(store.state.selectedId).toBe(scout.id);
  expect(window.ogb!.placesTogether!.open).not.toHaveBeenCalled();
  await act(async () => store.dispatch({ type: "showChat" }));
  expect(window.ogb!.placesTogether!.open).toHaveBeenCalledExactlyOnceWith("scout");
});

it("does not navigate away from Files when an earlier sidebar bridge fails", async () => {
  const { sidebar, ready, open } = pendingPlaceChoices();
  let picked!: Promise<string>;
  await act(async () => { picked = sidebar(); store.dispatch({ type: "showFiles" }); });
  await act(async () => { ready.resolve({ ok: false }); expect(await picked).toBe("overtaken"); });
  expect(store.state.activeView).toBe("files");
  expect(open).not.toHaveBeenCalled();
});

it.each([
  ["sidebar", "failed"], ["recovered", "failed"], ["sidebar", "pending"], ["recovered", "pending"],
  ["sidebar", "opened"], ["recovered", "opened"], ["sidebar", "left"],
] as const)("only recovers the visible %s stream after a second lookup (%s)", async (first, next) => {
  await act(async () => {
    if (first === "sidebar") await openPlaceBot("scout", store.dispatch);
    else store.dispatch({ type: "openCreatedWorkBot", threadId: "cloud:origin", id: scout.id,
      signal: new AbortController().signal, onSettled: vi.fn() });
  });
  await settle();
  expect(store.state.selectedId).toBe(scout.id);
  const original = fetch, open = window.ogb!.placesTogether!.open, onSettled = vi.fn();
  const lookup = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.startsWith(`/api/bots/${SERVER}%3Ascout?`) ? lookup.promise : original(path, init));
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: `${SERVER}:origin`, id: onServer.id,
    signal: new AbortController().signal, onSettled }));
  if (next !== "failed") {
    await exhaustInitialStream();
    expect(open).not.toHaveBeenCalled();
  }
  if (next === "left") await act(async () => store.dispatch({ type: "select", id: "ledger" }));
  await act(async () => lookup.resolve(next === "opened"
    ? Response.json({ bot: onServer }) : Response.json({ error: "no such bot" }, { status: 404 })));
  await settle();
  if (next === "failed") await exhaustInitialStream();
  if (next === "opened" || next === "left") {
    expect(store.state.selectedId).toBe(next === "opened" ? onServer.id : "ledger");
    expect(open).not.toHaveBeenCalled();
  } else {
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(false);
    expect(store.state.selectedId).toBe(scout.id);
    expect(open).toHaveBeenCalledExactlyOnceWith("scout");
  }
});

it("streams the new remote bot's reply after its first work snapshot", async () => {
  const original = fetch;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (!path.endsWith("/respond")) return original(path, init);
    const result = { state: "applied", bots: [{ id: "scout", action: "created", name: "Scout" }] };
    return new Response(JSON.stringify({ result, routingState: "dispatched" }), { headers: { "content-type": "application/json" } });
  });
  await act(async () => store.dispatch({ type: "decideRequest", threadId: "cloud:origin", requestId: "handoff", behavior: "allow", openCreatedBot: true }));
  await settle();
  expect(store.state.selectedId).toBe("cloud:scout");
  expect(placed()?.url).toContain("bot=cloud%3Ascout");
  const runtime = (event: Record<string, unknown>) => placed().say({ kind: "runtime", event: { eventId: event.type, provider: "claudeAgent", threadId: "cloud:t1", createdAt: "2026-11-27T10:00:00.000Z", turnId: "turn-1", ...event } });
  await act(async () => { runtime({ type: "turn.started" }); runtime({ type: "content.delta", streamKind: "assistant_text", delta: "A new reply" }); });
  expect(liveReplies("cloud:t1").map(item => item.text)).toEqual(["A new reply"]);
  expect(liveReplies("t1")).toEqual([]);
  await act(async () => store.dispatch({ type: "select", id: "ledger" }));
  await settle();
  expect(placed().closed).toBe(true);
});

it("a turn streams in place: each delta of the reply shows live under the conversation's place id, as this page's own do", async () => {
  await act(async () => { await openPlaceBot("scout", store.dispatch); });
  await settle();
  const runtime = (event: Record<string, unknown>) => placed().say({ kind: "runtime", event: { eventId: `e${Math.random()}`, provider: "claudeAgent", threadId: "cloud:t1", createdAt: "2026-11-27T10:00:00.000Z", turnId: "turn-1", ...event } });
  await act(async () => { runtime({ type: "turn.started" }); runtime({ type: "content.delta", streamKind: "assistant_text", delta: "Two of the four " }); });
  expect(liveReplies("cloud:t1").map((item) => item.text)).toEqual(["Two of the four "]);
  await act(async () => runtime({ type: "content.delta", streamKind: "assistant_text", delta: "have a balcony." }));
  expect(liveReplies("cloud:t1").map((item) => item.text)).toEqual(["Two of the four have a balcony."]);
  expect(liveReplies("t1")).toEqual([]);
});

it("a bot on a server of the person's own opens the same way under that server's key, apart from My Cloud's bot with the same id", async () => {
  const openInPlace = vi.fn(async () => ({ ok: true })), open = vi.fn(async () => true);
  window.ogb = { placesTogether: { openInPlace, open } } as never;
  let opened: string | undefined;
  await act(async () => { opened = await openPlaceBot("scout", store.dispatch, SERVER); });
  await settle();
  expect(opened).toBe("here");
  expect(openInPlace.mock.calls).toEqual([["scout", false, SERVER]]);
  expect(store.state.selectedId).toBe(`${SERVER}:scout`);
  expect(bots()).toContain(`${SERVER}:scout`);
  expect(bots()).not.toContain("cloud:scout");
  const stream = Source.made.filter((source) => source.url.startsWith(`/api/places/${SERVER}/events`)).at(-1)!;
  expect(stream.url).toBe(`/api/places/${SERVER}/events?bot=${SERVER}%3Ascout`);
  await act(async () => stream.say({ kind: "message", threadId: `${SERVER}:t1`, message: { id: "m2", role: "bot", kind: "text", text: "One more.", at: 2 } }, "s:9"));
  expect(store.state.bots.find((bot) => bot.id === `${SERVER}:scout`)!.messages.map((message) => message.id)).toEqual(["m1", "m2"]);
  // What stays on its own page opens that server's page at the bot, by its key.
  openPlacedBotThere(`${SERVER}:scout`);
  expect(open.mock.calls).toEqual([["scout", SERVER]]);
  openPlacedBotThere("cloud:scout");
  expect(open.mock.calls.at(-1)).toEqual(["scout"]);
  // Choosing another bot lets it go, its stream with it.
  await act(async () => store.dispatch({ type: "select", id: "ledger" }));
  await settle();
  expect(bots()).not.toContain(`${SERVER}:scout`);
  expect(stream.closed).toBe(true);
});

it("a server that can't open it here opens that server's own page at the bot", async () => {
  const open = vi.fn(async () => true);
  window.ogb = { placesTogether: { openInPlace: async () => ({ ok: false }), open } } as never;
  let opened: string | undefined;
  await act(async () => { opened = await openPlaceBot("scout", store.dispatch, SERVER); });
  expect(opened).toBe("there");
  expect(open.mock.calls).toEqual([["scout", SERVER]]);
  expect(bots()).not.toContain(`${SERVER}:scout`);
});

it("what stays on its own page names the server by the person's name for it, and My Cloud in its own words", async () => {
  function Watch() { usePlacesTogether(); return null; }
  window.ogb = { placesTogether: { state: async () => ({ v: 1, available: true, on: true, here: "computer", other: null,
    places: [{ key: SERVER, kind: "own-server", name: "Mac mini", environmentId: "e", state: "ready", lastSeenAt: 1, bots: [], sections: [], newBot: true }] }), onChanged: () => () => {} } } as never;
  const host = createRoot(document.createElement("div"));
  await act(async () => host.render(createElement(Watch)));
  await settle();
  expect(placedWords(`${SERVER}:scout`, "panel", "Scout")).toBe("Scout's settings, files, computer and everything else besides this conversation are on Mac mini's own page.");
  expect(placedWords(`${SERVER}:scout`, "files")).toBe("To send files to a bot on Mac mini, open it on Mac mini's page: its ⋯ menu in the list.");
  expect(placedWords(`${SERVER}:scout`, "openThere")).toBe("Open on Mac mini's page");
  expect(placedWords("cloud:scout", "openThere")).toBe("Open on My Cloud's page");
  // A server main does not list has no name here: My Cloud's words are never borrowed with another name in them.
  expect(placedWords("sdeadbeef:scout", "openThere")).toBe("Open on My Cloud's page");
  await act(async () => host.unmount());
  resetPlacesTogetherForTest();
});

it.each(["cloud", SERVER])("does not mark a different %s conversation read during handoff recovery", async place => {
  const onSettled = vi.fn();
  const id = `${place}:scout`;
  await act(async () => store.dispatch({ type: "openCreatedWorkBot", threadId: `${place}:origin`, id,
    targetThreadId: `${place}:planned`, signal: new AbortController().signal, onSettled }));
  await settle();
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false);
  expect(store.state.selectedId).not.toBe(id);
  expect(asked.some(path => path.startsWith(`/api/bots/${encodeURIComponent(id)}?`))).toBe(true);
  expect(asked).not.toContain(`/api/bots/${encodeURIComponent(id)}/read`);
  expect(bots()).not.toContain(id);
});
