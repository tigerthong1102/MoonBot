import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { createZaloOaRuntimeHost } from "./zalo-oa-runtime-host.ts";

it("does not start without a configured public HTTPS origin", async () => {
  let called = false;
  const credentials = { request: async () => { called = true; return {}; } } as unknown as ZaloOaDesktopCredentials;
  const host = createZaloOaRuntimeHost({ credentials, enabled: () => true, publicBase: "http://127.0.0.1:1234" });
  expect(await host.activate("1", "2", new AbortController().signal)).toBeUndefined();
  expect(called).toBe(false); host.close();
});

it("does not start if the local webhook listener failed", async () => {
  let called = false;
  const credentials = { request: async () => { called = true; return {}; } } as unknown as ZaloOaDesktopCredentials;
  const host = createZaloOaRuntimeHost({ credentials, enabled: () => true, publicBase: "https://example.test", ingressAvailable: () => false });
  expect(await host.activate("1", "2", new AbortController().signal)).toBeUndefined();
  expect(called).toBe(false); host.close();
});

it("isolates OA storage and enables bounded, reclaimable SQLite pages", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-oa-runtime-"));
  const credentials = { request: async (action: string) => action === "get" ? { credential: { value: {
    accessToken: "token", webhookSecret: "secret", expiresAt: Date.now() + 60000 } } } : {} } as unknown as ZaloOaDesktopCredentials;
  const host = createZaloOaRuntimeHost({ credentials, enabled: () => true, publicBase: "https://example.test", home: () => home,
    request: async () => Response.json({ error: 0, data: { oaid: "2", name: "fixture" } }) });
  try {
    expect(await host.activate("1", "2", new AbortController().signal)).toBeDefined();
    const db = new DatabaseSync(join(home, ".startupbot-qualification", "zalo-official", "oa-inbox.sqlite"));
    try {
      expect(db.prepare("PRAGMA auto_vacuum").get()).toMatchObject({ auto_vacuum: 1 });
      expect(db.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "delete" });
    } finally { db.close(); }
  } finally { host.close(); rmSync(home, { recursive: true, force: true }); }
});

it("fences activation when the owner removes the account while credentials are loading", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-oa-runtime-")); let release!: (result: unknown) => void, began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  const credentials = { request: async (action: string) => action === "fence" ? {} : await new Promise(resolve => { release = resolve; began(); }) } as unknown as ZaloOaDesktopCredentials;
  const host = createZaloOaRuntimeHost({ credentials, enabled: () => true, publicBase: "https://example.test", home: () => home });
  try {
    const pending = host.activate("1", "2", new AbortController().signal);
    await started;
    const finishRemoval = host.beginRemoval("1", "2");
    expect(finishRemoval).toBeTypeOf("function");
    expect(await host.activate("1", "2", new AbortController().signal)).toBeUndefined();
    release({ credential: { appId: "1", accountId: "2", value: { accessToken: "token", webhookSecret: "secret", expiresAt: Date.now() + 60000 } } });
    expect(await pending).toBeUndefined();
    expect(host.status("1", "2")).toBeUndefined();
    finishRemoval?.();
  } finally { host.close(); rmSync(home, { recursive: true, force: true }); }
});
