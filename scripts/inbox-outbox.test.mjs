import { afterEach, expect, it, vi } from "vitest";
import { createOutbox } from "../cloudflare/control-plane/inbox/public/inbox-outbox.js";
import { uploadFile } from "../cloudflare/control-plane/inbox/public/inbox-upload.js";

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const calls = [];
  const changed = vi.fn(), release = vi.fn(), refresh = vi.fn();
  const box = createOutbox({
    changed, release, refresh,
    deliver: (room, item, signal) => new Promise((resolve, reject) => {
      calls.push({ room, item, signal, resolve, reject });
    }),
  });
  const send = (room, ...ids) => box.enqueue(room, 3, ids.map(nonce => ({ nonce, body:"same" })));
  const states = room => box.entries(room).map(item => [item.nonce, item.state]);
  return { box, calls, changed, release, refresh, send, states };
}

it("shows a batch immediately, orders sends per conversation and keeps duplicate filenames distinct", async () => {
  const { box, calls, changed, send, states, release } = fixture();
  send("a", "file-1", "file-2", "caption");
  send("a", "next");
  send("b", "other");
  expect(changed).toHaveBeenCalledWith("a", true);
  expect(states("a")).toEqual([["file-1", "sending"], ["file-2", "waiting"], ["caption", "waiting"], ["next", "waiting"]]);
  expect(calls.map(call => call.room)).toEqual(["a","b"]);
  const before = box.confirmed("a");
  calls[0].resolve();
  await Promise.resolve();
  box.reconcile("a", [], before);
  expect(states("a")[0]).toEqual(["file-1","sent"]);
  expect(calls[2].item.nonce).toBe("file-2");
  box.reconcile("a", [{ clientNonce:"file-1", body:"same" }], box.confirmed("a"));
  expect(release).toHaveBeenCalledOnce();
  expect(states("a")[0]).toEqual(["file-2","sending"]);
  expect(states("b")).toEqual([["other","sending"]]);
});

it("keeps an unsent caption with its file, retries only the remaining items and reuses the same nonce", async () => {
  const { box, calls, send, states } = fixture();
  send("a", "ok", "bad", "caption");
  calls[0].resolve();
  await Promise.resolve();
  calls[1].reject(Error("upload_unavailable"));
  await Promise.resolve();
  expect(states("a")).toEqual([["ok","sent"], ["bad","failed"], ["caption","held"]]);
  const failed = calls[1].item;
  box.resolve("a", failed, true);
  box.resolve("a", failed, true);
  expect(calls.map(call => call.item.nonce)).toEqual(["ok","bad","bad"]);
  calls[2].resolve();
  await Promise.resolve();
  expect(calls[3].item.nonce).toBe("caption");
  calls[3].resolve();
  await Promise.resolve();
  box.reconcile("a", [], box.confirmed("a"));
  expect(states("a")).toEqual([]);
});

it("handles an echo before the request returns, and a lost response before an echo", async () => {
  const { box, calls, send, states, release } = fixture();
  send("a", "early", "late", "caption");
  box.reconcile("a", [{ clientNonce:"early" }], new Set());
  calls[0].reject(Error("offline"));
  await Promise.resolve();
  calls[1].reject(Error("offline"));
  await Promise.resolve();
  expect(states("a")).toEqual([["late","failed"],["caption","held"]]);
  box.reconcile("a", [{ clientNonce:"late" }], new Set());
  expect(states("a")).toEqual([["caption","sending"]]);
  expect(release).toHaveBeenCalledTimes(2);
  expect(calls.map(call => call.item.nonce)).toEqual(["early","late","caption"]);
});

it("discards a failed batch without sending its caption or deleting a new draft", async () => {
  const { box, send, calls, states, release } = fixture();
  send("a", "file", "caption");
  send("a", "later");
  calls[0].reject(Error("offline"));
  await Promise.resolve();
  box.resolve("a", calls[0].item, false);
  expect(states("a")).toEqual([["later","sending"]]);
  expect(release).toHaveBeenCalledTimes(2);
  expect(calls).toHaveLength(2);
});

it("cancels outstanding work on sign-out and membership changes, including late completions", async () => {
  const { box, send, calls, states, release, refresh } = fixture();
  send("a", "file", "caption");
  send("b", "photo");
  box.retain([{id:"a",state:"active",afterSeq:4},{id:"b",state:"active",afterSeq:3}]);
  expect(calls[0].signal.aborted).toBe(true);
  expect(calls[1].signal.aborted).toBe(false);
  box.retain([]);
  expect(calls[1].signal.aborted).toBe(true);
  expect(release).toHaveBeenCalledTimes(3);
  send("a", "new");
  calls[0].resolve();
  calls[1].reject(Error("aborted"));
  await Promise.resolve();
  expect(refresh).not.toHaveBeenCalled();
  expect(states("a")).toEqual([["new","sending"]]);
  expect(calls).toHaveLength(3);
});

it("uses the original file and stable upload URL for a small PDF", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ok:true}));
  vi.stubGlobal("fetch", fetch);
  const file = new File(["content"], "Báo cáo.pdf");
  const signal = new AbortController().signal;
  await uploadFile("room", {file, nonce:"id"}, {fileGzip:true}, signal, vi.fn());
  expect(fetch).toHaveBeenCalledWith("/api/rooms/room/files/id", expect.objectContaining({
    signal, body:file, method:"POST", headers:expect.objectContaining({"x-inbox-name":encodeURIComponent(file.name)}),
  }));
});

it("uploads only missing parts and waits for publication, even at 100 percent", async () => {
  const progress = vi.fn();
  const fetch = vi.fn(async url => {
    if (url.endsWith("/start")) return Response.json({received:[0,2]});
    if (url.endsWith("/complete")) return Response.json({error:"upload_unavailable"}, {status:409});
    return Response.json({ok:true});
  });
  vi.stubGlobal("fetch", fetch);
  const file = new File(["abcdefghijklmno"], "doc.pdf");
  await expect(uploadFile("a", {file, nonce:"n", progress}, {filePartBytes:4, fileRawBatchParts:1}, new AbortController().signal, vi.fn()))
    .rejects.toThrow("upload_unavailable");
  expect(fetch.mock.calls.map(([url]) => url.split("/").at(-1))).toEqual(["start","1","3","complete"]);
  expect(progress.mock.calls.flat()).toEqual([50,75,100]);
});

it("releases uploaded files when the sender has switched conversations", async () => {
  const release = vi.fn();
  const box = createOutbox({ deliver: async () => {}, visible: () => false, changed: vi.fn(), refresh: vi.fn(), release });
  box.enqueue("background", 0, [{nonce:"photo"}]);
  await Promise.resolve();
  expect(release).toHaveBeenCalledOnce();
  expect(box.entries("background")).toEqual([]);
});
