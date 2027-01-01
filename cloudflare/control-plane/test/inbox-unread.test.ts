import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import worker from "../src/personal-inbox-worker";
import { call, login, origin, testEnv, uuid } from "./fixtures/inbox-account";

it("counts incoming visible posts per membership, without returning unrelated history", async () => {
  const a = await login("a@example.test"), b = await login("b@example.test");
  const db = env.INBOX_DB, id = uuid(), other = uuid(), pending = uuid();
  for (const room of [id, other, pending]) {
    await db.prepare("INSERT INTO inbox_rooms(id,kind,title,owner,created) VALUES(?,'group','News',?,?)")
      .bind(room, a.id, Date.now()).run();
    if (room !== other) await db.prepare("INSERT INTO inbox_members(room,person,state) VALUES(?,?,?)")
      .bind(room, b.id, room === pending ? "pending" : "active").run();
  }
  async function post(room: string, author: string, body: string, expires: number | null = null) {
    const result = await db.prepare("INSERT INTO inbox_posts(room,author,nonce,kind,body,created,expires_at) VALUES(?,?,?,'text',?,?,?)")
      .bind(room, author, uuid(), body, Date.now(), expires).run();
    return result.meta.last_row_id;
  }
  const baseline = await post(id, a.id, "Earlier");
  const first = await post(id, a.id, "First");
  await post(other, a.id, "Other room");
  await post(pending, a.id, "Before joining");
  await post(id, a.id, "Expired", 1);
  const hidden = await post(id, a.id, "Hidden");
  await db.prepare("INSERT INTO inbox_hidden_posts(person,post) VALUES(?,?)").bind(b.id, hidden).run();
  await post(id, a.id, "Second");
  const newest = await post(id, b.id, "My reply");

  async function roster(header: string, path = "rooms") {
    const ctx = createExecutionContext();
    const req = new Request(origin + "/api/" + path, {
      headers: { cookie: b.cookie, origin, "x-inbox-sender": b.id, "x-inbox-read": header },
    });
    const response = await worker.fetch(req, testEnv, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  }
  const reads = (seq: number) => JSON.stringify({ [id + ":0"]: seq });
  const list = async (header: string) => {
    const response = await roster(header);
    expect(response.status).toBe(200);
    const result = await response.json<{ rooms: { id: string; unreadCount: number }[] }>();
    expect(result.rooms).toHaveLength(2);
    expect(result.rooms.find(r => r.id === pending)).toMatchObject({ unreadCount: 0, snippet: null });
    return result.rooms.find(r => r.id === id);
  };
  expect(await list(reads(baseline))).toMatchObject({ unreadCount: 2, lastSeq: newest, snippet: "My reply" });
  expect(await list(reads(first))).toMatchObject({ unreadCount: 1 });
  expect(await list(reads(newest))).toMatchObject({ unreadCount: 0 });
  await db.prepare("UPDATE inbox_members SET after_seq=?,cleared_through=? WHERE room=? AND person=?")
    .bind(baseline, first, id, b.id).run();
  expect(await list(reads(newest))).toMatchObject({ unreadCount: 1 });
  expect((await roster('{"bad":-1}')).status).toBe(400);
  expect((await roster("not json")).status).toBe(400);
  expect(await (await call("rooms", b.cookie)).text()).not.toContain("unreadCount");
  const alerts = await (await roster(reads(first), "rooms?alerts=1")).text();
  expect(alerts).toContain('"alerts"');
  expect(alerts).not.toMatch(/unreadCount|snippet|My reply/);
});
