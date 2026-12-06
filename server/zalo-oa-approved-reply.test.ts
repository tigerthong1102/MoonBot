import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import { createZaloOaApprovedReply } from "./zalo-oa-approved-reply.ts";

function fixture() {
  const db = new DatabaseSync(":memory:"), time = Date.now();
  const inbox = createZaloInbox(db, () => time);
  db.exec("CREATE TABLE zalo_oa_endpoints(appId TEXT PRIMARY KEY,accountId TEXT NOT NULL UNIQUE,endpoint TEXT NOT NULL UNIQUE)");
  db.prepare("INSERT INTO zalo_oa_endpoints VALUES('1','2','fixture')").run();
  const scope = { adapter: "oa", accountId: "2", senderId: "3", conversationId: "3", conversationType: "direct" } as const;
  const grantId = inbox.enroll({ ...scope, retentionDays: 1 });
  expect(inbox.accept({ ...scope, messageId: "source", timestamp: time, text: "question", direction: "incoming" }, grantId)).toBe("persisted");
  const store = createZaloOaApprovedReply(db, "1", "2", () => true, () => time);
  return { db, inbox, grantId, store };
}

it("sends an explicitly approved response only once to the authorized sender", async () => {
  const { db, grantId, store } = fixture(); let sends = 0;
  const request: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/getoa")) return Response.json({ error: 0, data: { oaid: "2", name: "OA" } });
    sends++; expect(JSON.parse(String(init?.body))).toEqual({ recipient: { user_id: "3" }, message: { text: "reply", quote_message_id: "source" } });
    return Response.json({ error: 0, data: { user_id: "3", message_id: "receipt" } });
  };
  try {
    const preview = store.preview(grantId, "source", "reply")!;
    const input = { grantId, sourceId: "source", ...preview };
    expect((await store.send({ ...input, text: "tampered" }, "token", new AbortController().signal, request)).state).toBe("changed");
    expect((await store.send(input, "token", new AbortController().signal, request)).state).toBe("acknowledged");
    expect((await store.send(input, "token", new AbortController().signal, request)).state).toBe("changed");
    expect(store.preview(grantId, "source", "reply")).toBeUndefined();
    expect(sends).toBe(1);
  } finally { db.close(); }
});

it("holds the account after an uncertain send and never automatically retries", async () => {
  const { db, grantId, store } = fixture(); let sends = 0;
  const request: typeof fetch = async url => {
    if (String(url).endsWith("/getoa")) return Response.json({ error: 0, data: { oaid: "2", name: "OA" } });
    sends++; throw Error("network");
  };
  try {
    const preview = store.preview(grantId, "source", "reply")!;
    const input = { grantId, sourceId: "source", ...preview };
    expect((await store.send(input, "token", new AbortController().signal, request)).state).toBe("unknown");
    expect((await store.send(input, "token", new AbortController().signal, request)).state).toBe("changed");
    expect(store.preview(grantId, "source", "another")).toBeUndefined();
    const reopened = createZaloOaApprovedReply(db, "1", "2", () => true);
    expect(reopened.preview(grantId, "source", "another")).toBeUndefined();
    expect(sends).toBe(1);
  } finally { db.close(); }
});

it("does not send after the sender grant is revoked during identity verification", async () => {
  const { db, inbox, grantId, store } = fixture(); let release!: (response: Response) => void, sends = 0;
  const request: typeof fetch = async url => {
    if (String(url).endsWith("/getoa")) return await new Promise(resolve => { release = resolve; });
    sends++; return Response.json({});
  };
  try {
    const preview = store.preview(grantId, "source", "reply")!;
    const pending = store.send({ grantId, sourceId: "source", ...preview }, "token", new AbortController().signal, request);
    inbox.revoke(grantId); release(Response.json({ error: 0, data: { oaid: "2", name: "OA" } }));
    expect((await pending).state).toBe("changed"); expect(sends).toBe(0);
  } finally { db.close(); }
});

it("keeps the account held if a grant is revoked while the provider response is pending", async () => {
  const { db, inbox, grantId, store } = fixture(); let finish!: (response: Response) => void, dispatched!: () => void;
  const started = new Promise<void>(resolve => { dispatched = resolve; });
  const request: typeof fetch = async url => {
    if (String(url).endsWith("/getoa")) return Response.json({ error: 0, data: { oaid: "2", name: "OA" } });
    return await new Promise(resolve => { finish = resolve; dispatched(); });
  };
  try {
    const preview = store.preview(grantId, "source", "reply")!;
    const pending = store.send({ grantId, sourceId: "source", ...preview }, "token", new AbortController().signal, request);
    await started; inbox.revoke(grantId);
    finish(Response.json({ error: 0, data: { user_id: "3", message_id: "receipt" } }));
    expect((await pending).state).toBe("unknown");
    expect(db.prepare("SELECT count(*) AS n FROM lab_receipt WHERE confirmed=0").get()).toMatchObject({ n: 1 });
  } finally { db.close(); }
});
