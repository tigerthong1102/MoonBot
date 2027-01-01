import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { denyReason } from "../../companion/src/routes.ts";
import { json, readBody } from "../harness/http.ts";
import { ProviderRegistry } from "../harness/registry.ts";
import { LimitResetClock } from "../limit-resets.ts";
import { parseClaudeUsage } from "../plan-usage.ts";
import { requiredScope, type RequestAuth } from "../request-auth.ts";
import { makeFakeDriver } from "../testing/fake-driver.ts";
import { createProviderDiagnosticsRoutes } from "./provider-diagnostics.ts";
import { dispatchRoutes } from "./table.ts";

const now = Date.now();
const path = "/api/provider-diagnostics";
const paired: RequestAuth = { kind: "loopback", scopes: ["admin", "client"], companionDevice: "fixture" };
const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve())))); });
async function serve(auth: RequestAuth, deps: Parameters<typeof createProviderDiagnosticsRoutes>[0]) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes([createProviderDiagnosticsRoutes(deps)], { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
    if (!handled) json(res, 404, { error: "no route" });
  });
  servers.push(server); await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
describe("cached paired provider diagnostics", () => {
  it("permits only the exact authenticated GET at the sidecar and defaults to admin", () => {
    expect(requiredScope("GET", path)).toBe("admin");
    expect(denyReason({ method: "GET", path, authenticated: true })).toBeNull();
    expect(denyReason({ method: "GET", path, authenticated: false })?.status).toBe(401);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(denyReason({ method, path, authenticated: true })).not.toBeNull();
    for (const suffix of ["/anything", "/", "-other"]) expect(denyReason({ method: "GET", path: path + suffix, authenticated: true })).not.toBeNull();
  });
  it("refuses ordinary local, service, member and cookie access before reading caches", async () => {
    const deps = { instances: vi.fn(() => []), health: vi.fn(() => null), usage: vi.fn(() => null) };
    for (const auth of [
      { kind: "loopback", scopes: ["admin"] },
      { kind: "loopback", scopes: ["client"], trust: "service", companionDevice: "fixture" },
      { kind: "session", via: "bearer", scopes: ["client"], session: {} },
      { kind: "session", via: "cookie", scopes: ["admin"], session: {} },
    ] as unknown as RequestAuth[]) {
      const base = await serve(auth, deps); expect((await fetch(base + path)).status).toBe(403);
    }
    expect(deps.instances).not.toHaveBeenCalled(); expect(deps.health).not.toHaveBeenCalled(); expect(deps.usage).not.toHaveBeenCalled();
  });
  it("projects only known labels and measured timestamps/windows, discarding raw and stale metadata", async () => {
    const sensitive = "fixture-private-label-key@example.invalid";
    const base = await serve(paired, {
      now: () => now,
      instances: () => [
        { instanceId: sensitive, driverKind: "claudeAgent", enabled: true, account: sensitive, url: sensitive },
        { instanceId: "stale", driverKind: sensitive, enabled: true, displayName: sensitive },
        { instanceId: "invalid", driverKind: "codex", enabled: true },
        { instanceId: "disabled", driverKind: "codex", enabled: false },
      ],
      health: (id) => id === sensitive ? { state: "available", checkedAt: now - 1000, reason: sensitive }
        : id === "stale" ? { state: "unavailable", checkedAt: now - 1_000_000 } : null,
      usage: (id) => id === sensitive ? { checkedAt: now - 6000, stale: false, windows: [
        { window: "5-hour", usedPercent: 32.7, resetsAt: now + 3_600_000, account: sensitive },
        { window: "weekly", usedPercent: 49, resetsAt: null },
      ] } : id === "stale" ? { checkedAt: now - 1000, stale: true, windows: [{ window: "5-hour", usedPercent: 95, resetsAt: now + 3_600_000 }] }
        : { checkedAt: now - 1000, stale: false, windows: [{ window: "5-hour", usedPercent: 500, resetsAt: now + 3_600_000 }] },
    });
    const response = await fetch(base + path + "?refresh=1"); expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json(); expect(JSON.stringify(body)).not.toContain(sensitive);
    expect(body).toEqual({ version: 1, cachedAt: now, truncated: false, providers: [
      { provider: "Claude", ordinal: 1, healthState: "available", healthAt: now - 1000, usageState: "recorded", usageAt: now - 6000,
        windows: [{ window: "5-hour", usedPercent: 32.7, resetsAt: now + 3_600_000 }, { window: "weekly", usedPercent: 49, resetsAt: null }] },
      { provider: "Other", ordinal: 1, healthState: "stale", healthAt: now - 1_000_000, usageState: "stale", usageAt: now - 1000, windows: [] },
      { provider: "Codex", ordinal: 1, healthState: "unknown", healthAt: null, usageState: "unknown", usageAt: now - 1000, windows: [] },
    ] });
    expect((await fetch(base + path, { method: "POST" })).status).toBe(404);
  });
  it("preserves OpenCode monthly readings in the v1 companion window enum", async () => {
    const resetsAt = now + 10 * 86_400_000;
    const month = { window: "monthly" as const, usedPercent: 100, resetsAt };
    const base = await serve(paired, {
      now: () => now,
      instances: () => ["month", "all"].map(instanceId => ({ instanceId, driverKind: "opencodeGo", enabled: true })),
      health: () => null,
      usage: id => ({ checkedAt: now, stale: false, windows: id === "month" ? [month] : [
        { window: "5-hour", usedPercent: 3, resetsAt: null },
        { window: "weekly", usedPercent: 8, resetsAt: null }, month,
      ] }),
    });
    const other = { window: "other", usedPercent: 100, resetsAt };
    expect(await (await fetch(base + path)).json()).toMatchObject({ version: 1, providers: [
      { usageState: "recorded", windows: [other] },
      { usageState: "recorded", windows: [{ window: "5-hour" }, { window: "weekly" }, other] },
    ] });
  });
  it("caps rows and discards a reset that has passed", async () => {
    const base = await serve(paired, { now: () => now, instances: () => Array.from({ length: 101 }, (_, index) => ({ instanceId: String(index), driverKind: "codex", enabled: true })),
      health: () => null, usage: () => ({ checkedAt: now - 1000, stale: false, windows: [{ window: "weekly", usedPercent: 89, resetsAt: now }] }) });
    const body = await (await fetch(base + path)).json() as any;
    expect(body.truncated).toBe(true); expect(body.providers).toHaveLength(100);
    expect(body.providers[99]).toMatchObject({ provider: "Codex", ordinal: 100, healthState: "unknown", usageState: "stale", windows: [] });
  });
  it("uses actual registry and measured clock caches without a refresh or fabricated refusal usage", async () => {
    const fake = makeFakeDriver({ kind: "claudeAgent" }); const registry = new ProviderRegistry([fake.driver]);
    const loadUsage = vi.fn(async () => { throw new Error("unexpected provider usage request"); });
    const clock = new LimitResetClock({ now: () => now, accounts: () => [{ id: "a", name: "private", driver: "claude", environment: {} }], loadUsage });
    try {
      await registry.load({ a: { driver: "claudeAgent" } }); const before = fake.probes.length;
      expect(registry.cachedDiagnosticHealth("a")).toBeNull();
      clock.noteRefusal("a", now + 3_600_000); expect(clock.report().engines[0]?.usedPercent).toBe(100);
      expect(clock.cachedDiagnosticUsage("a", { driverKind: "claudeAgent", notBefore: 0 })).toBeNull(); expect(fake.probes).toHaveLength(before);
      await registry.describe(); expect(registry.cachedDiagnosticHealth("a")).toMatchObject({ state: "available" });
      const after = fake.probes.length;
      clock.noteUsage({ fetchedAt: new Date(now - 6000).toISOString(), providers: [{ id: "a", name: "private", driver: "claude", ok: true, error: null,
        ...parseClaudeUsage({ five_hour: { utilization: 27, resets_at: new Date(now + 3_600_000).toISOString() } }) }] });
      expect(clock.cachedDiagnosticUsage("a", { driverKind: "claudeAgent", notBefore: 0 })).toMatchObject({ checkedAt: now - 6000, stale: false, windows: [{ window: "5-hour", usedPercent: 27 }] });
      expect(clock.cachedDiagnosticUsage("a", { driverKind: "codex", notBefore: 0 })).toBeNull();
      expect(clock.cachedDiagnosticUsage("a", { driverKind: "claudeAgent", notBefore: now - 1000 })).toBeNull();
      const authority = registry.cachedDiagnosticUsageAuthority("a");
      expect(authority).toMatchObject({ driverKind: "claudeAgent" });
      expect(clock.cachedDiagnosticUsage("a", authority)).toBeNull();
      const base = await serve(paired, { instances: () => registry.instances(), health: (id) => registry.cachedDiagnosticHealth(id), usage: (id) => clock.cachedDiagnosticUsage(id, registry.cachedDiagnosticUsageAuthority(id)), now: Date.now });
      await fetch(base + path); expect(fake.probes).toHaveLength(after); expect(loadUsage).not.toHaveBeenCalled();
      const since = registry.planUsageSince("a")!;
      expect(since).toEqual(expect.any(Number));
      const readAt = since + 1;
      const active = new LimitResetClock({
        now: () => readAt, usageSince: id => registry.planUsageSince(id),
        accounts: () => [{ id: "a", name: "private", driver: "claude", environment: {} }], loadUsage,
      });
      active.noteUsage({ fetchedAt: new Date(readAt).toISOString(), providers: [{
        id: "a", name: "private", driver: "claude", ok: true, error: null,
        ...parseClaudeUsage({ five_hour: { utilization: 100, resets_at: new Date(readAt + 3_600_000).toISOString() } }),
      }] });
      expect(active.blockedUntil("a")).toBe(readAt + 3_600_000);
      registry.forgetSnapshots(); expect(registry.cachedDiagnosticHealth("a")).toBeNull();
      expect(registry.planUsageSince("a")).toBe(since);
      expect(active.blockedUntil("a")).toBe(readAt + 3_600_000);
      active.stop();
      expect(clock.cachedDiagnosticUsage("a", registry.cachedDiagnosticUsageAuthority("a"))).toBeNull();
      clock.noteUsage({ fetchedAt: new Date(now).toISOString(), providers: [] });
      expect(clock.cachedDiagnosticUsage("a", { driverKind: "claudeAgent", notBefore: 0 })).toBeNull();
    } finally { clock.stop(); await registry.disposeAll(); }
  });
});
