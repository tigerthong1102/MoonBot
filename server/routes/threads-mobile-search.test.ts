import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterEach, expect, it } from "vitest";
import type { SearchResponse } from "../../shared/wire.ts";
import { SEES_EVERYTHING, VisibleSet } from "../bot-visibility.ts";
import { closeMessageDb, closeMessageSearch, insertMessage } from "../message-db.ts";
import type { RequestAuth } from "../request-auth.ts";
import { Store } from "../store.ts";
import { createThreadRoutes, type ThreadRouteDeps } from "./threads.ts";

afterEach(async () => { await closeMessageSearch(); closeMessageDb(); });

it("limits paired search after excluding hidden, private and routine matches but preserves desktop search", async () => {
  const store = new Store(() => ({ instanceId: "fixture", model: "fixture" }));
  const bot = store.createBot({ name: "Ordinary" }, { seedMessages: false });
  const hidden = store.createBot({ name: "Hidden" }, { seedMessages: false });
  hidden.hidden = true;
  const group = store.createGroup("Room", [bot.id]);
  const ordinary = bot.threadId;
  const routine = store.createTask(bot.id, "Routine", false)!;
  routine.routineRunId = "run";
  const personal = store.createTask(bot.id, "Private", false)!;
  personal.private = true;
  const write = (threadId: string, at: number) => insertMessage(threadId, {
    id: "hit-" + at, at, role: "user", kind: "text", text: "fixture needle",
  });
  write(ordinary, 1);
  write(group.threadId, 2);
  for (let at = 3; at <= 402; at++) write(routine.threadId, at);
  write(personal.threadId, 403);
  write(hidden.threadId, 404);

  const phone: RequestAuth = { kind: "session", via: "bearer", scopes: ["client"], session: {
    id: "fixture", label: "Phone", deviceKind: "phone", scopes: ["client"], tokenHash: "",
    createdAt: 0, lastSeenAt: 0, expiresAt: Infinity,
  } };
  const route = createThreadRoutes({
    store, viewerFor: () => SEES_EVERYTHING, visibleTo: () => new VisibleSet(store.bots, store.groups, SEES_EVERYTHING),
    loopback: { trust: "owner", localBrowsers: true }, lendingEnabled: () => false,
    sessions: { authenticate: () => phone.session, renew: () => {} },
    workspaceAccess: () => null, desktopMutationToken: () => undefined, companionMutationToken: () => undefined,
    cliOwnerToken: () => undefined,
  } as unknown as ThreadRouteDeps);
  const search = async (client: "desktop" | "companion" | "phone", params = "") => {
    const req = new IncomingMessage(new Socket());
    Object.defineProperty(req.socket, "remoteAddress", { value: "127.0.0.1" });
    req.headers.host = "127.0.0.1";
    if (client === "companion") req.headers["x-openmausbot-companion"] = "1";
    if (client === "phone") req.headers.authorization = "Bearer omb_sess_fixture";
    const url = new URL("http://127.0.0.1/api/search?q=needle" + params);
    let status = 0, body: unknown;
    await route({ req, res: new ServerResponse(req), url, path: url.pathname, method: "GET",
      auth: client === "phone" ? phone : { kind: "loopback", scopes: ["admin"] },
      readBody: async () => ({}), json: (_res, code, data) => { status = code; body = data; } });
    expect(status, client).toBe(200);
    return (body as SearchResponse).hits;
  };
  for (const client of ["companion", "phone"] as const) {
    expect((await search(client)).map(hit => hit.threadId)).toEqual([group.threadId, ordinary]);
    expect(await search(client, "&limit=1")).toMatchObject([{ groupId: group.id, threadId: group.threadId }]);
    expect(await search(client, "&threadId=" + personal.threadId)).toEqual([]);
    expect(await search(client, "&threadId=" + ordinary)).toMatchObject([{ botId: bot.id, snippet: "fixture needle" }]);
  }
  const desktop = await search("desktop", "&limit=3");
  expect(desktop.map(hit => hit.threadId)).toEqual([hidden.threadId, personal.threadId, routine.threadId]);
  expect(desktop.every(hit => hit.previewSafe === false && hit.snippet === "")).toBe(true);

  const turn = { role: "bot" as const, turnId: "turn-fixture" };
  insertMessage(ordinary, { ...turn, id: "tool", at: 405, kind: "activity", tool: { name: "Check needle inventory", ok: true } });
  insertMessage(ordinary, { ...turn, id: "intermediate", at: 406, kind: "text", text: "Found needle" });
  insertMessage(ordinary, { ...turn, id: "attachment", at: 407, kind: "text", text: 'needle <file-ref id="private"/>' });
  insertMessage(ordinary, { ...turn, id: "tool-private", at: 408, kind: "activity", tool: { name: "needle /api/owner-page-files/private", ok: true } });
  insertMessage(ordinary, { ...turn, id: "terminal", at: 409, kind: "text", text: "Sent needle", turnTerminal: true });
  const scope = "&threadId=" + ordinary;
  const redacted = { previewSafe: false, snippet: "", matchStart: 0, matchLength: 0 };
  for (const client of ["desktop", "companion", "phone"] as const) {
    const hits = await search(client, scope + "&mobile=0");
    expect(hits).toMatchObject([
      { messageId: "terminal", previewSafe: true, snippet: "Sent needle", matchStart: 5, matchLength: 6 },
      { messageId: "tool-private", ...redacted },
      { messageId: "attachment", ...redacted },
      { messageId: "intermediate", ...(client === "desktop" ? { snippet: "Found needle", matchStart: 6, matchLength: 6 } : redacted) },
      { messageId: "tool", ...(client === "desktop" ? { snippet: "Check needle inventory", matchStart: 6, matchLength: 6 } : redacted) },
      { messageId: "hit-1", snippet: "fixture needle" },
    ]);
  }
});
