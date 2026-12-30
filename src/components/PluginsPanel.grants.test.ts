// @vitest-environment happy-dom
import { act, createElement, Fragment, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bot, InstanceInfo } from "@/state/store";

const fixture = vi.hoisted(() => ({
  state: { pluginsSurface: "apps", bots: [] as unknown[], instances: [] as unknown[], config: null as unknown },
  dispatch: vi.fn(),
  user: "alice" as string | null,
  switchable: false,
  launch: vi.fn(async (_url: string) => true),
  admin: true as boolean | null,
  services: {} as Record<string, unknown>,
  after: undefined as unknown,
  email: null as boolean | null,
  extraCards: [] as string[],
}));

vi.mock("@/state/store", () => ({
  api: vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/connectors/composio-users/refresh") {
      return { available: true, choose: fixture.switchable, others: [{ userId: "bob", apps: ["apollo"] }] };
    }
    if (path === "/api/connectors/composio-users") {
      if (init?.method === "POST") fixture.user = JSON.parse(String(init.body)).userId;
      if (!fixture.user) throw new Error("Offline");
      return { available: true, current: { userId: fixture.user, apps: Object.keys(fixture.services) } };
    }
    if (path === "/api/connectors/catalog") {
      const cards = ["apollo", ...fixture.extraCards].map((slug) => ({ slug, label: slug[0]!.toUpperCase() + slug.slice(1), blurb: "leads", logo: null, domain: null }));
      return { cards, source: "api", configured: true, mode: "self-hosted" };
    }
    if (path.endsWith("/authorize")) return { url: "https://auth.example.com/connect" };
    if (path.startsWith("/api/connectors?services=")) return { services: { [path.slice("/api/connectors?services=".length)]: fixture.after } };
    if (init?.method === "DELETE") return {};
    throw new Error(`unexpected ${path}`);
  }),
  useStore: () => ({ state: fixture.state, dispatch: fixture.dispatch }),
}));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => fixture.admin }));
vi.mock("@/lib/connected-apps", () => ({
  forgetConnectedApps: vi.fn(),
  preloadConnectedApps: vi.fn(async () => ({ services: fixture.services, authoritative: true })),
  connectorStatusMemory: () => null,
  rememberConnectorStatus: () => {},
  ownAppsPossible: () => false,
}));
vi.mock("@/lib/connected-apps-cache", () => ({ readCachedInventory: () => null, writeCachedInventory: () => {} }));
vi.mock("@/lib/connector-oauth", async (original) => ({
  ...await original<typeof import("@/lib/connector-oauth")>(),
  reserveConnectionPage: () => ({ open: fixture.launch, cancel: () => {} }),
}));
vi.mock("@/lib/product-events", () => ({ connectorConnect: vi.fn() }));
vi.mock("./McpServersPanel", () => ({ McpServersPanel: () => null }));
vi.mock("./github/GithubAppCard", () => ({ GITHUB_CARD_SEARCH: "github git", GITHUB_CARD_CATEGORIES: ["Developer tools"], GithubAppCard: () => null }));
vi.mock("@/lib/github-sign-in", () => ({ useGithubConnected: () => null, useGithubShown: () => true }));
vi.mock("./XCard", () => ({ X_CARD_SEARCH: "x", XCard: () => null }));
vi.mock("./PostizCard", () => ({ PostizCard: () => null }));
vi.mock("./EmailCard", () => ({
  EmailCard: ({ onConnection }: { onConnection: (connected: boolean | null) => void }) => {
    useEffect(() => onConnection(fixture.email), [onConnection]);
    return null;
  },
}));
vi.mock("./Avatar", () => ({ BotAvatar: () => null }));

import { api } from "@/state/store";
import { forgetConnectedApps, preloadConnectedApps } from "@/lib/connected-apps";
import { AppGrantNotice, connectAppFromBot, showAppGrantNotice } from "./AppGrantPrompt";
const { PluginsPanel } = await import("./PluginsPanel");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const claude = { instanceId: "claude", capabilities: { composioMcp: true } } as unknown as InstanceInfo;
const bot = (id: string, extra: Partial<Bot> = {}) => ({ id, name: id[0]!.toUpperCase() + id.slice(1), color: "blue", modelSelection: { instanceId: "claude", model: "m" }, ...extra }) as unknown as Bot;
const active = { connected: true, accounts: [{ id: "ca_new", alias: "work", status: "ACTIVE" }] };

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const open = async () => {
  await act(async () => root.render(createElement(Fragment, null, createElement(PluginsPanel), createElement(AppGrantNotice))));
  await flush();
};
const toast = () => document.body.querySelector<HTMLElement>("[data-access-toast]");
const tile = (slug = "apollo") => host.querySelector<HTMLElement>(`[data-app-tile="${slug}"]`)!;
const button = (scope: ParentNode, label: string) => Array.from(scope.querySelectorAll("button")).find((candidate) => candidate.textContent === label || candidate.getAttribute("aria-label") === label)!;
const prompt = () => host.querySelector<HTMLElement>("[data-app-grant-prompt]");
const switchOf = (name: string) => prompt()!.querySelector<HTMLElement>(`[aria-label="${name} can use Apollo"]`)!;
const click = (element: HTMLElement) => act(async () => { element.click(); });
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const startConnection = async (slug: string) => {
  await click(tile(slug).querySelector("button")!);
  await type(tile(slug).querySelector("form input") as HTMLInputElement, "work");
  await act(async () => { tile(slug).querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await flush();
};
const connectApp = async (slug: string, resume = false) => {
  await startConnection(slug);
  if (resume) await click(button(tile(slug), "Continue"));
  await settlePoll();
};
const connectApollo = () => connectApp("apollo");
const settlePoll = async () => {
  await act(async () => { vi.advanceTimersByTime(5_000); });
  await flush();
};
const writes = () => fixture.dispatch.mock.calls.map(([action]) => action).filter((action) => action.type === "updateBot");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  fixture.state = { pluginsSurface: "apps", bots: [], instances: [claude], config: null };
  fixture.dispatch.mockReset();
  vi.mocked(api).mockClear();
  vi.mocked(forgetConnectedApps).mockClear();
  fixture.admin = true;
  fixture.user = "alice";
  fixture.switchable = false;
  fixture.launch.mockClear();
  fixture.services = {};
  fixture.after = active;
  fixture.email = null;
  fixture.extraCards = [];
  showAppGrantNotice(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("after connecting an app", () => {
  it.each(["waiting", "resumed", "authorizing"])("drops the original user's %s connection on a dashboard switch", async phase => {
    fixture.switchable = true;
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    fixture.after = { connected: false, pending: true, status: "INITIATED" };
    await open();
    const authorization = Promise.withResolvers<{ url: string }>();
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((path, options) => phase === "authorizing" && path.endsWith("/authorize")
      ? authorization.promise : original(path, options));
    try {
      await startConnection("apollo");
      if (phase === "resumed") {
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        await click(button(tile(), "Continue"));
        expect(fixture.launch).toHaveBeenCalledTimes(2);
      }
      fixture.services = { apollo: active };
      fixture.after = active;
      await click(host.querySelector<HTMLButtonElement>("[data-composio-dashboard-use]")!);
      expect(fixture.user).toBe("bob");
      expect(forgetConnectedApps).toHaveBeenCalledOnce();
      expect(preloadConnectedApps).toHaveBeenLastCalledWith(true);
      expect(vi.mocked(forgetConnectedApps).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(preloadConnectedApps).mock.invocationCallOrder.at(-1)!);
      await act(async () => authorization.resolve({ url: "https://auth.example.com/old-user" }));
      await settlePoll();
      expect(writes()).toEqual([]);
      expect(toast()).toBeNull();
      expect(fixture.launch).not.toHaveBeenCalledWith("https://auth.example.com/old-user");
      expect(button(tile(), "Continue")).toBeUndefined();
      expect(tile().querySelector('[aria-label="Connected"]')).not.toBeNull();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it.each(["switched", "lost", "unknown-at-start", "already-connected", "unchanged"])("checks the self-hosted account at grant time (%s)", async scenario => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    if (scenario === "unknown-at-start") fixture.user = null;
    await open();
    if (scenario === "already-connected") fixture.services = { apollo: active };
    await startConnection("apollo");
    const pending = Promise.withResolvers<{ services: { apollo: typeof active } }>();
    vi.mocked(api).mockReturnValueOnce(pending.promise);
    await settlePoll();
    fixture.user = scenario === "switched" ? "bob" : scenario === "lost" ? null : "alice";
    await act(async () => pending.resolve({ services: { apollo: active } }));
    await flush();
    expect(writes()).toHaveLength(scenario === "unchanged" ? 1 : 0);
    expect(Boolean(toast())).toBe(scenario === "unchanged");
  });

  it.each(["dashboard", "profile", "disconnect"])("revokes the pending grant while checking the account (%s)", async cause => {
    fixture.switchable = true;
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    fixture.after = { connected: true, accounts: [{ id: "ca_new", alias: "work", status: "ACTIVE" }] };
    await open();
    await startConnection("apollo");
    const checking = Promise.withResolvers<{ available: boolean; current: { userId: string } }>();
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((path, options) => path === "/api/connectors/composio-users" && options?.method !== "POST"
      ? checking.promise : original(path, options));
    try {
      await settlePoll();
      expect(writes()).toEqual([]);
      if (cause === "dashboard") {
        await click(host.querySelector<HTMLButtonElement>("[data-composio-dashboard-use]")!);
      } else if (cause === "profile") {
        fixture.state.config = { profile: { email: "other@example.test" } };
        await open();
      } else {
        await click(button(tile(), "Disconnect work from Apollo"));
        fixture.after = { connected: false, status: "not_connected" };
        await click(button(document.body.querySelector("[role=alertdialog]")!, "Disconnect"));
      }
      await act(async () => checking.resolve({ available: true, current: { userId: "alice" } }));
      expect(writes()).toEqual([]);
      expect(toast()).toBeNull();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("does not carry a bot's opt-in over to a different user's next connection", async () => {
    fixture.extraCards = ["bolt"];
    fixture.state.bots = [bot("scout", { composio: false })];
    connectAppFromBot(fixture.dispatch, "scout");
    await open();
    await startConnection("apollo");
    fixture.user = "bob";
    await settlePoll();
    expect(writes()).toEqual([]);
    await connectApp("bolt");
    expect(writes()).toEqual([]);
    expect(toast()?.textContent).toContain("No bot uses Bolt yet.");
  });

  it.each([false, true])("requires one new ACTIVE account with the requested alias (resume=%s)", async resume => {
    const home = { id: "home", alias: "home", status: "ACTIVE" };
    const pending = { id: "work", alias: "work", status: "INITIATED" };
    const other = { id: "other", alias: "work", status: "ACTIVE" };
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    await open();
    await startConnection("apollo");
    if (resume) await click(button(tile(), "Continue"));
    for (const accounts of [[pending, home], [home], [], [{ id: "unknown", status: "ACTIVE" }], [other]]) {
      fixture.after = { connected: true, pending: true, accounts };
      await settlePoll();
      expect(writes()).toEqual([]);
      expect(toast()).toBeNull();
    }
  });

  it.each([true, false])("keeps the pending account's identity when resuming after timeout (same id=%s)", async same => {
    const work = { id: "work", alias: "work", status: "INITIATED" };
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    fixture.after = { connected: false, pending: true, accounts: [work] };
    await open();
    await startConnection("apollo");
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    await click(button(tile(), "Continue"));
    fixture.after = { connected: true, accounts: [{ ...work, id: same ? work.id : "other", status: "ACTIVE" }] };
    await settlePoll();
    expect(writes()).toHaveLength(same ? 1 : 0);
    expect(Boolean(toast())).toBe(same);
  });

  it.each(["identity", "poll"])("respects new bots and bot permission changes while waiting for %s", async stage => {
    const scoped = (id: string) => bot(id, { connectorScopes: { apps: {} } });
    fixture.state.bots = [scoped("ada"), scoped("scout"), scoped("tools"), scoped("unchanged")];
    connectAppFromBot(fixture.dispatch, "ada");
    await open();
    const user = Promise.withResolvers<{ available: boolean; current: { userId: string; apps: string[] } }>();
    if (stage === "identity") vi.mocked(api).mockReturnValueOnce(user.promise);
    await startConnection("apollo");
    fixture.state.bots = [
      bot("ada", { composio: false, connectorScopes: { apps: {} } }),
      bot("scout", { connectorScopes: { apps: { slack: "read" } } }),
      bot("tools", { connectorScopes: { apps: {} }, connectorTools: { slack: { tools: "*" } } }),
      scoped("new"), scoped("unchanged"),
    ];
    await open();
    await act(async () => user.resolve({ available: true, current: { userId: "alice", apps: [] } }));
    await settlePoll();
    expect(writes()).toEqual([{ type: "updateBot", botId: "unchanged", patch: { connectorScopes: { apps: { apollo: "write" } } } }]);
  });

  it.each(["wrong-alias", "missing", "unlabelled", "ambiguous", "inactive", "no-service"] as const)(
    "shows service state without granting a bot access on %s evidence", async scenario => {
      fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
      const work = active.accounts[0]!;
      const accounts = {
        "wrong-alias": [{ ...work, alias: "home" }], missing: [], unlabelled: [{ id: "new", status: "ACTIVE" }],
        ambiguous: [work, { ...work, id: "other" }], inactive: [{ ...work, status: "INITIATED" }], "no-service": [work],
      }[scenario];
      fixture.after = { connected: scenario !== "no-service", accounts };
      await open();
      await connectApp("apollo", true);
      expect(writes()).toEqual([]);
      expect(toast()).toBeNull();
      if (scenario === "wrong-alias") expect(tile().querySelector('[aria-label="Connected"]')).not.toBeNull();
    });

  it.each(["poll", "verification", "timely"])("checks the original ten-minute deadline on Continue (%s)", async phase => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    await open();
    await startConnection("apollo");
    const began = Date.now();
    vi.setSystemTime(began + (phase === "poll" ? 599_000 : 590_000));
    await click(button(tile(), "Continue"));
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((path, options) => {
      if (path === "/api/connectors/composio-users" && phase === "verification") vi.setSystemTime(began + 600_001);
      return original(path, options);
    });
    try {
      await settlePoll();
      expect(writes()).toHaveLength(phase === "timely" ? 1 : 0);
      expect(Boolean(toast())).toBe(phase === "timely");
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("cannot grant bot access from a poll that completes during removal", async () => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    fixture.after = { connected: false, pending: true, accounts: [{ id: "ca_new", alias: "work", status: "INITIATED" }] };
    await open();
    await connectApollo();
    const status = Promise.withResolvers<{ services: { apollo: typeof active } }>();
    const deletion = Promise.withResolvers<object>();
    vi.mocked(api).mockReturnValueOnce(status.promise);
    await settlePoll();
    await click(button(tile(), "Disconnect work from Apollo"));
    vi.mocked(api).mockReturnValueOnce(deletion.promise);
    await click(button(document.body.querySelector("[role=alertdialog]")!, "Disconnect"));
    await act(async () => status.resolve({ services: { apollo: active } }));
    const during = writes();
    fixture.after = { connected: false, status: "not_connected" };
    await act(async () => deletion.resolve({}));
    expect(during).toEqual([]);
    expect(writes()).toEqual([]);
    expect(toast()).toBeNull();
    expect(tile().querySelector('[aria-label="Connected"]')).toBeNull();
  });

  it("is already on for untouched bots, so it writes nothing and says so without asking", async () => {
    fixture.state.bots = [bot("scout"), bot("ada")];
    await open();
    await connectApollo();
    expect(prompt()).toBeNull();
    expect(writes()).toEqual([]);
    expect(toast()?.textContent).toBe("Your bots can now use Apollo.Change");
  });

  it("adds it to a bot with its own app list or tool list, by the same write as the bot's switch", async () => {
    fixture.state.bots = [
      bot("scout", { connectorScopes: { apps: { slack: "read" } } }),
      bot("ada", { connectorTools: { slack: { tools: "*" } } }),
      bot("free"),
    ];
    await open();
    await connectApollo();
    expect(writes()).toEqual([
      { type: "updateBot", botId: "scout", patch: { connectorScopes: { apps: { slack: "read", apollo: "write" } } } },
      { type: "updateBot", botId: "ada", patch: { connectorTools: { slack: { tools: "*" }, apollo: { tools: "*" } } } },
    ]);
    expect(toast()?.textContent).toContain("Your bots can now use Apollo.");
  });

  it.each([false, true])("retains the initiating bot through first sign-in (resume=%s)", async resume => {
    fixture.state.bots = [bot("scout", { composio: false }), bot("ada", { composio: false }), bot("free")];
    connectAppFromBot(fixture.dispatch, "ada");
    fixture.dispatch.mockClear();
    await open();
    await connectApp("apollo", resume);
    expect(vi.mocked(api).mock.calls.filter(([path]) => path.endsWith("/authorize"))).toHaveLength(1);
    expect(writes()).toEqual([{ type: "updateBot", botId: "ada", patch: { composio: true, connectorScopes: { apps: { apollo: "write" } } } }]);
    expect(toast()?.textContent).toContain("Your bots can now use Apollo.");
  });

  it.each([false, true])("does not reactivate other apps after bot sign-in (resume=%s)", async resume => {
    fixture.state.bots = [bot("ada", {
      composio: false,
      connectorScopes: { apps: { slack: "write", gmail: "read" }, accounts: { slack: ["work"] } },
    })];
    connectAppFromBot(fixture.dispatch, "ada");
    fixture.dispatch.mockClear();
    await open();
    await connectApp("apollo", resume);
    expect(writes()).toEqual([{ type: "updateBot", botId: "ada", patch: { composio: true, connectorScopes: { apps: { apollo: "write" } } } }]);
  });

  it("keeps Slack restricted to its approved account when connecting Apollo", async () => {
    const accounts = { slack: ["work"] };
    fixture.state.bots = [bot("ada", { composio: true, connectorScopes: { apps: { slack: "read" }, accounts } })];
    await open();
    await connectApollo();
    expect(writes()).toEqual([{ type: "updateBot", botId: "ada", patch: {
      connectorScopes: { apps: { slack: "read", apollo: "write" }, accounts },
    } }]);
  });

  it("takes the bot it was started from while the Apps pop-up is already open, and only for that one connection", async () => {
    fixture.state.bots = [bot("scout", { composio: false }), bot("ada", { composio: false })];
    await open();
    connectAppFromBot(fixture.dispatch, "ada");
    await flush();
    fixture.dispatch.mockClear();
    await connectApollo();
    expect(writes()).toEqual([{ type: "updateBot", botId: "ada", patch: { composio: true, connectorScopes: { apps: { apollo: "write" } } } }]);

    await act(async () => root.unmount());
    root = createRoot(host);
    fixture.dispatch.mockClear();
    fixture.state.bots = [bot("scout", { composio: false }), bot("ada", { composio: false })];
    await open();
    await connectApollo();
    expect(writes()).toEqual([]);
  });

  it("gives only the next connection to the bot it was started from, not a later one in the same pop-up", async () => {
    fixture.extraCards = ["bolt"];
    fixture.state.bots = [bot("scout", { composio: false }), bot("ada", { composio: false })];
    connectAppFromBot(fixture.dispatch, "ada");
    await open();
    fixture.dispatch.mockClear();
    await connectApollo();
    expect(writes().map((write) => write.botId)).toEqual(["ada"]);

    fixture.dispatch.mockClear();
    await connectApp("bolt");
    expect(writes()).toEqual([]);
  });

  it("says plainly when every bot's apps are off, and Change opens the switches", async () => {
    fixture.state.bots = [bot("scout", { composio: false }), bot("ada", { composio: false })];
    await open();
    await connectApollo();
    expect(writes()).toEqual([]);
    expect(toast()?.textContent).toBe("No bot uses Apollo yet.Change");
    await click(toast()!.querySelector("button")!);
    await flush();
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "togglePlugins", open: true, surface: "apps" });
    expect(toast()).toBeNull();
    expect(prompt()?.textContent).toContain("Which bots can use Apollo?");
    expect(switchOf("Scout").getAttribute("aria-checked")).toBe("false");
    await click(switchOf("Scout"));
    await click(button(prompt()!, "Done"));
    expect(writes()).toEqual([{ type: "updateBot", botId: "scout", patch: { composio: true, connectorScopes: { apps: { apollo: "write" } } } }]);
  });

  it("skips hidden bots and bots whose model can't use apps, and says nothing when no bot is left", async () => {
    fixture.state.bots = [
      bot("ghost", { hidden: true, connectorScopes: { apps: {} } }),
      bot("grok", { connectorScopes: { apps: {} }, modelSelection: { instanceId: "grok", model: "m" } as Bot["modelSelection"] }),
    ];
    await open();
    await connectApollo();
    expect(writes()).toEqual([]);
    expect(toast()).toBeNull();
  });

  it("writes nothing for an app the organization's rules refuse", async () => {
    fixture.state.config = { managedPolicy: { organizationName: "Acme", apps: { allowAll: false, allowlist: ["slack"] } } };
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    await open();
    expect((tile().querySelector("button") as HTMLButtonElement).disabled).toBe(true);
    const { useAppGrants } = await import("./AppGrantPrompt");
    let grants!: ReturnType<typeof useAppGrants>;
    const Probe = () => { grants = useAppGrants({ status: {}, emailConnected: null, inventoryReady: true }); return null; };
    await act(async () => root.render(createElement(Fragment, null, createElement(Probe), createElement(AppGrantNotice))));
    await act(async () => (await grants.prepareGrant("apollo", "Apollo", false))?.(() => true));
    expect(writes()).toEqual([]);
    expect(toast()).toBeNull();
    await act(async () => (await grants.prepareGrant("slack", "Slack", false))?.(() => true));
    expect(writes()).toEqual([{ type: "updateBot", botId: "scout", patch: { connectorScopes: { apps: { slack: "write" } } } }]);
  });

  it("keeps the notice when the Apps pop-up closes at the same moment, and it goes away on its own", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    fixture.state.bots = [bot("scout")];
    const mounted = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
    await act(async () => root.render(createElement(Fragment, null, createElement(PluginsPanel), createElement(AppGrantNotice))));
    await mounted();
    await click(tile().querySelector("button")!);
    await type(tile().querySelector("form input") as HTMLInputElement, "work");
    await act(async () => { tile().querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await mounted();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      root.render(createElement(Fragment, null, createElement(AppGrantNotice)));
    });
    await mounted();
    expect(host.querySelector("[data-app-tile]")).toBeNull();
    expect(toast()?.textContent).toContain("Your bots can now use Apollo.");
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(toast()).toBeNull();
  });

  it("does nothing when the connection failed or was left unfinished", async () => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } }), bot("ada")];
    await open();
    fixture.after = { connected: false, accounts: [{ id: "ca_new", status: "FAILED" }] };
    await connectApollo();
    expect(writes()).toEqual([]);
    expect(toast()).toBeNull();
  });

  it("writes nothing and says nothing on a reconnect", async () => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } }), bot("ada")];
    fixture.services = { apollo: { connected: false, accounts: [{ id: "ca_old", status: "EXPIRED", alias: "work" }] } };
    await open();
    await click(button(tile(), "Reconnect"));
    await flush();
    await settlePoll();
    expect(writes()).toEqual([]);
    expect(toast()).toBeNull();
  });

  it("continues tracking a second account after the first is disconnected without granting access", async () => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    const first = { id: "ca_old", alias: "first", status: "ACTIVE" };
    const second = { id: "ca_new", alias: "second", status: "INITIATED" };
    fixture.services = { apollo: { connected: true, accounts: [first] } };
    fixture.after = { connected: true, pending: true, accounts: [first, second] };
    await open();
    await click(button(tile(), "Add account"));
    await type(tile().querySelector("form input") as HTMLInputElement, "second");
    await act(async () => { tile().querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flush();
    await settlePoll();
    await click(button(tile(), "Disconnect first from Apollo"));
    fixture.after = { connected: false, pending: true, accounts: [second] };
    await click(button(document.body.querySelector("[role=alertdialog]")!, "Disconnect"));
    await flush();
    fixture.after = { connected: true, accounts: [{ ...second, status: "ACTIVE" }] };
    await settlePoll();
    expect(tile().querySelector('[aria-label="Connected"]')).not.toBeNull();
    expect(vi.mocked(api).mock.calls.filter(([path]) => path.endsWith("/authorize"))).toHaveLength(1);
    expect(writes()).toEqual([]);
    expect(toast()).toBeNull();
  });

  it("writes nothing and says nothing when a second account of a connected app is added", async () => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } }), bot("ada")];
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] } };
    fixture.after = { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }, { id: "ca_new", status: "ACTIVE" }] };
    await open();
    await click(button(tile(), "Add account"));
    await type(tile().querySelector("form input") as HTMLInputElement, "second");
    await act(async () => { tile().querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flush();
    await settlePoll();
    expect(writes()).toEqual([]);
    expect(toast()).toBeNull();
  });
});

describe("changing which bots use an app", () => {
  it("filters the list by name and deselects only the matches", async () => {
    fixture.state.bots = ["scout", "ada", "bob"].map((id) => bot(id, { connectorScopes: { apps: { apollo: "write" } } }));
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] } };
    await open();
    await click(button(tile(), "Which bots can use Apollo?"));
    await type(prompt()!.querySelector<HTMLInputElement>('input[type="search"]')!, "ad");
    expect(switchOf("Ada")).not.toBeNull();
    expect(prompt()!.querySelector('[aria-label="Scout can use Apollo"]')).toBeNull();
    await click(button(prompt()!, "Deselect all"));
    await click(button(prompt()!, "Done"));
    expect(writes()).toEqual([{ type: "updateBot", botId: "ada", patch: { connectorScopes: { apps: {} } } }]);
  });

  it("selects only the bots matching the search", async () => {
    fixture.state.bots = ["scout", "ada", "bob"].map((id) => bot(id, { connectorScopes: { apps: {} } }));
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] } };
    await open();
    await click(button(tile(), "Which bots can use Apollo?"));
    await type(prompt()!.querySelector<HTMLInputElement>('input[type="search"]')!, "ad");
    await click(button(prompt()!, "Select all"));
    await click(button(prompt()!, "Done"));
    expect(writes()).toEqual([{ type: "updateBot", botId: "ada", patch: { connectorScopes: { apps: { apollo: "write" } } } }]);
  });

  it("says when no bot matches the search", async () => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] } };
    await open();
    await click(button(tile(), "Which bots can use Apollo?"));
    await type(prompt()!.querySelector<HTMLInputElement>('input[type="search"]')!, "zzz");
    expect(prompt()!.textContent).toContain("No bots match.");
    expect(button(prompt()!, "Select all").hasAttribute("disabled")).toBe(true);
  });

  it.each(["Close", "Escape", "the backdrop"])("changes nothing when dismissed by %s", async (how) => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } }), bot("ada", { connectorScopes: { apps: {} } })];
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] } };
    await open();
    await click(button(tile(), "Which bots can use Apollo?"));
    await click(switchOf("Scout"));
    if (how === "Close") await click(button(prompt()!, "Close"));
    else if (how === "Escape") await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    else await act(async () => { prompt()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(prompt()).toBeNull();
    expect(writes()).toEqual([]);
    expect(fixture.dispatch).not.toHaveBeenCalledWith({ type: "togglePlugins", open: false });
  });
});

describe("the bots using a connected app", () => {
  it("reflects each bot's scopes and changes them there, with the bot's own switch patch", async () => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: { apollo: "write", slack: "write" } } }), bot("ada", { connectorScopes: { apps: { slack: "write" } } }), bot("off", { composio: false })];
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] }, slack: { connected: true, accounts: [{ id: "ca_s", status: "ACTIVE" }] } };
    await open();
    expect(tile().textContent).toContain("Used by Scout");
    expect(tile().textContent).not.toContain("Ada");
    await click(button(tile(), "Which bots can use Apollo?"));
    expect(switchOf("Scout").getAttribute("aria-checked")).toBe("true");
    await click(switchOf("Scout"));
    await click(switchOf("Ada"));
    await click(button(prompt()!, "Done"));
    expect(writes()).toEqual([
      { type: "updateBot", botId: "scout", patch: { connectorScopes: { apps: { slack: "write" } } } },
      { type: "updateBot", botId: "ada", patch: { connectorScopes: { apps: { slack: "write", apollo: "write" } } } },
    ]);
  });

  it("says none yet, and turning off an unscoped bot keeps its other apps, email included", async () => {
    fixture.email = true;
    fixture.state.bots = [bot("off", { composio: false }), bot("all")];
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] }, slack: { connected: true, accounts: [{ id: "ca_s", status: "ACTIVE" }] } };
    await open();
    expect(tile().textContent).toContain("Used by All");
    await click(button(tile(), "Which bots can use Apollo?"));
    await click(switchOf("All"));
    await click(button(prompt()!, "Done"));
    expect(writes()).toEqual([{ type: "updateBot", botId: "all", patch: { connectorScopes: { apps: { slack: "write", email: "write" } } } }]);
    fixture.state.bots = [bot("off", { composio: false })];
    fixture.dispatch.mockClear();
    await act(async () => root.render(createElement(PluginsPanel)));
    await flush();
    expect(tile().textContent).toContain("No bots yet");
  });

  it("offers no change while the inventory can't be trusted", async () => {
    const { preloadConnectedApps } = await import("@/lib/connected-apps");
    vi.mocked(preloadConnectedApps).mockImplementationOnce(async () => ({ services: fixture.services as never, authoritative: false }));
    fixture.state.bots = [bot("scout")];
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] } };
    await open();
    expect(tile().textContent).toContain("Used by Scout");
    expect(button(tile(), "Which bots can use Apollo?")).toBeUndefined();
  });
});

describe("on a Team Cloud", () => {
  beforeEach(() => { fixture.state.config = { team: { name: "Acme" } }; });

  it("a member can see which bots use an app but not change it, and is never asked", async () => {
    fixture.admin = false;
    fixture.state.bots = [bot("scout", { composio: false, yourAccess: "edit" }), bot("ada", { composio: false, yourAccess: "chat" })];
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] } };
    await open();
    expect(tile().textContent).toContain("No bots yet");
    expect(button(tile(), "Which bots can use Apollo?")).toBeUndefined();
    expect(prompt()).toBeNull();
  });

  it("writes nothing and says nothing for a member's own connection, even with one bot", async () => {
    fixture.admin = false;
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } })];
    await open();
    await connectApollo();
    expect(prompt()).toBeNull();
    expect(writes()).toEqual([]);
    expect(toast()).toBeNull();
  });

  it("gives an admin's team app to the team's bots without asking, never to a person's own helper", async () => {
    fixture.state.bots = [bot("scout", { connectorScopes: { apps: {} } }), bot("maus", { connectorScopes: { apps: {} }, defaultBot: { person: "ada@acme.test" } } as Partial<Bot>)];
    await open();
    await connectApollo();
    expect(prompt()).toBeNull();
    expect(writes()).toEqual([{ type: "updateBot", botId: "scout", patch: { connectorScopes: { apps: { apollo: "write" } } } }]);
    expect(toast()?.textContent).toContain("Your bots can now use Apollo.");
  });

  it("leaves each person's own helper out of the choice", async () => {
    fixture.state.bots = [bot("scout"), bot("maus", { defaultBot: { person: "ada@acme.test" } } as Partial<Bot>)];
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", status: "ACTIVE" }] } };
    await open();
    await click(button(tile(), "Which bots can use Apollo?"));
    expect(switchOf("Maus")).toBeNull();
    expect(switchOf("Scout")).not.toBeNull();
  });
});
