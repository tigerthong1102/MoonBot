// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  dispatch: vi.fn(),
  launch: vi.fn(async (_url: string) => true),
}));

vi.mock("@/state/store", () => ({
  api: vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/connectors/catalog") {
      return { cards: [{ slug: "apollo", label: "Apollo", blurb: "leads", logo: null, domain: null }], source: "api", configured: true, mode: "self-hosted" };
    }
    if (path.startsWith("/api/connectors?services=")) return { configured: true, services: fixture.services };
    if (path === "/api/connectors/apollo/authorize") return { url: "https://example.test/authorize" };
    if (init?.method === "DELETE") return {};
    throw new Error(`unexpected ${path}`);
  }),
  useStore: () => ({
    state: { pluginsSurface: "apps", bots: [], instances: [], config: null },
    dispatch: fixture.dispatch,
  }),
}));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("@/lib/connected-apps", () => ({
  preloadConnectedApps: vi.fn(async () => ({ services: fixture.services, authoritative: true })),
  connectorStatusMemory: () => null,
  rememberConnectorStatus: () => {},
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
vi.mock("./EmailCard", () => ({ EmailCard: () => null }));
vi.mock("./Avatar", () => ({ BotAvatar: () => null }));

import { api } from "@/state/store";
import { preloadConnectedApps } from "@/lib/connected-apps";
const { PluginsPanel } = await import("./PluginsPanel");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const open = async () => {
  await act(async () => root.render(createElement(PluginsPanel)));
  await flush();
};
const tile = () => host.querySelector<HTMLElement>('[data-app-tile="apollo"]')!;
const byLabel = (scope: ParentNode, label: string) =>
  Array.from(scope.querySelectorAll("button")).find((candidate) => candidate.textContent === label || candidate.getAttribute("aria-label") === label);
const deletes = () => vi.mocked(api).mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === "DELETE");

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_old", alias: "work", status: "ACTIVE" }] } };
  vi.mocked(api).mockClear();
  fixture.launch.mockClear();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelector("[role=alertdialog]")?.closest(".fixed")?.remove();
});

describe("first sign-in through an older broker", () => {
  async function requestSignIn(simulateDelay = false) {
    await open();
    const button = byLabel(tile(), "Connect");
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
    await submitSignIn(simulateDelay);
  }

  async function submitSignIn(simulateDelay = false) {
    const input = tile().querySelector<HTMLInputElement>("form input")!;
    input.focus();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "work");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    if (simulateDelay) vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    await act(async () => tile().querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  }

  it("offers the verified URL again after a blocked window without a second authorization", async () => {
    fixture.services = { apollo: { connected: false } };
    fixture.launch.mockResolvedValueOnce(false);
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: {}, authoritative: false, verifyFirstConnection: true });
    await requestSignIn();
    const url = "https://example.test/authorize";
    expect(fixture.launch).toHaveBeenCalledExactlyOnceWith(url);
    expect(host.textContent).toContain("Click Continue");
    const resume = byLabel(tile(), "Continue");
    expect(resume?.disabled).toBe(false);
    expect(document.activeElement === resume).toBe(true);
    expect(tile().querySelector("a")?.href).toBe(url);
    await act(async () => resume!.click());
    expect(host.textContent).not.toContain("Click Continue");
    expect(fixture.launch.mock.calls).toEqual([[url], [url]]);
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors/apollo/authorize")).toHaveLength(1);
    expect(deletes()).toEqual([]);
  });

  it.each(["resume", "expire"])("keeps the first link separate from slow status reads until %s", async outcome => {
    fixture.services = { apollo: { connected: false } };
    fixture.launch.mockResolvedValueOnce(false);
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: {}, authoritative: false, verifyFirstConnection: true });
    await requestSignIn(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(150_000); });
    const resume = byLabel(tile(), "Continue");
    expect(resume?.disabled).toBe(false);
    if (outcome === "resume") {
      await act(async () => resume!.click());
      fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_new", status: "ACTIVE", alias: "work" }] } };
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(fixture.launch).toHaveBeenCalledTimes(2);
      expect(tile().querySelector('[aria-label="Connected"]')).not.toBeNull();
    } else {
      await act(async () => { await vi.advanceTimersByTimeAsync(450_000); });
      expect(fixture.launch).toHaveBeenCalledTimes(1);
      expect(byLabel(tile(), "Connect")?.disabled).toBe(false);
    }
    expect(byLabel(tile(), "Continue")).toBeUndefined();
    expect(host.textContent).not.toContain("Click Continue");
    expect(tile().querySelector('a[href="https://example.test/authorize"]')).toBeNull();
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors/apollo/authorize")).toHaveLength(1);
    expect(deletes()).toEqual([]);
  });

  it.each(["INITIATED", "EXPIRED"])("rechecks a stranded %s link without authorizing again", async status => {
    const legacy = { services: {}, authoritative: false, verifyFirstConnection: true } as const;
    fixture.services = { apollo: { connected: false } };
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce(legacy);
    await requestSignIn(true);
    fixture.services = { apollo: { connected: false, pending: status === "INITIATED", status } };
    await act(async () => { await vi.advanceTimersByTimeAsync(150_000); });
    if (status === "INITIATED") expect(byLabel(tile(), "Continue")?.disabled).toBe(false);
    fixture.services = {};
    await act(async () => { await vi.advanceTimersByTimeAsync(450_000); });
    expect(byLabel(tile(), "Connect")?.disabled).not.toBe(false);
    expect(byLabel(tile(), "Continue")).toBeUndefined();
    expect(tile().textContent).not.toContain("disconnect the pending account below");
    fixture.services = { apollo: { connected: false, status: "not_connected" } };
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce(legacy);
    await act(async () => byLabel(host, "Refresh connection status")!.click());
    expect(byLabel(tile(), "Connect")?.disabled).toBe(false);
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors/apollo/authorize")).toHaveLength(1);
    expect(deletes()).toEqual([]);
  });

  it("retires the first link and polling after revoking a pending account", async () => {
    fixture.services = { apollo: { connected: false } };
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: {}, authoritative: false, verifyFirstConnection: true });
    await requestSignIn(true);
    fixture.services = { apollo: { connected: false, pending: true, accounts: [{ id: "ca_pending", alias: "work", status: "INITIATED" }] } };
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(byLabel(tile(), "Continue")?.disabled).toBe(false);
    await act(async () => byLabel(tile(), "Disconnect work from Apollo")!.click());
    fixture.services = { apollo: { connected: false, status: "not_connected" } };
    await act(async () => byLabel(document.body.querySelector("[role=alertdialog]")!, "Disconnect")!.click());
    expect(deletes()).toEqual([["/api/connectors/apollo/accounts/ca_pending", { method: "DELETE" }]]);
    expect(tile().querySelector("a")).toBeNull();
    expect(byLabel(tile(), "Continue")).toBeUndefined();
    expect(byLabel(tile(), "Connect")?.disabled).toBe(false);
    const calls = vi.mocked(api).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(150_000); });
    expect(vi.mocked(api)).toHaveBeenCalledTimes(calls);
  });

  it("accepts an active account reported after polling stops without another authorization", async () => {
    fixture.services = { apollo: { connected: false } };
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: {}, authoritative: false, verifyFirstConnection: true });
    await requestSignIn(true);
    fixture.services = { apollo: { connected: false, pending: true, status: "INITIATED" } };
    await act(async () => { await vi.advanceTimersByTimeAsync(150_000); });
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_pending", status: "ACTIVE", alias: "work" }] } };
    await act(async () => { await vi.advanceTimersByTimeAsync(450_000); });
    expect(tile().querySelector('[aria-label="Connected"]')).not.toBeNull();
    expect(byLabel(tile(), "Continue")).toBeUndefined();
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors/apollo/authorize")).toHaveLength(1);
    expect(deletes()).toEqual([]);
  });

  it("keeps a confirmed disconnection when an old inventory arrives after the link disappeared", async () => {
    const pending = { connected: false, pending: true, accounts: [{ id: "ca_pending", alias: "work", status: "INITIATED" }] };
    fixture.services = { apollo: pending };
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: { apollo: pending }, authoritative: false, verifyFirstConnection: true });
    await open();
    const refresh = Promise.withResolvers<Awaited<ReturnType<typeof preloadConnectedApps>>>();
    vi.mocked(preloadConnectedApps).mockReturnValueOnce(refresh.promise);
    await act(async () => byLabel(host, "Refresh connection status")!.click());
    await act(async () => byLabel(tile(), "Disconnect work from Apollo")!.click());
    fixture.services = { apollo: { connected: false, status: "not_connected" } };
    await act(async () => byLabel(document.body.querySelector("[role=alertdialog]")!, "Disconnect")!.click());
    const stale = { connected: true, accounts: [{ id: "ca_pending", alias: "work", status: "ACTIVE" }] };
    await act(async () => refresh.resolve({ services: { apollo: stale }, authoritative: false, verifyFirstConnection: true }));
    expect(tile().querySelector('[aria-label="Connected"]')).toBeNull();
    expect(byLabel(tile(), "Disconnect work from Apollo")).toBeUndefined();
    expect(byLabel(tile(), "Connect")?.disabled).toBe(false);
    expect(deletes()).toHaveLength(1);
  });

  it("recovers at link expiry only after a positive readback and checks again on submit", async () => {
    fixture.services = { apollo: { connected: false } };
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: {}, authoritative: false, verifyFirstConnection: true });
    await requestSignIn(true);
    fixture.services = { apollo: { connected: false, pending: true, status: "INITIATED" } };
    await act(async () => { await vi.advanceTimersByTimeAsync(150_000); });
    const lookups = () => vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors?services=apollo").length;
    const polled = lookups();
    fixture.services = { apollo: { connected: false, status: "not_connected" } };
    await act(async () => { await vi.advanceTimersByTimeAsync(449_999); });
    expect(lookups()).toBe(polled);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(lookups()).toBe(polled + 1);
    expect(byLabel(tile(), "Connect")?.disabled).toBe(false);
    expect(deletes()).toEqual([]);
    await act(async () => byLabel(tile(), "Connect")!.click());
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_actual", status: "ACTIVE" }] } };
    await submitSignIn();
    expect(lookups()).toBe(polled + 2);
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors/apollo/authorize")).toHaveLength(1);
  });

  it.each([
    { status: "ACTIVE", reply: { connected: true } },
    { status: "ACTIVE", reply: { connected: true, accounts: [] } },
    { status: "INITIATED", reply: { connected: true } },
    { status: "EXPIRED", reply: { connected: true, status: "ACTIVE", accounts: [] } },
  ])("preserves the $status account on a service-only recheck $reply", async ({ status, reply }) => {
    const account = { id: "ca_old", alias: "work", status };
    fixture.services = { apollo: { connected: status === "ACTIVE", pending: status === "INITIATED", status, accounts: [account] } };
    await open();
    fixture.services = { apollo: reply };
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: {}, authoritative: false, verifyFirstConnection: true });
    await act(async () => byLabel(host, "Refresh connection status")!.click());
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors?services=apollo")).toHaveLength(1);
    const disconnect = byLabel(tile(), "Disconnect work from Apollo");
    expect(disconnect?.disabled).toBe(false);
    expect(byLabel(tile(), "Included")).toBeUndefined();
    expect(Boolean(tile().querySelector('[aria-label="Connected"]'))).toBe(status === "ACTIVE");
    await act(async () => disconnect!.click());
    expect(document.body.querySelector("[role=alertdialog]")?.textContent).toContain("“work” (ca_old)");
    expect(deletes()).toEqual([]);
    expect(fixture.launch).not.toHaveBeenCalled();
  });

  it("rechecks a cached account omitted by the older broker before allowing another sign-in", async () => {
    await open();
    expect(tile().querySelector('[aria-label="Connected"]')).not.toBeNull();
    const lookups = () => vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors?services=apollo").length;
    const refresh = async () => {
      vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: {}, authoritative: false, verifyFirstConnection: true });
      await act(async () => byLabel(host, "Refresh connection status")!.click());
    };
    fixture.services = {};
    await refresh();
    expect(lookups()).toBe(1);
    expect(byLabel(tile(), "Disconnect work from Apollo")).toBeTruthy();
    expect(byLabel(tile(), "Connect")?.disabled).not.toBe(false);
    fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_other", alias: "other", status: "ACTIVE" }] } };
    await refresh();
    expect(lookups()).toBe(2);
    expect(byLabel(tile(), "Disconnect other from Apollo")).toBeTruthy();
    expect(byLabel(tile(), "Disconnect work from Apollo")).toBeUndefined();
    fixture.services = { apollo: { connected: false, status: "not_connected" } };
    await refresh();
    expect(lookups()).toBe(3);
    expect(tile().querySelector('[aria-label="Connected"]')).toBeNull();
    expect(byLabel(tile(), "Disconnect other from Apollo")).toBeUndefined();
    expect(byLabel(tile(), "Connect")?.disabled).toBe(false);
    expect(fixture.launch).not.toHaveBeenCalled();
    expect(deletes()).toEqual([]);
    await act(async () => byLabel(tile(), "Connect")!.click());
    await submitSignIn();
    expect(lookups()).toBe(4);
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors/apollo/authorize")).toHaveLength(1);
  });

  it("keeps an active account listed by the older broker without a second status read", async () => {
    const apollo = { connected: true, accounts: [{ id: "ca_listed", alias: "listed", status: "ACTIVE" }] };
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: { apollo }, authoritative: false, verifyFirstConnection: true });
    fixture.services = { apollo: { connected: false, status: "not_connected" } };
    await open();
    expect(byLabel(tile(), "Disconnect listed from Apollo")).toBeTruthy();
    expect(vi.mocked(api).mock.calls.some(([path]) => path === "/api/connectors?services=apollo")).toBe(false);
    expect(deletes()).toEqual([]);
  });

  it.each(["disconnect", "switch"])("ignores an older broker recheck after an account %s", async action => {
    await open();
    const previous = fixture.services;
    const pending = Promise.withResolvers<{ configured: boolean; services: typeof previous }>();
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((path, init) =>
      path === "/api/connectors?services=apollo" && init?.signal ? pending.promise : original(path, init));
    try {
      vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: {}, authoritative: false, verifyFirstConnection: true });
      await act(async () => byLabel(host, "Refresh connection status")!.click());
      expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors?services=apollo")).toHaveLength(1);
      if (action === "disconnect") {
        await act(async () => byLabel(tile(), "Disconnect work from Apollo")!.click());
        fixture.services = { apollo: { connected: false, status: "not_connected" } };
        await act(async () => byLabel(document.body.querySelector("[role=alertdialog]")!, "Disconnect")!.click());
      } else {
        fixture.services = { apollo: { connected: true, accounts: [{ id: "ca_new", alias: "other", status: "ACTIVE" }] } };
        await act(async () => byLabel(host, "Refresh connection status")!.click());
      }
      await act(async () => pending.resolve({ configured: true, services: previous }));
      expect(byLabel(tile(), "Disconnect work from Apollo")).toBeUndefined();
      expect(byLabel(tile(), action === "disconnect" ? "Connect" : "Disconnect other from Apollo")?.disabled).toBe(false);
      expect(deletes()).toHaveLength(action === "disconnect" ? 1 : 0);
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("ignores late proof of absence after a newer refresh finds the connected account", async () => {
    const expired = { apollo: { connected: false, status: "EXPIRED" } };
    const pending = Promise.withResolvers<{ configured: boolean; services: typeof expired }>();
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((path, init) =>
      path === "/api/connectors?services=apollo" ? pending.promise : original(path, init));
    try {
      vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: expired, authoritative: false, verifyFirstConnection: true });
      await open();
      const lookups = () => vi.mocked(api).mock.calls.filter(([path]) => path === "/api/connectors?services=apollo");
      expect(lookups()).toHaveLength(1);
      await act(async () => byLabel(host, "Refresh connection status")!.click());
      expect(lookups()[0]?.[1]?.signal?.aborted).toBe(true);
      await act(async () => pending.resolve({ configured: true, services: { apollo: { connected: false, status: "not_connected" } } }));
      expect(tile().querySelector('[aria-label="Connected"]')).not.toBeNull();
      expect(lookups()).toHaveLength(1);
      expect(deletes()).toEqual([]);
      expect(fixture.launch).not.toHaveBeenCalled();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it.each([
    { row: { connected: false }, allowed: true },
    { row: { connected: false, pending: false, status: "not_connected", accounts: [] }, allowed: true },
    { row: undefined, allowed: false },
    { row: { connected: true }, allowed: false },
    { row: { connected: true, accounts: [] }, allowed: false },
    { row: { connected: true, pending: false, status: "ACTIVE" }, allowed: false },
    { row: { connected: false, pending: true }, allowed: false },
    { row: { connected: false, status: "INITIATED" }, allowed: false },
    { row: { connected: false, accounts: [{ id: "ca_old", status: "EXPIRED" }] }, allowed: false },
  ])("checks Apollo before authorization for $row", async ({ row, allowed }) => {
    vi.mocked(preloadConnectedApps).mockResolvedValueOnce({ services: {}, authoritative: false, verifyFirstConnection: true });
    fixture.services = row ? { apollo: row } : {};
    await requestSignIn();
    const requests = vi.mocked(api).mock.calls.map(([url]) => url);
    expect(requests).toContain("/api/connectors?services=apollo");
    expect(requests.filter(path => path === "/api/connectors/apollo/authorize")).toHaveLength(allowed ? 1 : 0);
    expect(fixture.launch).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(deletes()).toEqual([]);
  });
});

describe("disconnecting an app account", () => {
  it("asks in the page, and removes only that account after the confirm button", async () => {
    const nativeConfirm = vi.fn(() => true);
    vi.stubGlobal("confirm", nativeConfirm);
    await open();
    await act(async () => { byLabel(tile(), "Disconnect work from Apollo")!.click(); });
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(deletes()).toEqual([]);
    const dialog = document.body.querySelector("[role=alertdialog]");
    expect(dialog?.textContent).toContain("“work” (ca_old)");
    expect(dialog?.textContent).toContain("Only this Apollo account will be revoked");
    await act(async () => { byLabel(dialog!, "Disconnect")!.click(); });
    await flush();
    expect(deletes()).toEqual([["/api/connectors/apollo/accounts/ca_old", { method: "DELETE" }]]);
    expect(document.body.querySelector("[role=alertdialog]")).toBeNull();
  });

  it("leaves the account connected when the confirm is cancelled", async () => {
    await open();
    await act(async () => { byLabel(tile(), "Disconnect work from Apollo")!.click(); });
    const dialog = document.body.querySelector("[role=alertdialog]")!;
    await act(async () => { byLabel(dialog, "Cancel")!.click(); });
    expect(deletes()).toEqual([]);
    expect(document.body.querySelector("[role=alertdialog]")).toBeNull();
    expect(byLabel(tile(), "Disconnect work from Apollo")).toBeTruthy();
  });
});
