import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createZaloOaConnectionManager } from "./zalo-oa-connection.ts";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { createZaloOaRotationLedger } from "./zalo-oa-rotation-ledger.ts";

it("requires explicit OA approval before persisting the verified tokens", async () => {
  const db = new DatabaseSync(":memory:"), now = 1800000000000;
  try {
    let stored: unknown;
    const revision = "6a084fce-214e-454f-843a-19aed7e7e870";
    const credentials = { request: async (action: string, appId: string, accountId: string, _expected: unknown, value: unknown) => {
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

it("removes newly stored credentials if the owner cancels while saving", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let release!: () => void, began!: () => void, deleted = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const saving = new Promise<void>(resolve => { began = resolve; });
    const revision = "6a084fce-214e-454f-843a-19aed7e7e870";
    const credentials = { request: async (action: string) => {
      if (action === "get") return {};
      if (action === "put") { began(); await gate; return { revision }; }
      if (action === "delete") { deleted = true; return {}; }
      throw Error("unexpected read");
    } } as unknown as ZaloOaDesktopCredentials;
    const request: typeof fetch = async url => new Response(JSON.stringify(String(url).includes("oauth.zaloapp.com")
      ? { access_token: "access", refresh_token: "refresh", expires_in: 3600 }
      : { error: 0, data: { oaid: "2", name: "Example OA" } }));
    const manager = createZaloOaConnectionManager({ ledger: createZaloOaRotationLedger(db), credentials, now: () => 1800000000000, request });
    const start = manager.start("owner", "1", "app-secret", "webhook-secret");
    const preview = await manager.prepare("owner", new URLSearchParams({ code: "code", state: start.state, oa_id: "2" }));
    const approval = manager.approve("owner", preview.id, "2");
    await saving; manager.cancel("owner"); release();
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
