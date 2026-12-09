import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createZaloOaConnectionManager } from "./zalo-oa-connection.ts";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { createZaloOaRotationLedger } from "./zalo-oa-rotation-ledger.ts";

it("requires explicit OA approval before persisting the verified tokens", async () => {
  const db = new DatabaseSync(":memory:"), now = 1800000000000;
  try {
    let stored: unknown;
    const revision = "6a084fce-214e-454f-843a-19aed7e7e870";
    const credentials = { request: async (action: string, appId: string, accountId: string, _expected: unknown, value: unknown) => {
      if (action === "fence") return {};
      if (action === "put") { stored = { appId, accountId, revision, value }; return { revision }; }
      if (action === "get") return { credential: stored };
      stored = undefined; return {};
    } } as unknown as ZaloOaDesktopCredentials;
    let exchanges = 0;
    const request: typeof fetch = async url => new Response(JSON.stringify(String(url).includes("oauth.zaloapp.com")
      ? { access_token: ++exchanges === 1 ? "access" : "access2", refresh_token: exchanges === 1 ? "refresh" : "refresh2", expires_in: 3600 }
      : { error: 0, data: { oaid: "2", name: "Example OA" } }));
    const ledger = createZaloOaRotationLedger(db);
    const manager = createZaloOaConnectionManager({ ledger, credentials, now: () => now, request });
    const start = manager.start("owner", "1", "app-secret", "webhook-secret");
    const preview = await manager.prepare("owner", new URLSearchParams({ code: "code", state: start.state, oa_id: "2" }));
    expect(preview.identity.accountId).toBe("2");
    expect(JSON.stringify(preview)).not.toContain("access");
    expect(stored).toBeUndefined();
    await expect(manager.approve("owner", preview.id, "3")).rejects.toThrow("oa-connection-unavailable");
    expect((await manager.approve("owner", preview.id, "2")).accountId).toBe("2");
    expect(stored).toMatchObject({ appId: "1", accountId: "2", value: { accessToken: "access", refreshToken: "refresh" } });
    expect(ledger.currentGeneration("1", "2")).toMatch(/^[a-f0-9]{64}$/);
    expect(await manager.disconnect("owner", "1", "2")).toBe("removed");
    expect(stored).toBeUndefined();
    const again = manager.start("owner", "1", "app-secret", "webhook-secret");
    const previewAgain = await manager.prepare("owner", new URLSearchParams({ code: "new-code", state: again.state, oa_id: "2" }));
    expect((await manager.approve("owner", previewAgain.id, "2")).accountId).toBe("2");
    expect(stored).toMatchObject({ value: { refreshToken: "refresh2" } });
  } finally { db.close(); }
});

it.each(["cancel", "disable"])("removes newly stored credentials on %s while saving", async action => {
  const db = new DatabaseSync(":memory:");
  try {
    let release!: () => void, began!: () => void, deleted = false, enabled = true;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const saving = new Promise<void>(resolve => { began = resolve; });
    const revision = "6a084fce-214e-454f-843a-19aed7e7e870";
    const credentials = { request: async (action: string) => {
      if (action === "fence") return {};
      if (action === "get") return {};
      if (action === "put") { began(); await gate; return { revision }; }
      if (action === "delete") { deleted = true; return {}; }
      throw Error("unexpected read");
    } } as unknown as ZaloOaDesktopCredentials;
    const request: typeof fetch = async url => new Response(JSON.stringify(String(url).includes("oauth.zaloapp.com")
      ? { access_token: "access", refresh_token: "refresh", expires_in: 3600 }
      : { error: 0, data: { oaid: "2", name: "Example OA" } }));
    const manager = createZaloOaConnectionManager({ ledger: createZaloOaRotationLedger(db), credentials, now: () => 1800000000000, request, allowed: () => enabled });
    const start = manager.start("owner", "1", "app-secret", "webhook-secret");
    const preview = await manager.prepare("owner", new URLSearchParams({ code: "code", state: start.state, oa_id: "2" }));
    const approval = manager.approve("owner", preview.id, "2");
    await saving; if (action === "cancel") manager.cancel("owner"); else enabled = false; release();
    await expect(approval).rejects.toThrow("oa-connection-outcome-unknown");
    expect(deleted).toBe(true);
  } finally { db.close(); }
});

it("rejects an access token that expired while the owner was deciding", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let time = 1800000000000, writes = 0;
    const credentials = { request: async () => { writes++; return {}; } } as unknown as ZaloOaDesktopCredentials;
    const request: typeof fetch = async url => new Response(JSON.stringify(String(url).includes("oauth.zaloapp.com")
      ? { access_token: "access", refresh_token: "refresh", expires_in: 60 }
      : { error: 0, data: { oaid: "2", name: "Example OA" } }));
    const manager = createZaloOaConnectionManager({ ledger: createZaloOaRotationLedger(db), credentials, now: () => time, request });
    const start = manager.start("owner", "1", "app-secret", "webhook-secret");
    const preview = await manager.prepare("owner", new URLSearchParams({ code: "code", state: start.state, oa_id: "2" }));
    time += 60_000;
    await expect(manager.approve("owner", preview.id, "2")).rejects.toThrow("oa-connection-unavailable");
    expect(writes).toBe(0);
  } finally { db.close(); }
});

it("recovers from an uncertain save only after fencing and verifying an empty store", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let stored: unknown, fail = true, fences = 0, exchanges = 0;
    const revision = "6a084fce-214e-454f-843a-19aed7e7e870";
    const credentials = { request: async (action: string, appId: string, accountId: string, _expected: unknown, value: unknown) => {
      if (action === "fence") { fences++; return {}; }
      if (action === "get") return { credential: stored };
      if (action === "put") {
        if (fail) { fail = false; throw Error("uncertain"); }
        stored = { appId, accountId, revision, value }; return { revision };
      }
      stored = undefined; return {};
    } } as unknown as ZaloOaDesktopCredentials;
    const request: typeof fetch = async url => new Response(JSON.stringify(String(url).includes("oauth.zaloapp.com")
      ? { access_token: "access", refresh_token: `refresh${++exchanges}`, expires_in: 3600 }
      : { error: 0, data: { oaid: "2", name: "Example OA" } }));
    const manager = createZaloOaConnectionManager({ ledger: createZaloOaRotationLedger(db), credentials, now: () => 1800000000000, request });
    const first = manager.start("owner", "1", "app-secret", "webhook-secret");
    const preview = await manager.prepare("owner", new URLSearchParams({ code: "code1", state: first.state, oa_id: "2" }));
    await expect(manager.approve("owner", preview.id, "2")).rejects.toThrow("oa-connection-outcome-unknown");
    manager.cancel("owner");
    const second = manager.start("owner", "1", "app-secret", "webhook-secret", undefined, "2");
    const retry = await manager.prepare("owner", new URLSearchParams({ code: "code2", state: second.state, oa_id: "2" }));
    expect((await manager.approve("owner", retry.id, "2")).accountId).toBe("2");
    expect(fences).toBe(2);
  } finally { db.close(); }
});

it.each(["removed", "retained"])("recovers an uncertain rotation with newly verified authorization when the old credential is %s", async mode => {
  const db = new DatabaseSync(":memory:");
  try {
    let stored: unknown, exchanges = 0, locked = false, acquisitions = 0, invalidations = 0;
    const credentials = { request: async (action: string, appId: string, accountId: string, expected: unknown, value: unknown) => {
      if (action === "fence") return {};
      if (action === "get") return { credential: stored };
      if (expected !== ((stored as { revision?: string } | undefined)?.revision ?? null)) throw Error("revision mismatch");
      if (action === "put") { expect(locked).toBe(true); const revision = randomUUID(); stored = { appId, accountId, revision, value }; return { revision }; }
      stored = undefined; return {};
    } } as unknown as ZaloOaDesktopCredentials;
    const request: typeof fetch = async (url, init) => {
      if (String(url).includes("oauth.zaloapp.com")) {
        const body = init?.body as URLSearchParams;
        if (body.get("grant_type") === "refresh_token") throw Error("network outcome unknown");
        return Response.json({ access_token: "access", refresh_token: `refresh${++exchanges}`, expires_in: 3600 });
      }
      return Response.json({ error: 0, data: { oaid: "2", name: "Example OA" } });
    };
    const ledger = createZaloOaRotationLedger(db);
    const manager = createZaloOaConnectionManager({ ledger, credentials, now: () => 1800000000000, request,
      acquireCredentialMutation: () => { expect(locked).toBe(false); locked = true; acquisitions++; return { stop: () => {}, invalidate: () => { invalidations++; }, release: () => { locked = false; } }; } });
    const first = manager.start("owner", "1", "app-secret", "webhook-secret");
    const preview = await manager.prepare("owner", new URLSearchParams({ code: "code1", state: first.state, oa_id: "2" }));
    await manager.approve("owner", preview.id, "2");
    expect(await manager.refresh("owner", "1", "2", new AbortController().signal)).toBe("outcome-unknown");
    expect(invalidations).toBe(1);
    expect(ledger.pending("1", "2")).toBeTruthy();
    if (mode === "removed") expect(await manager.disconnect("owner", "1", "2")).toBe("removed");
    const second = manager.start("owner", "1", "app-secret", "webhook-secret", undefined, "2");
    const retry = await manager.prepare("owner", new URLSearchParams({ code: "code2", state: second.state, oa_id: "2" }));
    expect((await manager.approve("owner", retry.id, "2")).accountId).toBe("2");
    expect(ledger.pending("1", "2")).toBeUndefined();
    expect(stored).toMatchObject({ value: { refreshToken: "refresh2" } });
    expect(acquisitions).toBe(3); expect(locked).toBe(false);
  } finally { db.close(); }
});

it("keeps the verified authorization retryable when another mutation holds the lock", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let stored: unknown, busy = true;
    const credentials = { request: async (action: string, appId: string, accountId: string, _expected: unknown, value: unknown) => {
      if (action === "get") return { credential: stored };
      if (action === "put") { const revision = randomUUID(); stored = { appId, accountId, revision, value }; return { revision }; }
      return {};
    } } as unknown as ZaloOaDesktopCredentials;
    const request: typeof fetch = async url => Response.json(String(url).includes("oauth.zaloapp.com")
      ? { access_token: "access", refresh_token: "refresh", expires_in: 3600 }
      : { error: 0, data: { oaid: "2", name: "Example OA" } });
    const manager = createZaloOaConnectionManager({ ledger: createZaloOaRotationLedger(db), credentials, request,
      acquireCredentialMutation: () => { if (busy) throw Error("busy"); return { stop: () => {}, invalidate: () => {}, release: () => {} }; } });
    const attempt = manager.start("owner", "1", "app-secret", "webhook-secret");
    const preview = await manager.prepare("owner", new URLSearchParams({ code: "code", state: attempt.state, oa_id: "2" }));
    await expect(manager.approve("owner", preview.id, "2")).rejects.toThrow();
    busy = false;
    expect((await manager.approve("owner", preview.id, "2")).accountId).toBe("2");
  } finally { db.close(); }
});

it("rejects a callback for a different OA when reauthorizing a selected connection", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const request = vi.fn<typeof fetch>();
    const manager = createZaloOaConnectionManager({ ledger: createZaloOaRotationLedger(db), credentials: {} as ZaloOaDesktopCredentials, request });
    const start = manager.start("owner", "1", "app-secret", "webhook-secret", undefined, "2");
    await expect(manager.prepare("owner", new URLSearchParams({ code: "code", state: start.state, oa_id: "3" }))).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  } finally { db.close(); }
});

it("does not let a stale start cancellation cancel a newer authorization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const manager = createZaloOaConnectionManager({ ledger: createZaloOaRotationLedger(db), credentials: {} as ZaloOaDesktopCredentials });
    const first = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", second = "e39efb9b-0e14-4ca1-afb8-24e69b1bbf73";
    manager.start("owner", "1", "app-secret", "hook-secret", first); manager.cancel("owner", first);
    manager.start("owner", "1", "app-secret", "hook-secret", second); manager.cancel("owner", first);
    expect(() => manager.start("owner", "1", "app-secret", "hook-secret", first)).toThrow();
    manager.cancel("owner", second);
    expect(() => manager.start("owner", "1", "app-secret", "hook-secret", first)).not.toThrow(); manager.cancel("owner", first);
  } finally { db.close(); }
});
