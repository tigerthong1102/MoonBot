// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { inboxReads } from "../cloudflare/control-plane/inbox/public/inbox-reads.js";

vi.mock("../cloudflare/control-plane/inbox/public/inbox-i18n.js", () => ({
  language: "en", languageNames: { en: "English" }, setLanguage: vi.fn(), t: key => key,
}));

afterEach(() => {
  delete window.startupbotInboxCovered;
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps only the local reader's scoped positions across WebView reloads", () => {
  const reads = inboxReads("member");
  const room = { id: "news", state: "active", afterSeq: 2, lastSeq: 9, snippet: "Never store this" };
  expect(reads.header()).toBeNull();
  reads.retain([room]);
  const newer = { ...room, lastSeq: 207, unreadCount: 3 };
  expect(reads.count(newer)).toBe(3);
  expect(reads.count({ ...newer, unreadCount: undefined })).toBe(0);
  expect(reads.count({ ...newer, state: "pending" })).toBe(0);
  expect(reads.mark(newer)).toBe(true);
  expect(reads.mark(room)).toBe(false);
  expect(reads.count(newer)).toBe(0);
  const restored = inboxReads("member");
  expect(JSON.parse(restored.header())).toEqual({ "news:2": 207 });
  expect(inboxReads("other").header()).toBeNull();
  restored.retain([{ ...newer, afterSeq: 24 }]);
  expect(restored.header()).toBe("{}");
});

it("merges progress across simultaneous windows and keeps a stale roster from deleting a newer position", () => {
  const a = { id: "a", state: "active", afterSeq: 0, lastSeq: 1 };
  const b = { id: "b", state: "active", afterSeq: 7, lastSeq: 8 };
  const first = inboxReads("member"), second = inboxReads("member");
  first.retain([a, b]);
  second.retain([a, b]);
  expect(first.mark({ ...a, lastSeq: 30 })).toBe(true);
  expect(second.mark({ ...b, lastSeq: 40 })).toBe(true);
  expect(JSON.parse(first.header())).toEqual({ "a:0": 30, "b:7": 40 });
  expect(second.mark({ ...a, lastSeq: 21 })).toBe(false);
  expect(second.mark({ ...b, lastSeq: 60 })).toBe(true);
  first.retain([a]);
  expect(JSON.parse(first.header())).toEqual({ "a:0": 30 });
  expect(JSON.parse(inboxReads("member").header())).toEqual({ "a:0": 30, "b:7": 60 });
  expect(inboxReads("other").header()).toBeNull();
});

it("keeps the highest cursor when a second window writes between the first window's read and write", () => {
  const room = { id: "team", state: "active", afterSeq: 4, lastSeq: 5 };
  const first = inboxReads("member"), second = inboxReads("member");
  first.retain([room]);
  second.retain([room]);
  const store = localStorage;
  let paused = true;
  vi.stubGlobal("localStorage", new Proxy(store, {
    get(target, key) {
      if (key === "setItem") return (name, value) => {
        if (paused) {
          paused = false;
          second.mark({ ...room, lastSeq: 50 });
        }
        target.setItem(name, value);
      };
      return typeof target[key] === "function" ? target[key].bind(target) : target[key];
    },
  }));
  first.mark({ ...room, lastSeq: 14 });
  expect(paused).toBe(false);
  expect(JSON.parse(inboxReads("member").header())).toEqual({ "team:4": 50 });
  expect(first.count({ ...room, lastSeq: 14, unreadCount: 2 })).toBe(0);
  expect(JSON.parse(first.header())).toEqual({ "team:4": 50 });
  expect(Object.keys(store).filter(name => name.includes("team:4:"))).toHaveLength(1);
});

it("shows incoming counts and device times, keeping private text and unopened rooms out of reading progress", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("Option", function Option(text, value) { return Object.assign(document.createElement("option"), { text, value }); });
  let receive, request;
  vi.stubGlobal("startupbotInboxVoice", {
    onDictation: handler => { receive = handler; },
    dictate: vi.fn(async (action, id) => { if (action === "start") request = id; return true; }),
  });
  history.replaceState(null, "", "/?mobile=ios");
  const page = readFileSync("cloudflare/control-plane/inbox/public/index.html", "utf8");
  document.body.innerHTML = page.split("<body>")[1].split("</body>")[0];
  const sent = new Date(2025, 4, 1, 22, 34);
  const room = { id: "notes", kind: "group", state: "active", title: "Notes", afterSeq: 0, revision: 1,
    lastSeq: 3, lastAt: sent.getTime(), snippet: "Newest visible message" };
  const roster = [room, { ...room, id: "private", encrypted: 1, silenced: 1, snippet: "Never show this" }];
  const headers = [];
  const paths = [];
  const unexpected = [];
  const opening = Promise.withResolvers();
  const detailReady = Promise.withResolvers();
  const olderReady = Promise.withResolvers();
  const earlier = { seq: 2, author: "peer@example.test", created: Date.now() - 1000, body: "Earlier notes", kind: "text" };
  const oldest = { ...earlier, seq: 1, body: "First notes" };
  vi.stubGlobal("fetch", async (path, init) => {
    if (path === "/api/me") return Response.json({ id: "member", email: "member@example.test", maxFileBytes: 50000000 });
    if (path === "/api/language") return Response.json({});
    if (path === "/api/groups") return Response.json({ groups: [] });
    if (path === "/api/rooms/search") return Response.json({ hits: [earlier, oldest].map(post =>
      ({ room: room.id, seq: post.seq, created: post.created, snippet: post.body })) });
    if (path === "/api/rooms/notes?before=2") {
      await olderReady.promise;
      return Response.json({ posts: [oldest], more: false });
    }
    if (path === "/api/rooms?open=notes&latest=180&revision=1") return Response.json({ rooms: roster, unchanged: true });
    if (path === "/api/rooms" || path === "/api/rooms?open=notes") {
      paths.push(path);
      headers.push(init.headers["x-inbox-read"]);
      if (path === "/api/rooms?open=notes") {
        opening.resolve();
        await detailReady.promise;
      }
      return Response.json({ rooms: roster, detail: {
        group: {}, members: [], bots: [], requests: [], bans: [], more: true,
        posts: [earlier, { seq: room.lastSeq, author: "peer@example.test", created: sent.getTime(), body: room.snippet, kind: "text" }],
      } });
    }
    unexpected.push(path);
    throw Error("Unexpected request " + path);
  });
  await import("../cloudflare/control-plane/inbox/public/inbox.js");
  await vi.advanceTimersByTimeAsync(30);
  const row = id => document.querySelector('[data-room="' + id + '"]');
  expect(row("notes").querySelector(".room-unread")).toBeNull();
  expect(headers).toEqual([undefined]);
  Object.assign(room, { lastSeq: 180, unreadCount: 7 });
  Object.assign(roster[1], { lastSeq: 200, unreadCount: 2 });
  window.dispatchEvent(new Event("inbox-bots-changed"));
  await vi.advanceTimersByTimeAsync(30);
  expect(JSON.parse(headers.at(-1))).toEqual({ "notes:0": 3, "private:0": 3 });
  expect(row("notes").classList.contains("has-new-message")).toBe(true);
  expect(row("notes").querySelector(".room-unread").textContent).toBe("7");
  expect(row("notes").querySelector("svg")).toBeNull();
  expect(row("notes").querySelector("small").textContent).toBe(room.snippet);
  expect(row("notes").querySelector("time").textContent).toBe(new Intl.DateTimeFormat("en", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(sent));
  expect(row("private").textContent).not.toContain("Never show this");
  expect(row("private").querySelector(".room-unread").textContent).toBe("2");
  expect(row("private").querySelector("svg")).toBeNull();

  const historyView = document.getElementById("history");
  Object.defineProperties(historyView, { clientHeight: { value: 200 }, scrollHeight: { value: 800 } });
  const show = () => row("notes").click();
  show();
  await opening.promise;
  expect(document.body.dataset.thread).toBe("open");
  document.querySelector("#room .list-back").click();
  detailReady.resolve();
  await vi.advanceTimersByTimeAsync(30);
  expect(document.body.dataset.thread).toBeUndefined();
  expect(row("notes").querySelector(".room-unread").textContent).toBe("7");
  window.dispatchEvent(new Event("inbox-bots-changed"));
  await vi.advanceTimersByTimeAsync(30);
  expect(paths.slice(-2)).toEqual(["/api/rooms?open=notes", "/api/rooms"]);
  expect(row("notes").querySelector(".room-unread").textContent).toBe("7");
  const filter = document.getElementById("filter");
  filter.value = "notes";
  filter.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(350);
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function () {
    if (this.dataset.seq) historyView.scrollTop = 0;
  });
  document.querySelector('[data-match="2"]').click();
  await vi.advanceTimersByTimeAsync(30);
  expect(document.querySelector("#posts .found").dataset.seq).toBe("2");
  expect(historyView.scrollTop).toBe(0);
  expect(JSON.parse(inboxReads("member").header())["notes:0"]).toBe(3);
  document.querySelector("#room .list-back").click();
  document.querySelector('[data-match="1"]').click();
  await vi.advanceTimersByTimeAsync(30);
  historyView.scrollTop = 600;
  historyView.dispatchEvent(new Event("scroll"));
  expect(row("notes").querySelector(".room-unread").textContent).toBe("7");
  olderReady.resolve();
  await vi.advanceTimersByTimeAsync(30);
  scroll.mockRestore();
  expect(document.querySelector("#posts .found").dataset.seq).toBe("1");
  expect(historyView.scrollTop).toBe(0);
  expect(unexpected).toEqual([]);
  expect(JSON.parse(inboxReads("member").header())["notes:0"]).toBe(3);
  expect(row("notes").querySelector(".room-unread").textContent).toBe("7");
  expect(document.getElementById("status").textContent).toBe("");
  window.startupbotInboxCovered = true;
  window.dispatchEvent(new Event("startupbot-inbox-visibility"));
  historyView.scrollTop = 600;
  historyView.dispatchEvent(new Event("scroll"));
  expect(row("notes").querySelector(".room-unread").textContent).toBe("7");
  window.startupbotInboxCovered = false;
  window.dispatchEvent(new Event("startupbot-inbox-visibility"));
  expect(row("notes").querySelector(".room-unread")).toBeNull();
  expect(JSON.parse(inboxReads("member").header())).toEqual({ "notes:0": 180, "private:0": 3 });
  const draft = document.getElementById("draft");
  draft.value = "Private unsent text";
  document.getElementById("dictate-voice").click();
  expect(request).toBeTruthy();
  receive({id: request, text: "discard this partial"});
  expect(draft.value).toBe("Private unsent text discard this partial");
  window.startupbotInboxCovered = true;
  window.dispatchEvent(new Event("startupbot-inbox-visibility"));
  receive({id: request, text: "hidden transcript"});
  expect(draft.value).toBe("Private unsent text");
  window.startupbotInboxCovered = false;
  window.dispatchEvent(new Event("startupbot-inbox-visibility"));
  document.getElementById("dictate-voice").click();
  receive({id: request, text: "discard this partial"});
  expect(draft.value).toBe("Private unsent text discard this partial");
  document.querySelector("#room .list-back").click();
  receive({id: request, text: "late result"});
  expect(row("notes").querySelector("small").textContent).toBe(room.snippet);
  show();
  await vi.advanceTimersByTimeAsync(30);
  expect(draft.value).toBe("Private unsent text");
  for (const [code, error, copy] of [
    [503, "unavailable", "unavailable"], [429, "rate_limited", "rateLimit"],
    [0, "", "retry"], [404, "unavailable", "expiredLink"],
  ]) {
    vi.stubGlobal("fetch", async path => {
      if (path !== "/api/join/preview") throw new Error("unexpected request");
      if (!code) throw new TypeError("offline");
      return Response.json({ error }, { status: code });
    });
    history.replaceState(null, "", "/?mobile=ios#join=sample-" + code);
    window.dispatchEvent(new Event("hashchange"));
    await vi.advanceTimersByTimeAsync(30);
    expect(document.getElementById("status").textContent).toBe("personalInbox." + copy);
    expect(document.getElementById("join-prompt").hidden).toBe(true);
  }
  history.replaceState(null, "", "/?mobile=ios");
});
