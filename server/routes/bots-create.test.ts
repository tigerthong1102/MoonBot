// Modified for StartupBot.
import { rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WireBot } from "../../shared/wire.ts";
import { OwnedFile } from "../atomic.ts";
import { DATA_DIR, type AppConfig } from "../config.ts";
import { EmailStore } from "../email/store.ts";
import type { ModelSelection } from "../contracts.ts";
import { BOTS_FILE } from "../registry-store.ts";
import type { RequestAuth } from "../request-auth.ts";
import { roomResponders } from "../room-responders.ts";
import { sameNameRefusal } from "../same-name-mentions.ts";
import { batchSaves } from "../save-batch.ts";
import { Store, type BotRecord } from "../store.ts";
import { createBotCreateRoutes, type BotCreateRouteDeps } from "./bots-create.ts";
import { PASS, type RouteContext } from "./table.ts";

const sonnet: ModelSelection = { instanceId: "claude", model: "claude-sonnet-5" };

beforeEach(() => {
  rmSync(DATA_DIR, { recursive: true, force: true });
});

function fixture(options: { newBotComputer?: BotCreateRouteDeps["newBotComputer"]; cfg?: Partial<AppConfig>; quarantineMail?: BotCreateRouteDeps["quarantineMail"] } = {}) {
  const store = new Store(() => sonnet);
  const asked: ModelSelection[] = [];
  const deps = {
    store,
    cfg: { ...options.cfg } as AppConfig,
    presetStore: { resolve: () => null },
    orgInstallStatuses: () => new Map(),
    hostedWorkspace: false,
    hostedFullAccessRefusal: "",
    desktopManaged: true,
    paused: () => false,
    cloudOwnerKey: null,
    hostedModels: null,
    cloudRoutineAuthors: null,
    routines: () => null,
    storedAvatarExists: () => false,
    defaultSelection: async () => sonnet,
    checkedModelSelection: (raw: unknown) => ({ ok: true, selection: raw as ModelSelection }),
    cloudOwnerSession: () => false,
    quarantineMail: options.quarantineMail,
    wireBot: (record: BotRecord) => record as unknown as WireBot,
    ...(options.newBotComputer ? { newBotComputer: (selection: ModelSelection) => { asked.push(selection); return options.newBotComputer!(selection); } } : {}),
  } as unknown as BotCreateRouteDeps;
  const handler = createBotCreateRoutes(deps);
  const post = async (body: Record<string, unknown>, auth: RequestAuth = { kind: "loopback", scopes: ["admin"] }) => {
    const sent: Array<{ status: number; body: any }> = [];
    const out = await handler({
      req: { headers: {} } as unknown as IncomingMessage,
      res: {} as ServerResponse,
      url: new URL("http://localhost/api/bots"),
      path: "/api/bots",
      method: "POST",
      auth,
      json: ((_res: ServerResponse, status: number, response: unknown) => { sent.push({ status, body: response }); }) as RouteContext["json"],
      readBody: (async () => body) as RouteContext["readBody"],
    });
    expect(out).not.toBe(PASS);
    expect(sent).toHaveLength(1);
    return sent[0]!;
  };
  const create = async (body: Record<string, unknown>) => {
    const sent = await post(body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    return store.bot(sent.body.bot.id)!;
  };
  return { create, post, asked, store };
}

it("isolates first cloud arrivals before publishing them without taking away an existing bot's approval", async () => {
  const mail = new EmailStore(DATA_DIR);
  const quarantineMail = vi.fn((id: string) => mail.quarantine(id));
  const fx = fixture({ quarantineMail });
  const shared = { address: "shared@example.test", username: "shared", password: "fixture", imap: { host: "mail.example.test", port: 993, secure: true }, connectedAt: 1 };
  expect(mail.put(shared)).toBe(true);
  const request = { id: "from-other-computer", threadId: "from-other-thread", name: "Moved", useDefaults: false };
  const visible: boolean[] = [];
  fx.store.onChange(change => {
    if (change.type === "bot" && change.botId === request.id) visible.push(mail.canUseShared(change.botId));
  });
  expect((await fx.post(request, { kind: "loopback", scopes: ["admin"], companionDevice: "test" })).status).toBe(403);
  expect((await fx.post({ ...request, visibility: "invalid" })).status).toBe(400);
  expect(quarantineMail).not.toHaveBeenCalled();
  const moved = await fx.create(request);
  expect(visible.length).toBeGreaterThan(0);
  expect(visible.every(access => !access)).toBe(true);
  expect(new EmailStore(DATA_DIR).forBot(moved.id)).toEqual([]);
  mail.forget(moved.id, "shared");
  for (const id of [request.id, request.id.toUpperCase()]) expect((await fx.post({ ...request, id })).status).toBe(409);
  expect(mail.forBot(moved.id)).toEqual([shared]);
  expect(mail.forBot((await fx.create({ name: "Local" })).id)).toEqual([shared]);
  expect(quarantineMail).toHaveBeenCalledTimes(1);
});

it("refuses the import before bot creation if the mailbox restriction cannot be persisted", async () => {
  const fx = fixture({ quarantineMail: () => { throw new Error("private details"); } });
  const result = await fx.post({ name: "Moved", id: "from-other-computer" });
  expect(result.status).toBe(503);
  expect(JSON.stringify(result.body)).not.toContain("private details");
  expect(fx.store.bot("from-other-computer")).toBeFalsy();
});

it("creates same-name bots past 100 and delivers an @mention only to the picked ID", async () => {
  const { store, create, post } = fixture();
  batchSaves(() => {
    for (let i = 0; i < 100; i++) store.createBot({ name: `Bot ${i}` }, { seedMessages: false });
  });
  const first = await create({ name: "Marlowe" });
  const second = await create({ name: "Marlowe", id: "imported-marlowe" });
  expect(second.id).toBe("imported-marlowe");
  expect(first.id).not.toBe(second.id);
  const line = "@Marlowe please review";
  expect(sameNameRefusal(line, store.bots, [], "en")).not.toBeNull();
  expect(sameNameRefusal(line, store.bots, [second.id], "en")).toBeNull();
  expect(roomResponders(line, store.bots, { kind: "mentions" }, [second.id]).map(bot => bot.id)).toEqual([second.id]);
  expect((await post({ name: "Third", id: second.id.toUpperCase() })).status).toBe(409);
  expect(store.bots).toHaveLength(102);
});

describe("where a new bot works", () => {
  it("is This computer on the desktop app when nothing names a place, asked for the bot's own model", async () => {
    const fx = fixture({ newBotComputer: () => "local" });
    expect((await fx.create({ name: "Ada" })).computer).toBe("local");
    const other: ModelSelection = { instanceId: "openai-compat", model: "fixture-model" };
    expect((await fx.create({ name: "Bea", modelSelection: other })).computer).toBe("local");
    expect(fx.asked).toEqual([sonnet, other]);
  });

  it("keeps the place a request or the New bot defaults name, Auto included", async () => {
    const fx = fixture({ newBotComputer: () => "local" });
    expect((await fx.create({ name: "Ada", useDefaults: false, settings: { computer: "vm" } })).computer).toBe("vm");
    expect((await fx.create({ name: "Bea", useDefaults: false, settings: { computer: null } })).computer).toBeUndefined();
    const saved = fixture({ newBotComputer: () => "local", cfg: { newBotDefaults: { profile: { computer: "browser" }, memory: {}, skills: [], routines: [] } } as Partial<AppConfig> });
    expect((await saved.create({ name: "Cy" })).computer).toBe("browser");
  });

  it("stays Auto with Approve for me, and wherever newBotComputer names no place (a Cloud, a server, Linux)", async () => {
    const fx = fixture({ newBotComputer: () => "local" });
    expect((await fx.create({ name: "Ada", useDefaults: false, settings: { approvalMode: "auto" } })).computer).toBeUndefined();
    expect((await fixture({ newBotComputer: () => undefined }).create({ name: "Bea" })).computer).toBeUndefined();
    expect((await fixture().create({ name: "Cy" })).computer).toBeUndefined();
  });
});

describe("a new bot's MCP servers", () => {
  const names = (count: number) => Array.from({ length: count }, (_, i) => `server${i}`);

  it("keeps more than 20, up to as many as the install holds", async () => {
    const fx = fixture({ newBotComputer: () => "local" });
    expect((await fx.create({ name: "Ada", useDefaults: false, settings: { mcpServers: names(30) } })).mcpServers).toHaveLength(30);
    await expect(fx.post({ name: "Bea", useDefaults: false, settings: { mcpServers: names(101) } })).rejects.toThrow("mcpServers is not valid");
  });
});

describe("saving a new bot", () => {
  const botsFileWrites = async (run: () => unknown) => {
    const write = vi.spyOn(OwnedFile.prototype, "write");
    try {
      await run();
      return write.mock.results.filter((result, call) => result.value === true && (write.mock.contexts[call] as OwnedFile).path === BOTS_FILE).length;
    } finally {
      write.mockRestore();
    }
  };

  it("writes bots.json once for the POST and not again for a PATCH that changes nothing", async () => {
    const fx = fixture({ newBotComputer: () => "local" });
    await fx.create({ name: "Warm" });
    let bot = await fx.create({ name: "Other" });
    expect(await botsFileWrites(async () => { bot = await fx.create({ name: "Ada", modelSelection: sonnet, requireAvailableModel: true, useDefaults: false }); })).toBe(1);
    expect(await botsFileWrites(() => fx.store.patchBot(bot.id, { name: bot.name, notifications: bot.notifications }))).toBe(0);
    expect(new Store(() => sonnet).bot(bot.id)!.tasks).toEqual(fx.store.bot(bot.id)!.tasks!.map(({ busy: _busy, activity: _activity, ...task }) => expect.objectContaining(task)));
  });


  it("writes bots.json once, with the request's settings already in it", async () => {
    const fx = fixture({ newBotComputer: () => "local" });
    await fx.create({ name: "Warm" });
    const write = vi.spyOn(OwnedFile.prototype, "write");
    try {
      const bot = await fx.create({ name: "Ada", useDefaults: false, settings: { soul: "Be brief.", approvalMode: "auto", browser: false } });
      const written = write.mock.results.flatMap((result, call) => result.value === true && (write.mock.contexts[call] as OwnedFile).path === BOTS_FILE ? [write.mock.calls[call]![0]] : []);
      expect(written).toHaveLength(1);
      expect(JSON.parse(written[0]!)[0]).toMatchObject({ id: bot.id, name: "Ada", soul: "Be brief.", autoApprove: true, browser: false });
    } finally {
      write.mockRestore();
    }
  });
});

describe("a new bot's finish", () => {
  it("is Matte when neither the request nor the New bot defaults name one", async () => {
    expect((await fixture().create({ name: "Ada" })).mascotMaterial).toBe("matte");
  });

  it("keeps the finish a request or the New bot defaults name, Flat included", async () => {
    const fx = fixture();
    expect((await fx.create({ name: "Ada", useDefaults: false, settings: { mascotMaterial: "fluffy" } })).mascotMaterial).toBe("fluffy");
    expect((await fx.create({ name: "Bea", useDefaults: false, settings: { mascotMaterial: null } })).mascotMaterial ?? null).toBeNull();
    const flatTemplate = fixture({ cfg: { newBotDefaults: { profile: { mascotMaterial: null }, memory: {}, skills: [], routines: [] } } });
    expect((await flatTemplate.create({ name: "Cy" })).mascotMaterial ?? null).toBeNull();
  });
});
