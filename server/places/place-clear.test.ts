import { ServerResponse, type IncomingMessage } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createPlaceProxy, frameForBot, relayFrames } from "./place-proxy.ts";

const clear = (threadId: unknown) => ({ kind: "messages.cleared", threadId });

async function* events(...frames: object[]) {
  for (const [index, frame] of frames.entries()) yield { id: `s:${index}`, data: JSON.stringify(frame) };
}

describe("Place history clear", () => {
  it("refuses a non-owner, the clear mutation and a stream seeded with a different bot", async () => {
    const upstream = vi.fn(async () => Response.json({ bot: { id: "another", threadId: "other" } }));
    const proxy = createPlaceProxy({ fetch: upstream });
    proxy.setOwnerToken("fixture");
    proxy.setSession({ origin: "https://cloud.invalid", token: "unused" });
    const ask = async (path: string, owner: string, method = "GET") => {
      const url = new URL(path, "https://desktop.invalid");
      const req = { headers: { "x-openmausbot-desktop-owner": owner }, resume() {} } as unknown as IncomingMessage;
      const res = new ServerResponse(req);
      await proxy.route({ req, res, method, url, path: url.pathname, auth: { kind: "loopback", scopes: [] },
        json: (_, status) => { res.statusCode = status; }, readBody: vi.fn() });
      res.emit("close");
      return res.statusCode;
    };
    const stream = "/api/places/cloud/events?bot=cloud:scout";
    expect(await ask(stream, "other")).toBe(404);
    expect(await ask("/api/bots/cloud:scout/tasks/cloud:active/clear-messages", "fixture", "POST")).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
    expect(await ask(stream, "fixture")).toBe(502);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each(["cloud", "s0123abcd"] as const)("forwards only the selected bot's clears on %s, preserving event order and ids", async place => {
    const threads = new Set<string>();
    frameForBot({ kind: "bot", bot: { id: "scout", threadId: "active", mainThreadId: "main", tasks: [{ threadId: "task" }] } }, "scout", threads);
    frameForBot({ kind: "bot", bot: { id: "another", threadId: "other" } }, "scout", threads);
    const written: string[] = [];
    const next = { kind: "message", threadId: "active", message: { id: "after" } };
    await relayFrames(events(clear("other"), clear("active"), next, clear("main"), clear("task")), {
      bot: "scout", threads, signal: new AbortController().signal, write: async chunk => { written.push(chunk); return true; },
    }, place);
    const output = (index: number, frame: object) => `id: s:${index}\ndata: ${JSON.stringify(frame)}\n\n`;
    expect(written).toEqual([
      output(1, clear(`${place}:active`)),
      output(2, { ...next, threadId: `${place}:active` }),
      output(3, clear(`${place}:main`)),
      output(4, clear(`${place}:task`)),
    ]);
  });

  it("rejects conflicting bot ids, unknown threads and ids already scoped to a place", () => {
    const threads = new Set(["known", "cloud:known", "s0123abcd:known", ""]);
    for (const id of ["unknown", "cloud:known", "s0123abcd:known", "", null, 1]) {
      expect(frameForBot(clear(id), "scout", threads)).toBeNull();
    }
    expect(frameForBot({ ...clear("known"), botId: "another" }, "scout", threads)).toBeNull();
    expect(frameForBot({ ...clear("known"), botId: "scout", text: "discard" }, "scout", threads)).toEqual(clear("known"));
  });

  it("drops a clear queued when the session ends", async () => {
    const stop = new AbortController();
    const written: string[] = [];
    await relayFrames(events({ kind: "ping" }, clear("active")), {
      bot: "scout", threads: new Set(["active"]), signal: stop.signal,
      write: async chunk => { written.push(chunk); stop.abort(); return true; },
    });
    expect(written).toEqual(['id: s:0\ndata: {"kind":"ping"}\n\n']);
  });
});
