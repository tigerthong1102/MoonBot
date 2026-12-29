import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

import { createAgentCard, type AgentCardStore } from "./chat-widgets.ts";
import { createDraftBlockRoutes, type DraftBlockRouteDeps } from "./draft-block.ts";
import type { RequestAuth } from "./request-auth.ts";
import type { RouteContext } from "./routes/table.ts";
import type { Message } from "./store.ts";

const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;
const bot = { id: "b1", name: "Writer", color: "blue" as const };

function memoryStore(): AgentCardStore & { rows: Message[] } {
  const rows: Message[] = [];
  return {
    rows,
    groupByThread: () => null,
    messagesFor: () => rows,
    appendMessage: (_threadId, message) => { const row = { ...message, id: `m${rows.length + 1}`, at: 1 } as Message; rows.push(row); return row; },
    patchMessage: (_threadId, id, patch) => { const row = rows.find((one) => one.id === id); if (!row) return null; Object.assign(row, patch); return row; },
  };
}

function request(body: unknown) {
  const sent: { status?: number; body?: unknown } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = { req: { headers: {} } as RouteContext["req"], res: res as unknown as RouteContext["res"], url: new URL("http://x/api/draft-block"), path: "/api/draft-block", method: "POST", auth,
    json: ((_res: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"] } as RouteContext;
  return { context, sent };
}

describe("show_draft", () => {
  it("writes a draft block the person can edit, with its text as the message text", () => {
    const store = memoryStore();
    const authored: string[] = [];
    const made = createAgentCard({ store, bot, threadId: "t1", input: { tool: "show_draft", title: "LinkedIn post", text: "We shipped it." }, authored: (id) => authored.push(id) });
    expect(made).toEqual({ ok: true, messageId: "m1" });
    expect(authored).toEqual(["m1"]);
    expect(store.rows[0]).toMatchObject({ role: "bot", kind: "text", text: "LinkedIn post\n\nWe shipped it.", draftBlock: { botId: "b1", title: "LinkedIn post", text: "We shipped it." } });
  });

  it("checks the stored length after masking both the title and the text", () => {
    const store = memoryStore();
    for (const fields of [{ text: "x".repeat(99990) + " --token a" }, { text: "ok", title: "x".repeat(190) + " --token a" }]) {
      expect(createAgentCard({ store, bot, threadId: "t1", input: { tool: "show_draft", ...fields } }))
        .toMatchObject({ ok: false, status: 400 });
    }
    expect(store.rows).toHaveLength(0);
  });

  it("refuses an empty or oversized draft and masks a secret", () => {
    const store = memoryStore();
    expect(createAgentCard({ store, bot, threadId: "t1", input: { tool: "show_draft", text: "  " } })).toMatchObject({ ok: false, status: 400 });
    expect(createAgentCard({ store, bot, threadId: "t1", input: { tool: "show_draft", text: "x".repeat(100_001) } })).toMatchObject({ ok: false, status: 400 });
    expect(createAgentCard({ store, bot, threadId: "t1", input: { tool: "show_draft", text: "hi", title: 5 } })).toMatchObject({ ok: false, status: 400 });
    const made = createAgentCard({ store, bot, threadId: "t1", input: { tool: "show_draft", text: "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" } });
    expect(made).toMatchObject({ ok: true, masked: true });
    expect(store.rows[0]!.draftBlock!.text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  });
});

describe("saving a draft block", () => {
  const setup = (over: Partial<DraftBlockRouteDeps> = {}) => {
    const store = memoryStore();
    createAgentCard({ store, bot, threadId: "t1", input: { tool: "show_draft", title: "Post", text: "First go." } });
    const route = createDraftBlockRoutes({ store, sees: () => true, inRoom: () => false, mayChat: () => true, now: () => 42, ...over });
    return { store, route };
  };

  it("rejects an iPhone save based on an obsolete revision without overwriting the desktop", async () => {
    const { store, route } = setup();
    const save = async (text: string, etag: string) => {
      const { context, sent } = request({ threadId: "t1", messageId: "m1", text });
      context.req.headers = { "if-match": etag };
      await route(context);
      return sent;
    };
    expect((await save("Desktop", '"draft-0"')).status).toBe(200);
    for (const tag of ['"draft-0"', '"draft-41"', '*', '']) {
      const stale = await save("Phone", tag);
      expect(stale.status).toBe(412);
      expect(JSON.stringify(stale.body)).not.toContain("Desktop");
      expect(store.rows[0]!.draftBlock).toMatchObject({ text: "Desktop", editedAt: 42 });
    }
    expect((await save("Merged", '"draft-42"')).status).toBe(200);
    expect(store.rows[0]!.draftBlock).toMatchObject({ text: "Merged", editedAt: 43 });
  });

  it("leaves the previous revision intact if masking expands a full draft beyond the limit", async () => {
    const { store, route } = setup();
    const before = structuredClone(store.rows);
    const { context, sent } = request({ threadId: "t1", messageId: "m1", text: "x".repeat(99990) + " --token a" });
    await route(context);
    expect(sent.status).toBe(400);
    expect(store.rows).toEqual(before);
    const valid = request({ threadId: "t1", messageId: "m1", text: "x".repeat(100000) });
    valid.context.req.headers = { "if-match": '"draft-0"' };
    await route(valid.context);
    expect(valid.sent.status).toBe(200);
  });

  it("accepts the last safe revision once and refuses overflow before writing", async () => {
    const { store, route } = setup();
    store.rows[0]!.draftBlock!.editedAt = Number.MAX_SAFE_INTEGER - 1;
    const last = request({ threadId: "t1", messageId: "m1", text: "Final" });
    await route(last.context);
    expect(last.sent.status).toBe(200);
    const overflow = request({ threadId: "t1", messageId: "m1", text: "Overwrite" });
    await route(overflow.context);
    expect(overflow.sent.status).toBe(409);
    expect(store.rows[0]!.draftBlock).toMatchObject({ text: "Final", editedAt: Number.MAX_SAFE_INTEGER });
  });

  it("keeps the person's version as the block and the message text", async () => {
    const { store, route } = setup();
    const { context, sent } = request({ threadId: "t1", messageId: "m1", text: "My own words." });
    await route(context);
    expect(sent.status).toBe(200);
    expect(store.rows[0]).toMatchObject({ text: "Post\n\nMy own words.", draftBlock: { botId: "b1", title: "Post", text: "My own words.", editedAt: 42 } });
  });

  it("saves nothing for someone who can't write here, in a room, or on another message", async () => {
    for (const over of [{ sees: () => false }, { inRoom: () => true }, { mayChat: () => false }] as Array<Partial<DraftBlockRouteDeps>>) {
      const { store, route } = setup(over);
      const { context, sent } = request({ threadId: "t1", messageId: "m1", text: "Changed." });
      await route(context);
      expect(sent.status).toBe(404);
      expect(store.rows[0]!.draftBlock!.text).toBe("First go.");
    }
    const { route } = setup();
    const { context, sent } = request({ threadId: "t1", messageId: "nope", text: "Changed." });
    await route(context);
    expect(sent.status).toBe(404);
  });

  it("keeps each draft's edit revision increasing through same-millisecond writes and a clock rollback", async () => {
    const { store, route } = setup();
    const save = (text: string) => request({ threadId: "t1", messageId: "m1", text });
    const first = save("First");
    await route(first.context);
    expect(first.sent.body).toMatchObject({ draftBlock: { text: "First", editedAt: 42 } });
    const second = save("Second");
    await route(second.context);
    expect(second.sent.body).toMatchObject({ draftBlock: { text: "Second", editedAt: 43 } });
    const rollback = createDraftBlockRoutes({ store, sees: () => true, inRoom: () => false, mayChat: () => true, now: () => 10 });
    const third = save("Third");
    await rollback(third.context);
    expect(third.sent.body).toMatchObject({ draftBlock: { text: "Third", editedAt: 44 } });
  });

  it("refuses an empty save", async () => {
    const { route } = setup();
    const { context, sent } = request({ threadId: "t1", messageId: "m1", text: " " });
    await route(context);
    expect(sent.status).toBe(400);
  });
});
