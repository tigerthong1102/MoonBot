// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../cloudflare/control-plane/inbox/public/inbox-i18n.js", () => ({
  language: "en", languageNames: { en: "English" }, setLanguage: vi.fn(), t: key => key,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("opens Messages after a failed connection even if saving the language never finishes", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("Option", function Option(text, value) { return Object.assign(document.createElement("option"), { text, value }); });
  const page = readFileSync("cloudflare/control-plane/inbox/public/index.html", "utf8");
  document.body.innerHTML = page.split("<body>")[1].split("</body>")[0];
  expect(document.getElementById("startup-shell").getAttribute("aria-busy")).toBe("true");
  expect(document.querySelector("#startup-shell progress")).toBeNull();
  let profiles = 0;
  const firstRooms = Promise.withResolvers();
  const opened = Promise.withResolvers();
  let roster;
  const requests = [];
  vi.stubGlobal("fetch", async path => {
    requests.push(path);
    if (path === "/api/me") {
      if (++profiles <= 2) return new Response("Unavailable", { status: 503 });
      return Response.json({ id: "member", email: "member@example.test", maxFileBytes: 50000000 });
    }
    if (path === "/api/language") return new Promise(() => {});
    if (path === "/api/rooms") return roster ? Response.json({ rooms: roster }) : (await firstRooms.promise).clone();
    if (path === "/api/rooms?open=notes") return opened.promise;
    throw Error("Unexpected request " + path);
  });
  await import("../cloudflare/control-plane/inbox/public/inbox.js");
  await vi.advanceTimersByTimeAsync(450);
  const retry = document.getElementById("startup-retry");
  expect(retry.hidden).toBe(false);
  window.dispatchEvent(new Event("online"));
  retry.click();
  await vi.advanceTimersByTimeAsync(20);
  expect(profiles).toBe(3);
  expect(requests).toContain("/api/language");
  expect(requests).toContain("/api/rooms");
  expect(retry.hidden).toBe(true);
  expect(document.getElementById("inbox").hidden).toBe(false);
  const list = document.getElementById("rooms");
  expect(list.getAttribute("aria-busy")).toBe("true");
  expect(document.getElementById("startup-shell").hidden).toBe(true);
  expect(list.querySelector("progress")).toBeNull();
  expect(list.querySelector(".room-outlines").getAttribute("aria-hidden")).toBe("true");
  expect(list.textContent).not.toContain("personalInbox.noRooms");
  firstRooms.resolve(Response.json({ rooms: [] }));
  await vi.advanceTimersByTimeAsync(30);
  expect(list.getAttribute("aria-busy")).toBe("false");
  expect(list.querySelector(".room-outlines")).toBeNull();
  expect(list.textContent).toContain("personalInbox.noRooms");
  expect(document.getElementById("status").textContent).toBe("");

  roster = [{ id: "notes", kind: "group", state: "active", title: "Notes", afterSeq: 0 }];
  window.dispatchEvent(new Event("inbox-bots-changed"));
  await vi.advanceTimersByTimeAsync(30);
  list.querySelector('[data-room="notes"]').click();
  await vi.advanceTimersByTimeAsync(1);
  const heading = document.querySelector(".room-heading");
  expect(heading.hidden).toBe(false);
  expect(heading.inert).toBe(true);
  expect(document.getElementById("title").textContent).toBe("Notes");
  expect(document.getElementById("conversation").hidden).toBe(true);
  expect(document.getElementById("empty-room").hidden).toBe(true);
  expect(document.getElementById("privacy").hidden).toBe(true);
  document.querySelector("#room .list-back").click();
  expect(document.body.dataset.thread).toBeUndefined();
  opened.resolve(Response.json({ rooms: [], detail: null }));
  await vi.advanceTimersByTimeAsync(30);
  expect(heading.hidden).toBe(true);
  expect(list.querySelector('[data-room="notes"]')).toBeNull();
});
