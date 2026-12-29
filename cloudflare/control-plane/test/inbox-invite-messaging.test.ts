import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import worker, { type InboxEnv } from "../src/personal-inbox-worker";
import { call, login, origin, testEnv, uuid } from "./fixtures/inbox-account";

type Person = Awaited<ReturnType<typeof login>>;
type Room = { id: string; afterSeq: number; lastSeq: number; unreadCount: number };

async function roster(person: Person, read?: Room) {
  const ctx = createExecutionContext();
  const req = new Request(origin + "/api/rooms", {
    headers: {
      origin, cookie: person.cookie, "x-inbox-sender": person.id,
      "x-inbox-read": JSON.stringify(read ? { [read.id + ":" + read.afterSeq]: read.lastSeq } : {}),
    },
  });
  const res = await worker.fetch(req, testEnv, ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(200);
  return (await res.json<{ rooms: Room[] }>()).rooms;
}

function post(room: string, from: Person, body: string) {
  return call(room + "/posts", from.cookie, { kind: "text", body, nonce: uuid() });
}

it("keeps an emailed direct invitation address-bound and counts replies in both directions", async () => {
  const a = await login("a@example.test"), other = await login("c@example.test");
  const email = "guest-recipient@example.test", id = uuid(), room = "rooms/" + id;
  const sent: { to: string; text: string }[] = [];
  const EMAIL = { send: async (mail: typeof sent[number]) => { sent.push(mail); } } as unknown as InboxEnv["EMAIL"];
  const invite = { kind: "direct", id, email, guest: { locale: "en" } };
  expect((await call("rooms", a.cookie, invite, { EMAIL })).status).toBe(200);
  expect(sent).toHaveLength(1);
  expect(sent[0].to).toBe(email);
  const href = origin + "/conversation/" + id + "?lang=en";
  expect(sent[0].text).toContain(href);
  async function openLink(person: Person) {
    const ctx = createExecutionContext();
    const req = new Request(href, { headers: { cookie: person.cookie } });
    const redirect = await worker.fetch(req, testEnv, ctx);
    await waitOnExecutionContext(ctx);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe("/?lang=en&fromMail=1#room=" + id);
  }
  await openLink(other);
  expect((await call(room + "/accept", other.cookie, {})).status).toBe(404);

  const b = await login(email);
  await openLink(b);
  expect(await roster(b)).toMatchObject([{ id, state: "pending", unreadCount: 0 }]);
  expect((await call(room, b.cookie)).status).toBe(404);
  expect((await call(room + "/accept", b.cookie, {})).status).toBe(200);
  expect((await post(room, a, "First")).status).toBe(200);
  const [first] = await roster(b);
  expect(first).toMatchObject({ id, unreadCount: 1, snippet: "First" });
  expect(await roster(a)).toMatchObject([{ id, unreadCount: 0 }]);
  expect(await (await call(room, b.cookie)).json()).toMatchObject({ posts: [{ body: "First" }] });
  expect(await roster(b, first)).toMatchObject([{ id, unreadCount: 0 }]);
  expect((await post(room, b, "Reply")).status).toBe(200);
  const [reply] = await roster(a);
  expect(reply).toMatchObject({ id, unreadCount: 1, snippet: "Reply" });
  expect(await roster(b, first)).toMatchObject([{ id, unreadCount: 0 }]);
  expect(await (await call(room, a.cookie)).json()).toMatchObject({ posts: [{ body: "First" }, { body: "Reply" }] });
  expect(await roster(a, reply)).toMatchObject([{ id, unreadCount: 0 }]);

  await openLink(b);
  expect((await call(room + "/accept", b.cookie, {})).status).toBe(404);
  expect(await roster(b, first)).toMatchObject([{ id, state: "active", unreadCount: 0 }]);
  expect(await roster(other)).toEqual([]);
  expect((await call(room, other.cookie)).status).toBe(404);
  expect((await post(room, other, "Not a member")).status).toBe(404);
});

it("reuses a live group link without resetting history and replaces it after expiry", async () => {
  const owner = await login("owner@example.test"), other = await login("third@example.test");
  const id = uuid(), room = "rooms/" + id;
  expect((await call("rooms", owner.cookie, { kind: "group", id, title: "Workshop" })).status).toBe(200);
  const issue = async () => {
    const res = await call(room + "/moderate", owner.cookie, { action: "ensureLink" });
    expect(res.status).toBe(200);
    return (await res.json<{ token: string }>()).token;
  };
  const token = await issue();
  expect(await issue()).toBe(token);
  expect(await (await call("join/preview", "", { token })).json()).toEqual({ title: "Workshop", approval: 0 });
  expect((await post(room, owner, "Before join")).status).toBe(200);
  const guest = await login("new-member@example.test", token);
  const join = (who: Person) => call("join", who.cookie, { token });
  expect(await (await join(guest)).json()).toEqual({ id, state: "active" });
  expect((await post(room, owner, "After join")).status).toBe(200);
  expect(await (await join(guest)).json()).toEqual({ id, state: "active" });
  expect(await (await call(room, guest.cookie)).json()).toMatchObject({ posts: [{ body: "After join" }] });
  const [latest] = await roster(guest);
  expect(latest).toMatchObject({ id, unreadCount: 1 });
  expect(await roster(guest, latest)).toMatchObject([{ id, unreadCount: 0 }]);

  await env.INBOX_DB.prepare("UPDATE inbox_rooms SET invite_until=? WHERE id=?").bind(Date.now() - 1, id).run();
  expect((await call("join/preview", "", { token })).status).toBe(404);
  expect((await join(other)).status).toBe(404);
  expect((await call(room, other.cookie)).status).toBe(404);
  expect((await post(room, guest, "Still a member")).status).toBe(200);
  const renewed = await issue();
  expect(renewed).not.toBe(token);
  expect((await join(other)).status).toBe(404);
  expect(await (await call("join", other.cookie, { token: renewed })).json()).toEqual({ id, state: "active" });
  expect(await (await call(room, other.cookie)).json()).toMatchObject({ posts: [] });
});
