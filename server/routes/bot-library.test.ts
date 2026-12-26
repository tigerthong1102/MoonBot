import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { BOT_LIBRARY_MAX, type BotLibrary, type BotFileInventory } from "../../shared/bot-library.ts";
import type { BotLibraryRows } from "../bot-library.ts";
import { json, readBody } from "../harness/http.ts";
import type { PublishedPageRecord } from "../pages/store.ts";
import { requiredScope, type RequestAuth } from "../request-auth.ts";
import { createBotLibraryRoutes } from "./bot-library.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const ADA = { kind: "session", scopes: ["client"], session: { id: "s1", email: "ada@acme.test" } } as unknown as RequestAuth;
const RUI = { kind: "session", scopes: ["client"], session: { id: "s2", email: "rui@acme.test" } } as unknown as RequestAuth;
const BOT = { id: "scout", threadId: "open", tasks: [{ threadId: "open" }, { threadId: "archived", archivedAt: 5 }, { threadId: "rui-private" }] };
const PAGE: PublishedPageRecord = { pageId: "aaaaaaaaaaaaaaaaaaaa", url: "https://aaaaaaaaaaaaaaaaaaaa.mausbot.page/", title: "Menu", botId: "scout", source: "/w/menu",
  cards: [{ threadId: "rui-private", messageId: "p1" }], createdAt: 1, updatedAt: 1 };

async function fixture(seen: { bot: boolean; botHidden?: boolean; hidden: readonly string[]; viewer?: RequestAuth; pages?: readonly PublishedPageRecord[]; fileRows?: ReturnType<BotLibraryRows["inventoryReplies"]> }) {
  const viewer = seen.viewer ?? ADA;
  const fileAsked: string[][] = [];
  const folderAsked: string[] = [];
  const asked: string[][] = [];
  const root = mkdtempSync(join(tmpdir(), "omb-bot-library-"));
  folders.push(root);
  for (const threadId of BOT.tasks.map((task) => task.threadId)) {
    mkdirSync(join(root, threadId));
    writeFileSync(join(root, threadId, `${threadId}.txt`), threadId);
  }
  const rows: BotLibraryRows = {
    apps: (threadIds) => {
      asked.push([...threadIds]);
      return threadIds.map((threadId, index) => ({ threadId, messageId: `app-${threadId}`, at: 10 - index, title: `App in ${threadId}` }));
    },
    fileReplies: () => [],
    inventoryReplies: (threadIds) => { fileAsked.push([...threadIds]); return seen.fileRows ?? []; },
  };
  const routes = [createBotLibraryRoutes({
    bot: (id) => (id === BOT.id ? { ...BOT, hidden: seen.botHidden } : null),
    visibleFor: (auth) => {
      expect(auth).toBe(viewer);
      return { bot: () => seen.bot, thread: (threadId: string) => !seen.hidden.includes(threadId) };
    },
    pages: () => seen.pages ?? [PAGE],
    rows,
    folder: (botId, threadId) => { folderAsked.push(threadId); return join(root, botId === BOT.id ? threadId : "wrong bot"); },
  })];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth: viewer, json, readBody })
      .then((answered) => { if (!answered) json(res, 404, { error: "not routed" }); });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <T = BotLibrary & { error?: string }>(method: string, path: string) => {
    const response = await fetch(`${base}${path}`, { method });
    return { status: response.status, body: await response.json() as T, ...(path.endsWith("/inventory") ? { cacheControl: response.headers.get("cache-control") } : {}) };
  };
  return { call, asked, root, fileAsked, folderAsked };
}

describe("GET /api/bots/:id/library", () => {
  it("is open to a client session, as the conversations' messages are", () => {
    expect(requiredScope("GET", "/api/bots/scout/library")).toBe("client");
    expect(requiredScope("POST", "/api/bots/scout/library")).toBe("admin");
  });

  it("lists what the bot made in all of its conversations, the archived one included", async () => {
    const { call, asked } = await fixture({ bot: true, hidden: [] });
    const answer = await call("GET", "/api/bots/scout/library");
    expect(answer.status).toBe(200);
    expect(asked).toEqual([["open", "archived", "rui-private"]]);
    expect(answer.body.apps.map((app) => app.threadId)).toEqual(["open", "archived", "rui-private"]);
    expect(answer.body.pages.map((page) => page.title)).toEqual(["Menu"]);
  });

  it("keeps private publication metadata out of a visible conversation's client library before limiting pages", async () => {
    const privatePages = Array.from({ length: BOT_LIBRARY_MAX }, (_, i): PublishedPageRecord => {
      const pageId = i.toString(16).padStart(32, "0");
      return {
        ...PAGE, pageId, visibility: "owner", title: "Private publication", updatedAt: i + 10,
        source: `app:rui-private/private-card-${i}`, cards: [{ threadId: "rui-private", messageId: `private-card-${i}` }],
        url: `http://127.0.0.1:4096/api/published-pages/${pageId}/`,
      };
    });
    const explicitPublic: PublishedPageRecord = {
      ...PAGE, pageId: "bbbbbbbbbbbbbbbbbbbb", url: "https://bbbbbbbbbbbbbbbbbbbb.mausbot.page/",
      title: "Second public page", visibility: "public", updatedAt: 2,
    };
    const guest = { kind: "session", via: "bearer", scopes: ["client"], session: { id: "guest" } } as unknown as RequestAuth;
    const service: RequestAuth = { kind: "loopback", trust: "service", scopes: ["admin", "client"] };
    for (const viewer of [ADA, guest, service]) {
      const { call } = await fixture({ bot: true, hidden: [], viewer, pages: [...privatePages, explicitPublic, PAGE] });
      const answer = await call("GET", "/api/bots/scout/library");
      expect(answer.status).toBe(200);
      expect(answer.body.pages.map(page => page.url)).toEqual([explicitPublic.url, PAGE.url]);
      expect(answer.body.apps.some(app => app.threadId === "rui-private")).toBe(true);
      expect(JSON.stringify(answer.body)).not.toMatch(/Private publication|private-card-|published-pages/);
    }
  });

  it("retains owner-only links for owners and admins within their visible conversations", async () => {
    const owner: RequestAuth = { kind: "loopback", desktopOwner: true, desktopViewer: true, scopes: ["admin", "client"] };
    const admin = { kind: "session", via: "cookie", scopes: ["client", "admin"], session: { id: "admin" } } as unknown as RequestAuth;
    const pageId = "c".repeat(32);
    const page: PublishedPageRecord = {
      ...PAGE, pageId, visibility: "owner", title: "Private publication", updatedAt: 3,
      url: `http://127.0.0.1:4096/api/published-pages/${pageId}/`,
    };
    for (const viewer of [owner, admin]) {
      const shown = await fixture({ bot: true, hidden: [], viewer, pages: [PAGE, page] });
      expect((await shown.call("GET", "/api/bots/scout/library")).body.pages.map(p => p.url)).toEqual([page.url, PAGE.url]);
      const hidden = await fixture({ bot: true, hidden: ["rui-private"], viewer, pages: [PAGE, page] });
      expect((await hidden.call("GET", "/api/bots/scout/library")).body.pages).toEqual([]);
    }
  });

  it("lists the files in each of the bot's conversation folders, by path", async () => {
    const { call, root } = await fixture({ bot: true, hidden: [] });
    const answer = await call("GET", "/api/bots/scout/library");
    expect(answer.body.folderFiles?.map((file) => [file.threadId, file.path]).sort()).toEqual([
      ["archived", join(root, "archived", "archived.txt")],
      ["open", join(root, "open", "open.txt")],
      ["rui-private", join(root, "rui-private", "rui-private.txt")],
    ]);
  });

  it("never names anything from a conversation this viewer cannot read", async () => {
    const { call, asked } = await fixture({ bot: true, hidden: ["rui-private"] });
    const answer = await call("GET", "/api/bots/scout/library");
    expect(asked).toEqual([["open", "archived"]]);
    expect({ ...answer.body, folderFiles: undefined }).toEqual({ pages: [], apps: [
      { threadId: "open", messageId: "app-open", at: 10, title: "App in open" },
      { threadId: "archived", messageId: "app-archived", at: 9, title: "App in archived" },
    ], files: [], folderFiles: undefined });
    expect(answer.body.folderFiles?.map((file) => file.threadId).sort()).toEqual(["archived", "open"]);
  });

  it("answers a bot the viewer cannot see, or one that does not exist, as not found, and leaves other paths alone", async () => {
    const hidden = await fixture({ bot: false, hidden: [] });
    expect(await hidden.call("GET", "/api/bots/scout/library")).toEqual({ status: 404, body: { error: "no such bot" } });
    expect(hidden.asked).toEqual([]);
    const shown = await fixture({ bot: true, hidden: [] });
    expect((await shown.call("GET", "/api/bots/nobody/library")).status).toBe(404);
    expect(await shown.call("POST", "/api/bots/scout/library")).toEqual({ status: 404, body: { error: "not routed" } });
    expect(await shown.call("GET", "/api/bots/scout/library/extra")).toEqual({ status: 404, body: { error: "not routed" } });
  });
});


describe("bounded read-only phone inventory", () => {
  it("only projects stored file names in the viewer's visible conversations", async () => {
    const records: ReturnType<BotLibraryRows["inventoryReplies"]> = [
      { threadId: "open", messageId: "m1", at: 10, attachments: JSON.stringify([
        { kind: "file", path: "/private/Workspace/report.pdf", name: "report.pdf" },
        { kind: "file", path: "/private/Workspace/report.pdf", name: "duplicate.pdf" },
        { kind: "file", path: "C:\\private\\work\\invoice.csv" },
        { kind: "file", path: "https://secret.invalid/path", name: "https://secret.invalid/path" },
        { kind: "file", path: "/private/other", name: "report%2Fhidden.txt" },
        { kind: "file", path: "/private/grant", name: "omb%5Fpage%5Fcode=example" },
        { kind: "image", path: "/private/image.png", name: "image.png" },
      ]) },
      { threadId: "rui-private", messageId: "m2", at: 9, attachments: JSON.stringify([{ kind: "file", path: "/secret/Payroll.csv", name: "Payroll.csv" }]) },
      { threadId: "archived", messageId: "m3", at: 8, attachments: JSON.stringify([{ kind: "file", path: "/work/archived.txt", name: "archived.txt" }]) },
      { threadId: "outside-bot", messageId: "m4", at: 7, attachments: JSON.stringify([{ kind: "file", path: "/secret/other-bot.txt" }]) },
    ];
    const ada = await fixture({ bot: true, hidden: ["rui-private"], fileRows: records });
    const response = await ada.call<BotFileInventory>("GET", "/api/bots/scout/library/inventory");
    expect(response.status).toBe(200);
    expect(response.cacheControl).toBe("private, no-store");
    expect(response.body).toEqual({ files: [{ name: "report.pdf", sharedAt: 10 }, { name: "invoice.csv", sharedAt: 10 },
      { sharedAt: 10 }, { sharedAt: 10 }, { sharedAt: 10 }, { name: "archived.txt", sharedAt: 8 }], limited: false });
    expect(ada.asked).toEqual([]);
    expect(ada.folderAsked).toEqual([]);
    expect(ada.fileAsked).toEqual([["open", "archived"]]);
    expect(JSON.stringify(response.body)).not.toMatch(/private|secret|Payroll|outside-bot|image\.png|duplicate|https|hidden\.txt/);
    const rui = await fixture({ bot: true, hidden: ["open", "archived"], fileRows: records, viewer: RUI });
    expect((await rui.call<BotFileInventory>("GET", "/api/bots/scout/library/inventory")).body).toEqual({ files: [{ name: "Payroll.csv", sharedAt: 9 }], limited: false });
  });
  it("denies hidden or unknown bots and mutation, and limits actual names", async () => {
    for (const flag of [false,true]) {
      const hidden = await fixture({ bot: flag, botHidden: true, hidden: [] });
      expect((await hidden.call("GET", "/api/bots/scout/library/inventory")).status).toBe(404);
      expect(hidden.fileAsked).toEqual([]);
    }
    const shown = await fixture({ bot: true, hidden: [], fileRows: [{ threadId: "open", messageId: "m", at: 1,
      attachments: JSON.stringify(Array.from({length:205}, (_,i) => ({kind:"file",path:"/work/"+i,name:"File-"+i,size:5}))) }] });
    expect((await shown.call("POST", "/api/bots/scout/library/inventory")).status).toBe(404);
    expect((await shown.call("GET", "/api/bots/scout/library/inventory/extra")).status).toBe(404);
    const response = await shown.call<BotFileInventory>("GET", "/api/bots/scout/library/inventory");
    expect(response.body.files).toHaveLength(200); expect(response.body.limited).toBe(true);
    expect(response.body.files[0]).toEqual({name:"File-0",sharedAt:1});
    expect(requiredScope("GET", "/api/bots/scout/library/inventory")).toBe("client");
    expect(requiredScope("POST", "/api/bots/scout/library/inventory")).toBe("admin");
  });
});
