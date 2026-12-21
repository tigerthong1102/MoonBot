// Modified for StartupBot.
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";

import { createLentMcp, isLoopbackUrl, LENT_MCP_PATH, lentLine, needsTheirComputer, type HereChecks, type LentMcpDeps } from "./lent-mcp.ts";
import type { StoredMcpServer } from "./mcp-registry.ts";
import { deferred } from "./testing/deferred.ts";
import { PASS } from "./routes/table.ts";
import type { SharedComputers } from "./shared-computers.ts";

const MAC = { environmentId: "11111111-1111-4111-8111-111111111111", label: "Ada's Mac" };
const TURN = { botId: "kiwi", threadId: "t-1", generation: "g-1" };
const local = { type: "http" as const, url: "http://127.0.0.1:19501/mcp", headers: { Authorization: "Bearer saved-header" }, enabled: true, runsOn: MAC };
const notes = { command: "/Users/ada/bin/notes-mcp", args: [], env: { NOTES_TOKEN: "saved-env" }, enabled: true, runsOn: MAC };
const here = (over: Partial<HereChecks> = {}): HereChecks => ({ exists: () => false, program: () => true, answers: async () => false, ...over });

type Online = NonNullable<ReturnType<SharedComputers["runsOn"]>["online"]>;
function fixture(options: { ready?: LentMcpDeps["ready"]; active?: LentMcpDeps["active"]; policy?: LentMcpDeps["policy"]; keys?: LentMcpDeps["keys"]; online?: Partial<Online> | null; known?: { lent: boolean } | null; principal?: string | null; servers?: Record<string, unknown>; mcpServers?: string[]; toolScope?: unknown; answer?: (operation: Record<string, unknown>) => unknown; lenders?: ReturnType<SharedComputers["mcpLenders"]>; here?: HereChecks; personal?: boolean; place?: string } = {}) {
  const guards: Array<() => boolean> = [];
  const requests: Array<{ operation: Record<string, unknown>; principal: string | null }> = [];
  const online = options.online === null ? null : { id: "mac-1", name: "Ada's Mac", platform: "darwin" as const, terminal: false, mcpServers: true, ...options.online };
  const computers: LentMcpDeps["computers"] = {
    runsOn: (principal) => (principal === "cloud-home" ? { online: options.online === null ? null : online, known: options.known === null ? null : { name: "Ada's Mac", platform: "darwin", lent: options.known?.lent ?? true } } : { online: null, known: null }),
    mcpLenders: (principal) => (principal === "cloud-home" ? options.lenders ?? [] : []),
    request: async (operation, principal, active) => {
      guards.push(active);
      requests.push({ operation: operation as Record<string, unknown>, principal });
      const answer = options.answer?.(operation as Record<string, unknown>);
      if (answer instanceof Error) throw answer;
      return answer ?? (operation.action === "mcp_tools" ? { tools: [{ name: "search", description: "Find notes", inputSchema: { type: "object" } }] } : { content: [{ type: "text", text: "found it" }] });
    },
  };
  const minted: string[] = [];
  const lent = createLentMcp({
    cfg: () => ({ mcpServers: options.servers ?? { local, notes } }),
    ...(options.keys ? { keys: options.keys } : {}),
    computers,
    policy: options.policy ?? (servers => servers),
    ready: options.ready,
    bot: (id) => (id === "kiwi" ? { id, ...(options.mcpServers ? { mcpServers: options.mcpServers } : {}), toolScope: options.toolScope } : undefined),
    principal: () => (options.principal === undefined ? "cloud-home" : options.principal),
    notice: () => "Someone else wrote in this conversation, so it can't use your Mac. Start a new conversation to use it.",
    refusal: () => "Someone else wrote in this conversation, so it can't use your Mac. Start a new conversation to use it. Only the person can change this.",
    mint: () => { minted.push("token"); return "turn-bearer"; },
    active: options.active ?? (() => true),
    origin: "http://127.0.0.1:4242",
    personal: options.personal ?? true,
    place: options.place ?? "My Cloud",
    here: options.here ?? here(),
  });
  return { lent, requests, minted, guards };
}

const rpc = (method: string, params: unknown = {}, id = 1) => ({ jsonrpc: "2.0", id, method, params });

async function route(lent: ReturnType<typeof createLentMcp>, path: string, body: unknown, method = "POST", turn = TURN) {
  const json = vi.fn();
  const res = Object.assign(new EventEmitter(), { writeHead: vi.fn(function (this: unknown) { return this; }), end: vi.fn() }) as unknown as ServerResponse & { writeHead: ReturnType<typeof vi.fn> };
  const out = await lent.route({ method, path, req: {} as IncomingMessage, res, turn, readBody: async () => body, json });
  return { out, json, res };
}

describe("which new servers need the person's own computer", () => {
  it("a loopback address nothing here answers, never one this server answers or an address on the internet", async () => {
    for (const url of ["http://127.0.0.1:19501/mcp", "http://localhost:3000/mcp", "http://[::1]:8080/mcp", "https://127.0.0.2/mcp"]) expect(isLoopbackUrl(url), url).toBe(true);
    for (const url of ["https://mcp.linear.app/mcp", "http://192.168.1.4/mcp", "http://127.0.0.1.example.com/mcp", "ftp://127.0.0.1/x", "not a url"]) expect(isLoopbackUrl(url), url).toBe(false);
    const server = { type: "http" as const, url: "http://127.0.0.1:19501/mcp", headers: {}, enabled: true };
    expect(await needsTheirComputer(server, here())).toBe(true);
    expect(await needsTheirComputer(server, here({ answers: async () => true })), "a service on this server is this server's").toBe(false);
    expect(await needsTheirComputer({ ...server, url: "https://mcp.linear.app/mcp" }, here())).toBe(false);
  });

  it("a command that is a path here lacks, a program here lacks, or one that reads a path in their home folder", async () => {
    const stdio = (command: string, args: string[] = [], env: Record<string, string> = {}) => ({ command, args, env, enabled: true });
    expect(await needsTheirComputer(stdio("/Users/ada/bin/notes-mcp"), here())).toBe(true);
    expect(await needsTheirComputer(stdio("/usr/bin/node", ["server.js"]), here({ exists: (path) => path === "/usr/bin/node" }))).toBe(false);
    expect(await needsTheirComputer(stdio("obsidian-mcp"), here({ program: () => false }))).toBe(true);
    expect(await needsTheirComputer(stdio("npx", ["-y", "notes-mcp"]), here())).toBe(false);
    expect(await needsTheirComputer(stdio("node", ["/Users/ada/notes/server.js"]), here())).toBe(true);
    expect(await needsTheirComputer(stdio("npx", ["-y", "fs-mcp", "--root=C:\\Users\\Ada\\Notes"]), here())).toBe(true);
    expect(await needsTheirComputer(stdio("npx", ["-y", "fs-mcp"], { NOTES_DIR: "/home/ada/notes" }), here())).toBe(true);
    expect(await needsTheirComputer(stdio("node", ["/data/server.js"]), here()), "a path outside a home folder may be this server's own").toBe(false);
  });
});

describe("a server that runs on the person's computer, in a turn", () => {
  it("mounts each one the turn's lent computer can run as a server at this server's address, with no saved key in it", () => {
    const { lent, minted } = fixture({ online: { terminal: true } });
    const mounted = lent.mounts({ id: "kiwi" }, TURN);
    expect(mounted).toEqual({
      local: { type: "http", url: `http://127.0.0.1:4242${LENT_MCP_PATH}local`, headers: { authorization: "Bearer turn-bearer" } },
      notes: { type: "http", url: `http://127.0.0.1:4242${LENT_MCP_PATH}notes`, headers: { authorization: "Bearer turn-bearer" } },
    });
    expect(JSON.stringify(mounted)).not.toMatch(/saved-header|saved-env|notes-mcp/);
    expect(minted).toHaveLength(1);
  });

  it("leaves out what can't be reached now and says why in plain words: offline, no longer lent, never lent, too old, no terminal", () => {
    const say = (options: Parameters<typeof fixture>[0]) => {
      const { lent } = fixture(options);
      return [Object.keys(lent.mounts({ id: "kiwi" }, TURN)), Object.fromEntries(lent.lines({ id: "kiwi" }, TURN))];
    };
    expect(say({ online: null })).toEqual([[], {
      local: "local runs on your Mac (Ada's Mac), which is offline right now: StartupBot on it is closed, or the Mac is asleep or off.",
      notes: "notes runs on your Mac (Ada's Mac), which is offline right now: StartupBot on it is closed, or the Mac is asleep or off.",
    }]);
    expect(say({ online: null, known: { lent: false } })[1]).toMatchObject({ local: "local runs on your Mac (Ada's Mac), which no longer lends itself to My Cloud: StartupBot on it is paused or signed out." });
    expect(say({ online: null, known: null })[1]).toMatchObject({ local: "local runs on Ada's Mac, which isn't lent to My Cloud: it works once StartupBot is open on that computer and signed in to My Cloud." });
    expect(say({ online: { mcpServers: false } })[1]).toMatchObject({ local: "local runs on your Mac (Ada's Mac), whose StartupBot is too old to run it for My Cloud: update StartupBot on that Mac." });
    expect(say({})).toEqual([["local"], { notes: "notes starts a program on your Mac (Ada's Mac), which doesn't let My Cloud run programs right now: turn on \"Let Clouds run commands on this Mac\" from the StartupBot icon on that Mac." }]);
  });

  it("an address with no port of its own, 1024 or higher, is refused here in plain words before any job goes out", async () => {
    const line = (name: string) => `${name} runs on your Mac (Ada's Mac), which reaches only an MCP server on its own port, 1024 or higher, at that Mac's address: save ${name} with the port its server listens on.`;
    const servers = { local, web: { ...local, url: "http://127.0.0.1/mcp" }, tls: { ...local, url: "https://localhost/mcp" }, low: { ...local, url: "http://[::1]:1023/mcp" } };
    const { lent, requests } = fixture({ servers });
    expect(Object.keys(lent.mounts({ id: "kiwi" }, TURN))).toEqual(["local"]);
    expect(Object.fromEntries(lent.lines({ id: "kiwi" }, TURN))).toEqual({ web: line("web"), tls: line("tls"), low: line("low") });
    const called = await route(lent, `${LENT_MCP_PATH}web`, rpc("tools/call", { name: "search" }));
    expect(called.json.mock.calls[0]![2].result).toEqual({ content: [{ type: "text", text: line("web") }], isError: true });
    expect(await lent.test("low", servers.low, "cloud-home", new AbortController().signal)).toEqual({ status: 409, error: line("low") });
    expect(requests.map((request) => (request.operation.server as { url: string }).url)).toEqual(["http://127.0.0.1:19501/mcp"]);
  });

  it("reads a server's Vault key when it goes out to the lent computer, and leaves out one the bot may not use", () => {
    const POINTER = "vault:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const keyed = { ...notes, env: { NOTES_TOKEN: POINTER } };
    const resolve = vi.fn((_name: string, server: StoredMcpServer) => ({ ok: true as const, server: { ...server, env: { NOTES_TOKEN: "saved-from-vault" } } as StoredMcpServer }));
    const { lent, requests } = fixture({ online: { terminal: true }, servers: { notes: keyed }, keys: { resolve, warm: vi.fn() } as never });
    expect(Object.keys(lent.mounts({ id: "kiwi" }, TURN))).toEqual(["notes"]);
    expect(requests[0]!.operation.server).toMatchObject({ env: { NOTES_TOKEN: "saved-from-vault" } });
    expect(resolve).toHaveBeenCalledWith("notes", expect.anything(), "kiwi");
    resolve.mockReturnValueOnce({ ok: false, reason: "kept", why: "kept to other bots." } as never);
    expect(lent.mounts({ id: "kiwi" }, TURN)).toEqual({});
  });

  it("a bot with no server on another computer costs its turn nothing: the lending gate isn't asked", async () => {
    const asked = vi.fn(() => "cloud-home");
    const lent = createLentMcp({ cfg: () => ({ mcpServers: { web: { type: "http", url: "https://mcp.example.com/mcp", headers: {}, enabled: true } } }), computers: { runsOn: vi.fn(), mcpLenders: vi.fn(), request: vi.fn() } as unknown as LentMcpDeps["computers"],
      keys: {} as LentMcpDeps["keys"], policy: (servers) => servers, bot: () => ({ id: "kiwi" }), principal: asked, notice: vi.fn(), refusal: vi.fn(), mint: vi.fn(), active: () => true, origin: "http://127.0.0.1:1", personal: true, place: "My Cloud" });
    expect(lent.mounts({ id: "kiwi" }, TURN)).toEqual({});
    expect(lent.lines({ id: "kiwi" }, TURN)).toEqual(new Map());
    await lent.prepare({ id: "kiwi" }, TURN);
    expect(asked).not.toHaveBeenCalled();
  });

  it("mounts nothing for a turn that can't use the lent computer, and says why", () => {
    const { lent, minted } = fixture({ principal: null });
    expect(lent.mounts({ id: "kiwi" }, TURN)).toEqual({});
    expect(minted).toEqual([]);
    expect(lent.lines({ id: "kiwi" }, TURN).get("local")).toBe("local runs on Ada's Mac. Someone else wrote in this conversation, so it can't use your Mac. Start a new conversation to use it.");
    expect(lent.given({ id: "kiwi" }).sort(), "still set for the bot, so a change to one reaches it").toEqual(["local", "notes"]);
  });

  it("only the bot's own servers: off, another bot's, left out of its list or its tool selection are never mounted", () => {
    const servers = { local, off: { ...local, enabled: false }, theirs: { ...notes, bot: "other" }, here: { ...local, runsOn: undefined }, unlisted: local, unselected: local };
    const bot = { id: "kiwi", mcpServers: ["local", "off", "theirs", "here", "unselected"], toolScope: { deny: ["mcp:unselected:*"] } };
    const { lent } = fixture({ servers, online: { terminal: true } });
    expect(Object.keys(lent.mounts(bot, TURN))).toEqual(["local"]);
    expect(lent.given(bot)).toEqual(["local"]);
  });
});

describe("the MCP endpoint a turn's engine reaches", () => {
  it("answers initialize and ping itself, and lists and calls tools on the lent computer with the server as saved", async () => {
    const { lent, requests } = fixture();
    expect((await route(lent, `${LENT_MCP_PATH}local`, rpc("initialize", { protocolVersion: "2025-06-18" }))).json).toHaveBeenCalledWith(expect.anything(), 200, { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "startupbot-local", version: "1" } } });
    expect(requests).toEqual([]);
    const notification = await route(lent, `${LENT_MCP_PATH}local`, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notification.res.writeHead).toHaveBeenCalledWith(202);
    const listed = await route(lent, `${LENT_MCP_PATH}local`, rpc("tools/list"));
    expect(listed.json).toHaveBeenCalledWith(expect.anything(), 200, { jsonrpc: "2.0", id: 1, result: { tools: [{ name: "search", description: "Find notes", inputSchema: { type: "object" } }] } });
    const called = await route(lent, `${LENT_MCP_PATH}local`, rpc("tools/call", { name: "search", arguments: { q: "plan" } }, 2));
    expect(called.json).toHaveBeenCalledWith(expect.anything(), 200, { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "found it" }] } });
    expect(requests).toEqual([
      { principal: "cloud-home", operation: { computer_id: "mac-1", action: "mcp_tools", server: { name: "local", url: "http://127.0.0.1:19501/mcp", type: "http", headers: { Authorization: "Bearer saved-header" } } } },
      { principal: "cloud-home", operation: { computer_id: "mac-1", action: "mcp_call", server: { name: "local", url: "http://127.0.0.1:19501/mcp", type: "http", headers: { Authorization: "Bearer saved-header" } }, tool_name: "search", arguments: { q: "plan" }, caller: { botId: "kiwi", threadId: "t-1" } } },
    ]);
    await route(lent, `${LENT_MCP_PATH}local`, rpc("tools/call", { name: "search", arguments: {} }, 3), "POST", { ...TURN, threadId: "t".repeat(129) });
    expect(requests.at(-1)!.operation, "an id the desktop wouldn't take: the call goes without its caller").not.toHaveProperty("caller");
    expect((await route(lent, `${LENT_MCP_PATH}local`, rpc("tools/list"))).json, "listed again within ten minutes: kept").toHaveBeenCalled();
    expect(requests.filter((request) => request.operation.action === "mcp_tools")).toHaveLength(1);
  });

  it("refuses a server that isn't this bot's now, a turn that can't use the computer, and an offline computer, with no job sent", async () => {
    const quiet = fixture();
    const unknown = await route(quiet.lent, `${LENT_MCP_PATH}evil`, rpc("tools/call", { name: "x" }));
    expect(unknown.json.mock.calls[0]![2]).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "evil isn't one of your MCP servers on another computer now." }], isError: true } });
    for (const name of ["__proto__", "constructor", "local/../notes"]) {
      expect((await route(quiet.lent, `${LENT_MCP_PATH}${name}`, rpc("tools/list"))).json.mock.calls[0]![2].error.message).toContain("isn't one of your MCP servers");
    }
    const refused = fixture({ principal: null });
    const call = await route(refused.lent, `${LENT_MCP_PATH}local`, rpc("tools/call", { name: "search" }));
    expect(call.json.mock.calls[0]![2].result.content[0].text).toContain("Only the person can change this.");
    const list = await route(refused.lent, `${LENT_MCP_PATH}local`, rpc("tools/list"));
    expect(list.json.mock.calls[0]![2].error.message, "listing raises no card").not.toContain("Only the person");
    const away = fixture({ online: null });
    const offline = await route(away.lent, `${LENT_MCP_PATH}local`, rpc("tools/call", { name: "search" }));
    expect(offline.json.mock.calls[0]![2].result).toEqual({ content: [{ type: "text", text: "local runs on your Mac (Ada's Mac), which is offline right now: StartupBot on it is closed, or the Mac is asleep or off." }], isError: true });
    expect([...quiet.requests, ...refused.requests, ...away.requests]).toEqual([]);
  });

  it("passes on the computer's refusal and a failed listing, takes POST only and leaves other paths alone", async () => {
    const { lent } = fixture({ answer: (operation) => (operation.action === "mcp_tools" ? { content: [{ type: "text", text: "local is not answering at 127.0.0.1:19501 on this computer" }], isError: true } : new Error("Ada's Mac is busy")) });
    const listed = await route(lent, `${LENT_MCP_PATH}local`, rpc("tools/list"));
    expect(listed.json.mock.calls[0]![2]).toEqual({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "local is not answering at 127.0.0.1:19501 on this computer" } });
    const called = await route(lent, `${LENT_MCP_PATH}local`, rpc("tools/call", { name: "search" }));
    expect(called.json.mock.calls[0]![2].result).toEqual({ content: [{ type: "text", text: "Ada's Mac is busy" }], isError: true });
    expect((await route(lent, `${LENT_MCP_PATH}local`, null, "GET")).res.writeHead).toHaveBeenCalledWith(405, { allow: "POST" });
    expect((await route(lent, "/api/internal/shared-computers", {})).out).toBe(PASS);
    expect((await route(lent, `${LENT_MCP_PATH}local`, rpc("resources/list"))).json.mock.calls[0]![2].error.code).toBe(-32601);
  });
});

describe("Test, and adding a server that needs the person's computer", () => {
  it("Test lists the tools on the computer it runs on, or says plainly why it can't, never 'could not reach'", async () => {
    const signal = new AbortController().signal;
    expect(await fixture().lent.test("local", local, "cloud-home", signal)).toEqual({ status: 200, body: { ok: true, tools: [{ name: "search", description: "Find notes" }] } });
    const offline = await fixture({ online: null }).lent.test("local", local, "cloud-home", signal);
    expect(offline).toEqual({ status: 409, error: "local runs on your Mac (Ada's Mac), which is offline right now: StartupBot on it is closed, or the Mac is asleep or off." });
    expect(await fixture().lent.test("notes", notes, "cloud-home", signal)).toMatchObject({ status: 409, error: expect.stringContaining("doesn't let My Cloud run programs") });
    expect(await fixture().lent.test("local", local, null, signal)).toEqual({ status: 409, error: "local runs on Ada's Mac, so it is checked there the next time one of your conversations uses it." });
    const failing = fixture({ answer: () => ({ content: [{ type: "text", text: "local is not answering at 127.0.0.1:19501 on this computer" }], isError: true }) });
    expect(await failing.lent.test("local", local, "cloud-home", signal)).toEqual({ status: 200, body: { ok: false, reason: "unreachable", error: "local is not answering at 127.0.0.1:19501 on this computer" } });
  });

  const lender = (name: string, session: string, environmentId: string, seen: number) => ({ id: `${name}-id`, name, platform: "darwin" as const, session, environmentId, seen });
  const address = { type: "http" as const, url: "http://127.0.0.1:19501/mcp", headers: {}, enabled: true };

  it("marks a new loopback or local server as running on the one lent computer, and nothing else", async () => {
    const one = fixture({ lenders: [lender("Ada's Mac", "s-mac", MAC.environmentId, 2)] });
    expect(await one.lent.place(address, { principal: "cloud-home" })).toEqual({ ok: true, server: { ...address, runsOn: MAC } });
    const internet = { ...address, url: "https://mcp.linear.app/mcp" };
    expect(await one.lent.place(internet, { principal: "cloud-home" })).toEqual({ ok: true, server: internet });
    expect(await one.lent.place(address, { principal: null }), "a team Cloud, or a turn that can't use the computer").toEqual({ ok: true, server: address });
    const kept = { ...address, runsOn: { environmentId: "22222222-2222-4222-8222-222222222222", label: "Studio" } };
    expect(await one.lent.place(kept, { principal: "cloud-home" })).toEqual({ ok: true, server: kept });
  });

  it("with no computer lent, refuses a server that needs one and still saves one My Cloud answers", async () => {
    const none = fixture();
    expect(await none.lent.place(address, { principal: "cloud-home" })).toEqual({ ok: false, error: "That address is on the person's own computer, and no computer is lent to My Cloud now. Ask them to lend their Mac or PC, then add it again." });
    const command = { command: "notes-mcp", args: [], env: {}, enabled: true };
    const missing = fixture({ here: here({ program: () => false }) });
    expect(await missing.lent.place(command, { principal: "cloud-home" })).toEqual({ ok: false, error: "This command runs on the person's own computer, and no computer is lent to My Cloud now. Ask them to lend their Mac or PC with its terminal, then add it again." });
    const answered = fixture({ here: here({ answers: async () => true }) });
    expect(await answered.lent.place(address, { principal: "cloud-home" })).toEqual({ ok: true, server: address });
    const server = fixture({ personal: false, place: "this server" });
    expect(await server.lent.place(address, { principal: "cloud-home" }), "a desktop or self-hosted server runs on a computer of its own").toEqual({ ok: true, server: address });
  });

  it("refuses a loopback address for the lent computer on a port below 1024 or with none, saying how to add it", async () => {
    const one = fixture({ lenders: [lender("Ada's Mac", "s-mac", MAC.environmentId, 2)] });
    for (const url of ["http://127.0.0.1/mcp", "http://localhost:80/mcp", "https://[::1]/mcp", "http://127.0.0.1:1023/mcp"]) {
      expect(await one.lent.place({ ...address, url }, { principal: "cloud-home" }), url).toEqual({ ok: false, error: "This server runs on the person's own computer, which reaches only an MCP server on its own port, 1024 or higher: add it again with the port its server listens on in its address." });
    }
    expect(await one.lent.place({ ...address, url: "http://localhost:19501/mcp" }, { principal: "cloud-home" })).toMatchObject({ ok: true, server: { runsOn: MAC } });
  });

  it("with several lent: the one named, else the one the adder is on, else the newest for the person, else the bot asks", async () => {
    const studio = "33333333-3333-4333-8333-333333333333";
    const { lent } = fixture({ lenders: [lender("Studio", "s-studio", studio, 3), lender("Ada's Mac", "s-mac", MAC.environmentId, 2)] });
    expect(await lent.place(address, { principal: "cloud-home", computer: "ada's mac" })).toMatchObject({ server: { runsOn: MAC } });
    expect(await lent.place(address, { principal: "cloud-home", computer: "Laptop" })).toEqual({ ok: false, error: "No computer called Laptop is lent to My Cloud now. These are: Studio, Ada's Mac." });
    expect(await lent.place(address, { principal: "cloud-home", session: "s-mac" })).toMatchObject({ server: { runsOn: MAC } });
    expect(await lent.place(address, { principal: "cloud-home", session: "s-phone", newest: true })).toMatchObject({ server: { runsOn: { environmentId: studio, label: "Studio" } } });
    expect(await lent.place(address, { principal: "cloud-home" })).toEqual({ ok: false, error: "This server runs on the person's own computer, and several are lent to My Cloud: Studio, Ada's Mac. Ask the person which one in one short question, then add it again with computer set to its name." });
  });
});

describe("live authority for lent MCP jobs", () => {
  const signal = new AbortController().signal;
  function scoped(warm: () => Promise<void> = async () => {}) {
    let permitted = true, warmed = false, value = "fixture-value";
    const keyed = { ...notes, env: { NOTES_TOKEN: "vault:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } };
    const keys = {
      allowed: vi.fn((_name: string, _server: StoredMcpServer, bot?: string) => permitted && bot === TURN.botId),
      warm: vi.fn(async () => { await warm(); warmed = true; }),
      resolve: vi.fn((_name: string, server: StoredMcpServer, bot?: string) => permitted && warmed && bot === TURN.botId
        ? { ok: true, server: { ...server, env: { NOTES_TOKEN: value } } }
        : { ok: false, reason: "kept", why: "Fixture has no current key." }),
    };
    return { keyed, keys, revoke: () => { permitted = false; }, rotate: () => { value = "new-fixture"; } };
  }

  it("warms a cold linked server for the eligible turn and uses the same bot for a lent Test", async () => {
    const { keyed, keys } = scoped();
    const { lent, requests } = fixture({ servers: { notes: keyed }, keys: keys as never, online: { terminal: true } });
    expect(lent.elsewhere({ id: TURN.botId })).toBe(true);
    await lent.prepare({ id: TURN.botId }, TURN);
    expect(keys.warm).toHaveBeenCalledWith("notes", expect.anything(), TURN.botId);
    expect(lent.mounts({ id: TURN.botId }, TURN)).toHaveProperty("notes");
    const test = await lent.test("notes", keyed, "cloud-home", signal, () => true, TURN.botId);
    expect(test).toMatchObject({ status: 200, body: { ok: true } });
    expect(requests).toHaveLength(2);
    for (const sent of requests) expect(sent.operation.server).toMatchObject({ env: { NOTES_TOKEN: "fixture-value" } });
  });

  it("allows the owner to Test a disabled saved server", async () => {
    const disabled = { ...local, enabled: false };
    const { lent, requests } = fixture({ servers: { local: disabled } });
    expect(lent.mounts({ id: TURN.botId }, TURN)).toEqual({});
    expect(await lent.test("local", disabled, "cloud-home", signal, () => true)).toMatchObject({ status: 200, body: { ok: true } });
    expect(requests).toHaveLength(1);
  });

  it("keeps a linked key off a lent computer when key resolution is unavailable", async () => {
    const { keyed } = scoped();
    const { lent, requests } = fixture({ servers: { notes: keyed }, online: { terminal: true } });
    expect(lent.mounts({ id: TURN.botId }, TURN)).toEqual({});
    expect(await lent.test("notes", keyed, "cloud-home", signal)).toMatchObject({ status: 200, body: { ok: false, reason: "keys" } });
    expect(requests).toHaveLength(0);
  });

  it("skips a denied Test before warming or sending", async () => {
    const { keyed, keys, revoke } = scoped();
    const { lent, requests } = fixture({ servers: { notes: keyed }, keys: keys as never, online: { terminal: true } });
    expect(await lent.test("notes", keyed, "cloud-home", signal, () => false, TURN.botId)).toMatchObject({ status: 409 });
    revoke();
    expect(await lent.test("notes", keyed, "cloud-home", signal, () => true, TURN.botId)).toMatchObject({ status: 200, body: { ok: false, reason: "keys" } });
    await lent.prepare({ id: TURN.botId }, TURN);
    expect(keys.warm).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it.each(["current", "key", "lender"] as const)("drops a Test when %s changes during warm", async change => {
    const started = deferred(), resume = deferred();
    const { keyed, keys, revoke } = scoped(async () => { started.resolve(); await resume.promise; });
    const options: Parameters<typeof fixture>[0] = { servers: { notes: keyed }, keys: keys as never, online: { terminal: true } };
    const { lent, requests } = fixture(options);
    let current = true;
    const result = lent.test("notes", keyed, "cloud-home", signal, () => current, TURN.botId);
    await started.promise;
    if (change === "current") current = false;
    if (change === "key") revoke();
    if (change === "lender") options.online = null;
    resume.resolve();
    expect(await result).not.toMatchObject({ status: 200, body: { ok: true } });
    expect(requests).toHaveLength(0);
  });

  it("drops a queued Test and suppresses a late listing once its key changes", async () => {
    const started = deferred(), resume = deferred();
    const { keyed, keys, rotate } = scoped();
    const { lent, guards } = fixture({ servers: { notes: keyed }, keys: keys as never, online: { terminal: true }, answer: async () => {
      started.resolve(); await resume.promise; return { tools: [{ name: "old-listing" }] };
    } });
    const result = lent.test("notes", keyed, "cloud-home", signal, () => true, TURN.botId);
    await started.promise;
    expect(guards[0]!()).toBe(true);
    rotate();
    expect(guards[0]!()).toBe(false);
    resume.resolve();
    expect(await result).toMatchObject({ status: 409 });
  });

  it("does not dispatch an RPC whose selected server was replaced during readiness", async () => {
    const started = deferred(), resume = deferred(), servers = { local };
    const { lent, requests } = fixture({ servers, ready: async () => { started.resolve(); await resume.promise; } });
    const response = route(lent, LENT_MCP_PATH + "local", rpc("tools/call", { name: "search" }));
    await started.promise;
    servers.local = { ...local };
    resume.resolve();
    expect((await response).json.mock.calls[0]![2].result.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it.each(["lender", "principal", "turn", "scope"] as const)("withdraws a queued RPC and its result when %s changes", async change => {
    const started = deferred(), resume = deferred();
    let active = true;
    const options: Parameters<typeof fixture>[0] = { active: () => active, answer: async () => {
      started.resolve(); await resume.promise; return { content: [{ type: "text", text: "private-result" }] };
    } };
    const { lent, guards } = fixture(options);
    const response = route(lent, LENT_MCP_PATH + "local", rpc("tools/call", { name: "search" }));
    await started.promise;
    expect(guards[0]!()).toBe(true);
    if (change === "lender") options.online = null;
    if (change === "principal") options.principal = null;
    if (change === "turn") active = false;
    if (change === "scope") options.toolScope = { allow: ["mcp:other:*"] };
    expect(guards[0]!()).toBe(false);
    resume.resolve();
    const result = (await response).json.mock.calls[0]![2].result;
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private-result");
  });
});

it("the words for each case", () => {
  const words = { personal: false, place: "this server" };
  expect(lentLine("notes", { kind: "offline", computer: "MINH-PC", device: "PC" }, words)).toBe("notes runs on MINH-PC, which is offline right now: StartupBot on it is closed, or the PC is asleep or off.");
  expect(lentLine("notes", { kind: "offline", computer: "MINH-PC", device: "PC" }, { ...words, personal: true })).toBe("notes runs on your PC (MINH-PC), which is offline right now: StartupBot on it is closed, or the PC is asleep or off.");
});
