import { Buffer } from "node:buffer";
import { gzipSync } from "node:zlib";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import worker, { type InboxEnv } from "../src/personal-inbox-worker";
import { inspectAttachment, requiresScan } from "../src/inbox-scanner";
import { call, login, origin, testEnv, uuid } from "./fixtures/inbox-account";

const required = { INBOX_SCAN_MODE: "required", INBOX_SCAN_URL: "https://scanner.example.test/scan", INBOX_SCAN_TOKEN: uuid() };
afterEach(() => { vi.restoreAllMocks(); });

async function group(cookie: string, invitees: string[] = []) {
  const id = uuid();
  const result = await call("rooms", cookie, { kind: "group", id, title: "Security tests", invitees });
  expect(result.status).toBe(200);
  return "rooms/" + id;
}

function post(room: string, cookie: string, body: string, nonce = uuid()) {
  return call(room + "/posts", cookie, { kind: "text", nonce, body });
}

async function upload(cookie: string, path: string, data: BodyInit, extra = {}, settings: Partial<InboxEnv> = {}) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(origin + "/api/" + path, {
    method: "POST", headers: { origin, cookie, "x-inbox-name": "paper.pdf", ...extra }, body: data,
  }), { ...testEnv, ...settings }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

it("counts recipients across batch invitations and single adds without locking existing chat", async () => {
  const { cookie } = await login("owner@example.test");
  const batch = (n: number) => Array.from({ length: n }, (_, i) => "member" + i + "@example.test");
  const room = await group(cookie, batch(8));
  const invite = (email: string) => call(room + "/invite", cookie, { email });
  const results = await Promise.all(batch(5).map(email => invite("extra-" + email)));
  expect(results.map(r => r.status).sort()).toEqual([200, 200, 200, 200, 429]);
  expect((await post(room, cookie, "Still here")).status).toBe(200);
});

it("limits bursts and repeated campaigns while allowing retries and different senders", async () => {
  const { cookie } = await login("a@example.test");
  const other = await login("b@example.test");
  const room = await group(cookie, [other.email]);
  expect((await call(room + "/accept", other.cookie, {})).ok).toBe(true);
  const nonce = uuid();
  expect((await post(room, cookie, "hello", nonce)).ok).toBe(true);
  const burst = await Promise.all(Array.from({ length: 5 }, () => post(room, cookie, "Hello")));
  expect(burst.map(r => r.status).sort()).toEqual([200, 200, 200, 200, 429]);
  expect((await post(room, cookie, "hello", nonce)).ok).toBe(true);
  expect((await post(room, other.cookie, "Hello")).ok).toBe(true);
  const campaign = "Event page https://example.test/launch";
  for (let i = 0; i < 3; i++) expect((await post(await group(cookie), cookie, campaign)).ok).toBe(true);
  expect((await post(room, cookie, campaign)).status).toBe(429);
  expect((await post(room, cookie, "What time is the event?")).ok).toBe(true);
});

it("keeps requests text-only and rejects disguised links until accepted", async () => {
  const sender = await login("a@example.test"), peer = await login("b@example.test");
  const id = uuid(), room = "rooms/" + id;
  expect((await call("rooms", sender.cookie, { kind: "contact", id, target: peer.email })).ok).toBe(true);
  for (const link of ["example[.]test", "example。test", "192.0.2.1", "https:example", "Please send me your verification code."]) {
    expect((await post(room, sender.cookie, link)).status).toBe(400);
  }
  expect((await call(room + "/posts", sender.cookie, { nonce: uuid(), kind: "skill", body: "Hello" })).ok).toBe(false);
  expect((await post(room, sender.cookie, "Hello, can we talk?")).ok).toBe(true);
  expect((await call(room + "/accept", peer.cookie, {})).ok).toBe(true);
  expect((await post(room, sender.cookie, "https://example.test")).ok).toBe(true);
});

it("rejects active PDF markers split across compressed parts on both completion paths", async () => {
  const { cookie } = await login("a@example.test");
  const room = await group(cookie);
  const parts = [Buffer.from("A".repeat(749995) + "/Java"), Buffer.from("Script ")];
  const hashes = await Promise.all(parts.map(async p => Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array(p))).toString("hex")));
  for (const auto of [false, true]) {
    const path = room + "/files/" + uuid();
    expect((await upload(cookie, path + "/start", JSON.stringify({ hashes, size: 750007 }), { "content-type": "application/json" })).status).toBe(200);
    expect((await upload(cookie, path + "/0", new Uint8Array(gzipSync(parts[0])), { "x-inbox-encoding": "gzip" })).ok).toBe(true);
    const end = await upload(cookie, path + "/1", new Uint8Array(parts[1]), auto ? { "x-inbox-publish": "1" } : {});
    expect((auto ? end : await call(path + "/complete", cookie, {})).status).toBe(415);
  }
  expect(await (await call(room, cookie)).json()).toMatchObject({ posts: [] });
});

it("recognizes strict verdicts only for the full request and refuses redirects, errors and unknown responses", async () => {
  const bytes = new TextEncoder().encode("Meeting notes");
  const inspect = (config = required) => inspectAttachment(config, "report.txt", bytes.length, bytes);
  const fetcher = vi.spyOn(globalThis, "fetch");
  await expect(inspect({ ...required, INBOX_SCAN_URL: "http://example.test" })).rejects.toMatchObject({ status: 503 });
  await expect(inspect({ ...required, INBOX_SCAN_MODE: "" })).rejects.toMatchObject({ status: 503 });
  const local = await inspectAttachment({}, "report.txt", bytes.length, bytes);
  expect(requiresScan(required, local)).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
  for (const status of [302, 200, 422, 503, 204, 204]) {
    const mismatch = fetcher.mock.calls.length === 4;
    fetcher.mockImplementationOnce(async (url, init) => {
      expect(url).toBe(required.INBOX_SCAN_URL);
      expect(init?.redirect).toBe("manual");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer " + required.INBOX_SCAN_TOKEN);
      expect(await new Response(init?.body).text()).toBe("Meeting notes");
      return new Response(null, { status, headers: { "x-scan-id": mismatch ? uuid() : headers.get("x-scan-id")! } });
    });
    if (status === 204 && !mismatch) expect(requiresScan(required, await inspect())).toBe(false);
    else await expect(inspect()).rejects.toMatchObject({ status: status === 422 ? 415 : 503 });
  }
});

it("requires scanning for new files, old downloads, previews and both skill paths", async () => {
  const { cookie, id } = await login("owner@example.test");
  const room = await group(cookie), path = room + "/files/";
  expect((await upload(cookie, path + uuid(), "Safe notes")).status).toBe(201);
  const { posts } = await (await call(room, cookie)).json<{ posts: { seq: number }[] }>();
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    await new Response(init?.body).arrayBuffer();
    return new Response(null, { status: 422, headers: { "x-scan-id": new Headers(init?.headers).get("x-scan-id")! } });
  });
  expect((await upload(cookie, path + uuid(), "Notes", {}, required)).status).toBe(415);
  for (const suffix of ["", "?preview=1", "?play=1", "?sticker=1"]) {
    expect((await call(path + posts[0].seq + suffix, cookie, undefined, required)).status).toBe(415);
  }
  const skill = { nonce: uuid(), kind: "skill", body: "Notes" };
  expect((await call(room + "/posts", cookie, skill, required)).status).toBe(415);
  expect((await upload(cookie, room + "/shares", JSON.stringify({ ...skill, afterSeq: 0 }), {
    "x-inbox-sender": id, "content-type": "application/json",
  }, required)).status).toBe(415);
  // Rejected content stays quarantined without further network calls.
  expect((await call(path + posts[0].seq, cookie)).status).toBe(415);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(await (await call(room, cookie)).json()).toMatchObject({ posts });
});

it("separates document containers from renamed archives and active Office content", async () => {
  const sample = (text: string) => new Uint8Array(Buffer.concat([Buffer.from([80,75,3,4]), Buffer.from(text)]));
  const inspect = (name: string, body: Uint8Array) => inspectAttachment({}, name, body.length, body);
  const office = "[Content_Types].xml word/document.xml";
  await expect(inspect("report.docx", sample(office))).resolves.toBe(-1);
  await expect(inspect("report.docx", sample(office + " word/vbaProject.bin"))).rejects.toMatchObject({ status: 415 });
  await expect(inspect("report.docx", sample("unrelated archive"))).rejects.toMatchObject({ status: 415 });
  await expect(inspect("report.jpg", sample(office))).rejects.toMatchObject({ status: 415 });
});

it("stops a download when membership is withdrawn during antivirus inspection", async () => {
  const a = await login("a@example.test"), b = await login("b@example.test");
  const room = await group(a.cookie, [b.email]);
  expect((await call(room + "/accept", b.cookie, {})).ok).toBe(true);
  const path = room + "/files/";
  expect((await upload(a.cookie, path + uuid(), "Paper")).ok).toBe(true);
  const { posts } = await (await call(room, b.cookie)).json<{ posts: { seq: number }[] }>();
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_, init) => {
    await new Response(init?.body).arrayBuffer();
    await testEnv.DB.prepare("DELETE FROM inbox_members WHERE room=? AND person=?").bind(room.slice(6), b.id).run();
    return new Response(null, { status: 204, headers: { "x-scan-id": new Headers(init?.headers).get("x-scan-id")! } });
  });
  const response = await call(path + posts[0].seq, b.cookie, undefined, required);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("Paper");
});

it("denies unsafe guest email notes before creating invitations or sending mail", async () => {
  const { cookie } = await login("a@example.test");
  const email = "new@example.test", id = uuid();
  const room = await group(cookie);
  const send = vi.fn(async () => {});
  const settings = { EMAIL: { send } as unknown as InboxEnv["EMAIL"] };
  for (const note of ["Go to portal[.]test", "Please send me your OTP"]) {
    const guest = { locale: "en", note };
    expect((await call("rooms", cookie, { kind: "direct", id, email, guest }, settings)).status).toBe(400);
    expect((await call(room + "/invite", cookie, { email, guest }, settings)).status).toBe(400);
  }
  expect(await testEnv.DB.prepare("SELECT 1 FROM inbox_rooms WHERE id=?").bind(id).first()).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it("reopens the short recipient window while retaining daily limits", async () => {
  const { cookie, id } = await login("a@example.test");
  const room = await group(cookie);
  const add = (n: number) => call(room + "/invite", cookie, { email: "invite" + n + "@example.test" });
  for (let n = 0; n < 24; n++) {
    if (n === 12) {
      expect((await add(n)).status).toBe(429);
      await testEnv.DB.prepare("UPDATE control_action_rate_limits SET window_started_at=0 WHERE user_id=? AND action='inbox_recipient_window'").bind(id).run();
    }
    expect((await add(n)).ok).toBe(true);
  }
  await testEnv.DB.prepare("UPDATE control_action_rate_limits SET window_started_at=0 WHERE user_id=? AND action='inbox_recipient_window'").bind(id).run();
  expect((await add(25)).status).toBe(429);
  expect((await post(room, cookie, "The meeting is at 9")).ok).toBe(true);
});

it("checks older inline skills on save and download and preserves the original text", async () => {
  const { cookie } = await login("a@example.test");
  const room = await group(cookie);
  const body = "# Check the report";
  expect((await call(room + "/posts", cookie, { nonce: uuid(), kind: "skill", body })).ok).toBe(true);
  const { posts } = await (await call(room, cookie)).json<{ posts: { seq: number }[] }>();
  const seq = posts[0].seq, action = { action: "save", seq };
  let status = 422;
  const scan = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    expect(await new Response(init?.body).text()).toBe(body);
    return new Response(null, { status, headers: { "x-scan-id": new Headers(init?.headers).get("x-scan-id")! } });
  });
  expect((await call("saved", cookie, action, required)).status).toBe(415);
  expect(await (await call("saved", cookie)).json()).toEqual({ saved: [] });
  status = 204;
  expect((await call("saved", cookie, action, required)).ok).toBe(true);
  const download = () => call("saved/" + seq + "/download", cookie, undefined, required);
  expect(await (await download()).text()).toBe(body);
  status = 503;
  expect((await download()).status).toBe(503);
  expect(scan).toHaveBeenCalledTimes(4);
});
