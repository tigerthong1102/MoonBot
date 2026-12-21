import { afterEach, expect, it, vi } from "vitest";
import { createOutbox } from "../cloudflare/control-plane/inbox/public/inbox-outbox.js";
import { postPayload, transferStore } from "../cloudflare/control-plane/inbox/public/inbox-transfers.js";
import { uploadFile } from "../cloudflare/control-plane/inbox/public/inbox-upload.js";

afterEach(() => vi.unstubAllGlobals());

it("binds a caption to the original provider notice without granting consent to another sender", () => {
  const text = { nonce: crypto.randomUUID(), body: "When is the demo?", kind: "text" };
  const approved = { ...text, generatedNotice: crypto.randomUUID() };
  expect(postPayload({ ...approved, restored: true, transfer: {}, state: "waiting" })).toEqual(approved);
  expect(postPayload(text)).toEqual(text);
  const sender = { bot: crypto.randomUUID(), afterSeq: 5 };
  expect(postPayload({ ...approved, sender })).toEqual({ ...text, ...sender });
});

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
  expect(calls[0].signal.aborted).toBe(true);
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
  expect(progress.mock.calls.flat()).toEqual([53,80,100]);
});

it("releases uploaded files when the sender has switched conversations", async () => {
  const release = vi.fn();
  const box = createOutbox({ deliver: async () => {}, visible: () => false, changed: vi.fn(), refresh: vi.fn(), release });
  box.enqueue("background", 0, [{nonce:"photo"}]);
  await Promise.resolve();
  expect(release).toHaveBeenCalledOnce();
  expect(box.entries("background")).toEqual([]);
});

it("lets new texts pass an upload while keeping texts and the attachment batch in order", async () => {
  const { box, calls, send, states } = fixture();
  box.enqueue("a", 3, [{nonce:"photo", file:{}}, {nonce:"doc", file:{}}, {nonce:"caption"}]);
  send("a", "first");
  send("a", "second");
  box.enqueue("a", 3, [{nonce:"later", file:{}}]);
  const sent = () => calls.map(call => call.item.nonce);
  expect(sent()).toEqual(["photo","first"]);
  calls[1].resolve();
  await Promise.resolve();
  expect(sent()).toEqual(["photo","first","second"]);
  calls[2].resolve();
  await Promise.resolve();
  box.reconcile("a", [], box.confirmed("a"));
  expect(states("a")).toEqual([["photo","sending"],["doc","waiting"],["caption","waiting"],["later","waiting"]]);
  calls[0].resolve();
  await Promise.resolve();
  calls[3].resolve();
  await Promise.resolve();
  calls[4].resolve();
  await Promise.resolve();
  expect(sent()).toEqual(["photo","first","second","doc","caption","later"]);
});

it("aborts both requests and discards an unsent caption on account change", async () => {
  const { box, calls, send, states, release, refresh } = fixture();
  box.enqueue("a", 3, [{nonce:"photo", file:{}}, {nonce:"caption"}]);
  send("a", "next");
  expect(calls).toHaveLength(2);
  box.retain([]);
  for (const call of calls) {
    expect(call.signal.aborted).toBe(true);
    call.resolve();
  }
  await Promise.resolve();
  expect(states("a")).toEqual([]);
  expect(calls).toHaveLength(2);
  expect(release).toHaveBeenCalledTimes(3);
  expect(refresh).not.toHaveBeenCalled();
});

it("sends one raw batch directly without a multipart handshake", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ok:true}));
  vi.stubGlobal("fetch", fetch);
  const file = new File([new Uint8Array(3_000_000)], "photo.jpg");
  const me = {filePartBytes:750_000, fileRawBatchParts:4};
  await uploadFile("room", {file, nonce:"id"}, me, new AbortController().signal, vi.fn());
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith("/api/rooms/room/files/id", expect.objectContaining({body:file}));
});

it("uses ordered checksums, reuses them on retry and sends only the missing tail", async () => {
  const manifests = [];
  const fetch = vi.fn(async (url, options) => {
    if (url.endsWith("/start")) {
      manifests.push(JSON.parse(options.body));
      return Response.json({received:manifests.length === 1 ? [] : [0,1,2,3]});
    }
    if (url.endsWith("/4") && manifests.length === 1) return Response.json({error:"busy"},{status:429});
    return Response.json({ok:true});
  });
  vi.stubGlobal("fetch", fetch);
  const file = new File(["abcdefghijklmnopq"], "doc.pdf");
  const item = {file, nonce:"stable"};
  const run = () => uploadFile("room", item, {filePartBytes:4, fileRawBatchParts:4}, new AbortController().signal, vi.fn());
  await expect(run()).rejects.toThrow("busy");
  const manifest = item.manifest;
  await run();
  expect(item.manifest).toBe(manifest);
  expect(manifests[1]).toEqual(manifests[0]);
  const hashes = [];
  for (const part of ["abcd","efgh","ijkl","mnop","q"]) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(part));
    hashes.push(Buffer.from(bytes).toString("hex"));
  }
  expect(manifests[1]).toEqual({size:17, hashes});
  expect(fetch.mock.calls.slice(-3).map(([url]) => url.split("/").at(-1))).toEqual(["start","4","complete"]);
});

it("stops retries after a server echo and releases the caption without waiting for backoff", async () => {
  const fetch = vi.fn(async () => { throw new TypeError("network"); });
  vi.stubGlobal("fetch", fetch);
  const caption = vi.fn();
  const box = createOutbox({
    changed: vi.fn(), refresh: vi.fn(), release: vi.fn(),
    deliver: (room, item, signal) => item.file ? uploadFile(room, item, {}, signal, vi.fn()) : caption(),
  });
  box.enqueue("room", 0, [{file:new File(["hello"],"note.txt"),nonce:"file"}, {body:"caption",nonce:"text"}]);
  await Promise.resolve();
  box.reconcile("room", [{clientNonce:"file"}], new Set());
  await vi.waitFor(() => expect(caption).toHaveBeenCalledOnce(), {timeout:350});
  expect(fetch).toHaveBeenCalledOnce();
});

it("reuses a restored manifest and finishes on the final verified response", async () => {
  const fetch = vi.fn(async (url, options) => {
    expect(options.headers["x-inbox-sender"]).toBe("author");
    if (url.endsWith("/start")) return Response.json({received:[0,1,2,3]});
    expect(options.headers["x-inbox-publish"]).toBe("1");
    return Response.json({ok:true}, {headers:{"x-inbox-published":"1"}});
  });
  vi.stubGlobal("fetch", fetch);
  const file = new File(["abcdefghijklmnopq"], "doc.pdf");
  const manifest = {partSize:4, json:JSON.stringify({size:17, hashes:Array(5).fill("a".repeat(64))})};
  const item = {file, manifest, nonce:"stable", checkpoint:vi.fn(), progress:vi.fn()};
  const me = {filePartBytes:4, fileRawBatchParts:4, fileAutoPublish:true, id:"author"};
  await uploadFile("room", item, me, new AbortController().signal, vi.fn());
  expect(fetch.mock.calls.map(([url]) => url.split("/").at(-1))).toEqual(["start","4"]);
  expect(fetch.mock.calls[0][1].body).toBe(manifest.json);
  expect(await fetch.mock.calls[1][1].body.text()).toBe("q");
  expect(item.checkpoint).not.toHaveBeenCalled();
  expect(item.progress.mock.calls.flat()).toEqual([94,100]);
});

it("still finalizes when reopening after all bytes arrived without confirmation", async () => {
  const fetch = vi.fn(async url => url.endsWith("/start")
    ? Response.json({received:[0,1,2,3,4]}) : Response.json({ok:true}));
  vi.stubGlobal("fetch", fetch);
  const file = new File(["abcdefghijklmnopq"], "doc.pdf");
  const item = {file, nonce:"stable", checkpoint:vi.fn()};
  await uploadFile("room", item, {filePartBytes:4,fileRawBatchParts:4,fileAutoPublish:true}, new AbortController().signal, vi.fn());
  expect(fetch.mock.calls.map(([url]) => url.split("/").at(-1))).toEqual(["start","complete"]);
  expect(item.checkpoint).toHaveBeenCalledWith(item.manifest);
});

it("retries network failures on reconnect, while keeping refused uploads for manual review", async () => {
  const {box, calls, states} = fixture();
  box.enqueue("a", 0, [{nonce:"file",file:{},transfer:{}},{nonce:"caption",transfer:{}}]);
  calls[0].reject(new TypeError("offline"));
  await Promise.resolve();
  expect(states("a")).toEqual([["file","failed"],["caption","held"]]);
  box.resume();
  box.resume();
  expect(calls).toHaveLength(2);
  expect(calls[1].item.nonce).toBe("file");
  calls[1].reject(Error("attachment_blocked"));
  await Promise.resolve();
  box.resume();
  expect(calls).toHaveLength(2);
  expect(states("a")).toEqual([["file","failed"],["caption","held"]]);
});

it("warns when device storage is disabled, still sends in the open view and never saves a standalone draft", async () => {
  const warn = vi.fn(), deliver = vi.fn();
  const open = vi.fn(() => { throw Error("unavailable"); });
  vi.stubGlobal("indexedDB", {open});
  vi.stubGlobal("navigator", {});
  const store = transferStore({account:() => "owner", warn});
  const room = {id:"a", afterSeq:1};
  const text = [{nonce:"text",body:"hello"}];
  expect(store.stage(room, text)).toBe(text);
  expect(open).not.toHaveBeenCalled();
  const file = new File(["abc"], "test.pdf");
  const [item] = store.stage(room, [{nonce:"file", file}, {nonce:"caption", body:"details"}]);
  expect(await item.saved).toBe(false);
  expect(warn).toHaveBeenCalledOnce();
  await store.send(item, new AbortController().signal, deliver);
  expect(deliver).toHaveBeenCalledOnce();
});

it("releases previews and stops sending without deleting stored transfers when the session expires", async () => {
  const { box, calls, states, release, refresh } = fixture();
  const releasePreview = vi.fn();
  box.enqueue("team", 7, [
    { nonce: "file", file: new File(["report"], "report.pdf"), transfer: {} },
    { nonce: "caption", body: "Project report", transfer: {} },
  ]);
  box.retain([], releasePreview);
  expect(calls[0].signal.aborted).toBe(true);
  expect(states("team")).toEqual([]);
  expect(releasePreview).toHaveBeenCalledTimes(2);
  expect(release).not.toHaveBeenCalled();
  calls[0].resolve();
  await Promise.resolve();
  expect(calls).toHaveLength(1);
  expect(refresh).not.toHaveBeenCalled();
});
