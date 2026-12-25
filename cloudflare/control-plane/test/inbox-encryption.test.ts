import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/personal-inbox-worker";
import { packPart, sweepParts } from "../src/inbox-secure-media";
import { expect, test } from "vitest";
import { call, login, origin, testEnv, uuid } from "./fixtures/inbox-account";
import { generateDevice, openPart, seal, unseal, validFile } from "../inbox/private";
import type { Device } from "../src/inbox-envelope";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_INBOX_MEDIA: R2Bucket;
    }
  }
}

async function setup(kind: "direct" | "group" = "direct", encrypted = true) {
  const a = await login("a@example.test"),
    b = await login("b@example.test");
  const room = uuid(),
    route = "rooms/" + room;
  const input = kind === "group" ? { title: "Plans", invitees: [b.email] } : { email: b.email };
  expect((await call("rooms", a.cookie, { kind, id: room, encrypted, ...input })).status).toBe(200);
  expect((await call(route + "/accept", b.cookie, {})).status).toBe(200);
  const alice = await generateDevice(),
    bob = await generateDevice();
  const register = async (cookie: string, local: typeof alice) => {
    const res = await call(route + "/secure/keys", cookie, local.public);
    expect(res.status).toBe(200);
    return res.json<{ keys: Device[]; missing: string[] }>();
  };
  return { a, b, room, route, alice, bob, register };
}

test("only verified device keys can open the sealed message, the service stores no text or file name", async () => {
  const { a, b, room, route, alice, bob, register } = await setup();
  expect(alice.decrypt.extractable).toBe(false);
  expect(alice.sign.extractable).toBe(false);
  expect((await register(a.cookie, alice)).missing).toEqual([b.id]);
  const { keys, missing } = await register(b.cookie, bob);
  expect(keys.length).toBe(2);
  expect(missing).toEqual([]);
  const target = { room, author: a.id, nonce: uuid() },
    text = "An invitation to the observatory";
  const file = new File([new Uint8Array(530000).fill(42)], "coordinates.txt");
  const { packet, parts } = await seal(alice, keys, target, text, file);
  const data = { packet, nonce: target.nonce };
  const media = { INBOX_MEDIA: env.TEST_INBOX_MEDIA };
  const post = () => call(route + "/secure", a.cookie, data);
  expect((await post()).status).toBe(409);
  for (const [index, part] of parts.entries()) {
    const body = { index, packet: part, nonce: target.nonce };
    expect((await call(route + "/secure/part", a.cookie, body, { INBOX_SCAN_MODE: "required" })).status).toBe(415);
    expect((await call(route + "/secure/part", a.cookie, body, media)).status).toBe(200);
  }
  expect((await post()).status).toBe(200);
  expect((await post()).status).toBe(200);
  const { posts } = await (
    await call(route, b.cookie)
  ).json<{ posts: { seq: number; body: string; sealed: string }[] }>();
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toBe("");
  expect(await (await call("rooms", b.cookie)).json()).toMatchObject({
    rooms: [{ id: room, snippet: null, snippetKind: null }],
  });
  const row = await testEnv.DB.prepare("SELECT * FROM inbox_posts WHERE room=?").bind(room).first();
  expect(JSON.stringify(row)).not.toContain(text);
  expect(JSON.stringify(row)).not.toContain(file.name);
  const opened = await unseal(bob, b.id, keys, target, posts[0].sealed);
  expect(opened.body).toBe(text);
  expect(opened.attachment.name).toBe(file.name);
  expect((await unseal(alice, a.id, keys, target, packet)).body).toBe(text);
  await expect(unseal(bob, b.id, keys, { ...target, room: uuid() }, packet)).rejects.toThrow();
  await expect(unseal(await generateDevice(), b.id, keys, target, packet)).rejects.toThrow();
  const get = route + "/secure/part?index=0&post=" + posts[0].seq;
  expect((await env.TEST_INBOX_MEDIA.list()).objects.length).toBe(1);
  const first = await (await call(get, b.cookie, undefined, media)).json<{ packet: string }>();
  const bytes = await openPart(first.packet, target, 0, opened.attachment.key);
  expect(bytes.length).toBe(524288);
  expect(bytes.every((x) => x === 42)).toBe(true);
  await expect(openPart(first.packet, target, 1, opened.attachment.key)).rejects.toThrow();
  expect(
    (await call(route + "/moderate", a.cookie, { action: "deleteSelection", seqs: [posts[0].seq], everyone: true }))
      .status,
  ).toBe(200);
  expect((await call(get, b.cookie)).status).toBe(404);
  await sweepParts({ ...testEnv, ...media });
  expect((await env.TEST_INBOX_MEDIA.list()).objects).toHaveLength(0);
  expect(await testEnv.DB.prepare("SELECT count(*) AS n FROM inbox_sealed_parts").first("n")).toBe(0);
});

test("no plaintext or stale recipient set after the group owner upgrades or membership changes", async () => {
  const { a, b, room, route, alice, bob, register } = await setup("group", false);
  const plain = () => call(route + "/posts", a.cookie, { kind: "text", nonce: uuid(), body: "Before upgrade" });
  expect((await plain()).status).toBe(200);
  expect((await call(route + "/secure/enable", b.cookie, {})).status).toBe(409);
  expect((await call(route + "/secure/enable", a.cookie, {})).status).toBe(200);
  expect((await plain()).status).toBe(409);
  await register(a.cookie, alice);
  const { keys } = await register(b.cookie, bob);
  const target = { room, author: a.id, nonce: uuid() };
  const { packet } = await seal(alice, keys, target, "Private agenda");
  const submit = (cookie: string, nonce: string) => call(route + "/secure", cookie, { nonce, packet });
  expect((await submit(b.cookie, target.nonce)).status).toBe(409);
  expect((await submit(a.cookie, uuid())).status).toBe(409);
  expect((await call(route + "/leave", b.cookie, {})).status).toBe(200);
  expect((await submit(a.cookie, target.nonce)).status).toBe(409);
  expect((await call(route + "/secure/keys", b.cookie, bob.public)).status).toBe(404);
  expect((await register(a.cookie, alice)).keys).toHaveLength(1);
});

test("a protected @username request is visible before acceptance without a plaintext introduction", async () => {
  const a = await login("a@example.test"),
    b = await login("b@example.test");
  const room = uuid(),
    route = "rooms/" + room;
  expect(
    (await call("rooms", a.cookie, { kind: "contact", target: "@" + b.username, encrypted: true, id: room })).status,
  ).toBe(200);
  const list = await (
    await call("rooms", b.cookie)
  ).json<{ rooms: { id: string; encrypted: number; state: string }[] }>();
  expect(list.rooms[0]).toMatchObject({ id: room, encrypted: 1, state: "pending" });
  expect((await call(route + "/posts", a.cookie, { nonce: uuid(), kind: "text", body: "not sent" })).status).toBe(409);
  expect((await call(route + "/accept", b.cookie, {})).status).toBe(200);
  const alice = await generateDevice(),
    bob = await generateDevice();
  await call(route + "/secure/keys", a.cookie, alice.public);
  const { keys } = await (await call(route + "/secure/keys", b.cookie, bob.public)).json<{ keys: Device[] }>();
  const target = { nonce: uuid(), author: a.id, room };
  const file = new File(["planning itinerary"], "plans.txt");
  const { packet, parts } = await seal(alice, keys, target, "", file);
  const body = { nonce: target.nonce, index: 0, packet: parts[0] };
  for (let attempt = 0; attempt < 2; attempt++)
    expect((await call(route + "/secure/part", a.cookie, body)).status).toBe(200);
  const progress = async () => (await call(route + "/secure/progress?nonce=" + target.nonce, a.cookie)).json();
  expect(await progress()).toEqual({ uploaded: 1, sent: 0 });
  expect((await call(route + "/secure", a.cookie, { nonce: target.nonce, packet })).status).toBe(200);
  expect(await progress()).toEqual({ uploaded: 1, sent: 1 });
  const seq = await testEnv.DB.prepare("SELECT seq FROM inbox_posts WHERE room=?").bind(room).first("seq");
  const read = route + "/secure/part?index=0&post=" + seq;
  expect(await (await call(read, b.cookie)).json()).toEqual({ packet: parts[0] });
  expect((await call(read, (await login("c@example.test")).cookie)).status).toBe(404);
  await expect(seal(alice, keys, target, "", new File(["placeholder"], "report.exe.txt"))).rejects.toThrow();
  await expect(seal(alice, keys, target, "", new File(["<html>"], "report.txt"))).rejects.toThrow();
});

test("three verified group members share one encrypted payload and must reverify a new device", async () => {
  const { a, b, room, route, alice, bob, register } = await setup("group");
  const c = await login("c@example.test"),
    carol = await generateDevice();
  expect((await call(route + "/invite", a.cookie, { email: c.email })).status).toBe(200);
  expect((await call(route + "/accept", c.cookie, {})).status).toBe(200);
  await register(a.cookie, alice);
  await register(b.cookie, bob);
  const { keys } = await register(c.cookie, carol);
  expect(keys.length).toBe(3);
  const target = { room, author: c.id, nonce: uuid() };
  const { packet } = await seal(carol, keys, target, "One group, three independent devices");
  expect((await call(route + "/secure", c.cookie, { nonce: target.nonce, packet })).status).toBe(200);
  for (const [owner, device] of [
    [a.id, alice],
    [b.id, bob],
    [c.id, carol],
  ] as const) {
    expect((await unseal(device, owner, keys, target, packet)).body).toBe("One group, three independent devices");
  }
  const follow = { ...target, nonce: uuid() };
  const stale = await seal(carol, keys, follow, "Wait for verification");
  await register(b.cookie, await generateDevice());
  expect((await call(route + "/secure", c.cookie, { nonce: follow.nonce, packet: stale.packet })).status).toBe(409);
  expect(await testEnv.DB.prepare("SELECT count(*) AS n FROM inbox_posts WHERE room=?").bind(room).first("n")).toBe(1);
});

test("large transfers use binary object storage and reconcile holes before publishing", async () => {
  const { a, b, room, route, alice, bob, register } = await setup();
  await register(a.cookie, alice);
  const { keys } = await register(b.cookie, bob);
  const media = { INBOX_MEDIA: env.TEST_INBOX_MEDIA };
  const settings = await call(route + "/secure/keys", a.cookie, alice.public, media);
  expect(await settings.json()).toMatchObject({ objectFileBytes: 1_000_000_000 });
  expect(validFile("report.txt", 1_000_000_000)).toBe(true);
  expect(validFile("report.txt", 1_000_000_001)).toBe(false);
  const target = { room, author: a.id, nonce: uuid() };
  const file = new File([new Uint8Array(530000).fill(45)], "report.txt");
  const { parts, packet } = await seal(alice, keys, target, "binary", file);
  const upload = async (index: number, bucket = true) => {
    const ctx = createExecutionContext();
    const body = packPart(String(parts[index]));
    const req = new Request(origin + "/api/" + route + "/secure/part?nonce=" + target.nonce + "&index=" + index, {
      method: "POST", body, headers: { origin, cookie: a.cookie, "content-type": "application/octet-stream" },
    });
    const response = await worker.fetch(req, { ...testEnv, ...(bucket && media) }, ctx);
    await waitOnExecutionContext(ctx);
    return response.status;
  };
  expect(await upload(1, false)).toBe(404);
  expect(await upload(1)).toBe(200);
  const progress = await call(route + "/secure/progress?nonce=" + target.nonce, a.cookie);
  expect(await progress.json()).toEqual({ sent: 0, uploaded: 1, received: [1] });
  expect(await upload(0)).toBe(200);
  expect((await call(route + "/secure", a.cookie, { nonce: target.nonce, packet }, media)).status).toBe(200);
  const seq = await testEnv.DB.prepare("SELECT seq FROM inbox_posts WHERE room=?").bind(room).first("seq");
  const read = route + "/secure/part?post=" + seq + "&index=1&format=binary";
  const downloaded = await call(read, b.cookie, undefined, media);
  expect(downloaded.headers.get("content-type")).toBe("application/octet-stream");
  const { attachment } = await unseal(bob, b.id, keys, target, packet);
  const data = await openPart(await downloaded.arrayBuffer(), target, 1, attachment.key);
  expect(data.length).toBe(530000 - 524288);
  expect(data.every(byte => byte === 45)).toBe(true);
});

test("forwards to a different verified roster without fetching or uploading the encrypted attachment again", async () => {
  const { a, b, room, route, alice, bob, register } = await setup();
  await register(a.cookie,alice);
  const {keys} = await register(b.cookie,bob);
  const target = {room, author:a.id, nonce:uuid()};
  const file = new File(["An original document"], "travel.txt");
  const original = await seal(alice,keys,target,"",file);
  const media = {INBOX_MEDIA:env.TEST_INBOX_MEDIA};
  expect((await call(route+"/secure/part",a.cookie,{nonce:target.nonce,index:0,packet:original.parts[0]},media)).ok).toBe(true);
  expect((await call(route+"/secure",a.cookie,{nonce:target.nonce,packet:original.packet})).ok).toBe(true);
  const {posts:[source]} = await (await call(route,b.cookie)).json<{posts:{seq:number;sealed:string}[]}>();
  const {attachment} = await unseal(bob,b.id,keys,target,source.sealed);

  const c = await login("c@example.test"), carol = await generateDevice();
  const dest = uuid(), path = "rooms/"+dest;
  await call("rooms",b.cookie,{id:dest,kind:"direct",encrypted:true,email:c.email});
  await call(path+"/accept",c.cookie,{});
  const next = await (await call(path+"/secure/keys",c.cookie,carol.public)).json<{keys:Device[]}>();
  const address = {room:dest, author:b.id, nonce:uuid()};
  const copy = await seal(bob,next.keys,address,"",undefined,undefined,{...attachment,delivery:target});
  expect(copy.parts).toHaveLength(0);
  const input = {nonce:address.nonce,packet:copy.packet,source:source.seq};
  expect(JSON.stringify(input)).not.toContain(attachment.key);
  expect(JSON.stringify(input)).not.toContain(file.name);
  expect((await call(path+"/secure",b.cookie,{...input,source:source.seq+99})).ok).toBe(false);
  expect((await call(path+"/secure",b.cookie,input)).status).toBe(200);
  expect((await call(path+"/secure",b.cookie,input)).status).toBe(200);
  expect(await testEnv.DB.prepare("SELECT count(*) AS n FROM inbox_sealed_parts").first("n")).toBe(1);
  const {posts:[forward]} = await (await call(path,c.cookie)).json<{posts:{seq:number;sealed:string}[]}>();
  const opened = await unseal(carol,c.id,next.keys,address,forward.sealed);
  expect(opened.attachment.name).toBe(file.name);
  const get = path+"/secure/part?index=0&post="+forward.seq;
  expect((await call(get,a.cookie,undefined,media)).status).toBe(404);
  const received = await (await call(get,c.cookie,undefined,media)).json<{packet:string}>();
  const bytes = await openPart(received.packet,opened.attachment.delivery,0,opened.attachment.key);
  expect(new TextDecoder().decode(bytes)).toBe(await file.text());
  await call(route+"/moderate",a.cookie,{action:"deleteSelection",seqs:[source.seq],everyone:true});
  expect((await call(get,c.cookie,undefined,media)).status).toBe(404);
  expect((await call(path+"/secure",b.cookie,input)).ok).toBe(false);
});
