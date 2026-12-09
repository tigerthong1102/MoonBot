import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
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
    const other = host.beginCredentialMutation("1", "3");
    other.stop(); expect(host.status("1", "2")).toBeDefined(); other.release();
    const same = host.beginCredentialMutation("1", "2");
    same.stop(); expect(host.status("1", "2")).toBeUndefined(); same.release();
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

it("cannot revive an expired receiver after its credential is replaced", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-oa-runtime-"));
  let time = Date.now(), expiresAt = time + 60000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
  const credentials = { request: async (action: string) => action === "get" ? { credential: { value: {
    accessToken: "token", webhookSecret: "secret", expiresAt } } } : {} } as unknown as ZaloOaDesktopCredentials;
  const host = createZaloOaRuntimeHost({ credentials, enabled: () => true, publicBase: "https://example.test", home: () => home,
    request: async () => Response.json({ error: 0, data: { oaid: "2", name: "fixture" } }) });
  try {
    const signal = new AbortController().signal;
    expect(await host.activate("1", "2", signal)).toBeDefined();
    time += 61000;
    const guard = host.beginCredentialMutation("1", "2"); guard.stop(); guard.release();
    expiresAt = time + 60000;
    await host.refreshActive("1", "2", signal, expiresAt);
    expect(host.status("1", "2")).toBeUndefined();
  } finally { host.close(); clock.mockRestore(); rmSync(home, { recursive: true, force: true }); }
});

it("cancels only the pending account and keeps another receiver, even when SQLite is locked", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-oa-runtime-"));
  let release!: () => void, began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  const credentials = { request: async (action: string, _app: string, account: string) => {
    if (action !== "get") return {};
    if (account === "3") { began(); await new Promise<void>(resolve => { release = resolve; }); }
    return { credential: { value: { accessToken: account, webhookSecret: "secret", expiresAt: Date.now() + 60000 } } };
  } } as unknown as ZaloOaDesktopCredentials;
  const host = createZaloOaRuntimeHost({ credentials, enabled: () => true, publicBase: "https://example.test", home: () => home,
    request: async (_url, init) => Response.json({ error: 0, data: { oaid: (init?.headers as Record<string, string> | undefined)?.access_token, name: "fixture" } }) });
  try {
    const signal = new AbortController().signal;
    expect(await host.activate("1", "2", signal)).toBeDefined();
    const pending = host.activate("1", "3", signal); await started;
    const db = new DatabaseSync(join(home, ".startupbot-qualification", "zalo-official", "oa-inbox.sqlite"));
    try { db.exec("BEGIN EXCLUSIVE"); const guard = host.beginCredentialMutation("1", "3"); guard.stop(); db.exec("ROLLBACK");
      release(); expect(await pending).toBeUndefined(); guard.release(); }
    finally { db.close(); }
    expect(host.status("1", "2")).toBeDefined();
    expect(() => host.beginCredentialMutation("1", "3").release()).not.toThrow();
  } finally { host.close(); rmSync(home, { recursive: true, force: true }); }
});

it("does not cancel another account's in-flight credential refresh", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-oa-runtime-"));
  let time = Date.now(), expiresAt = time + 60000, wait = false, release!: () => void, began!: () => void;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
  const started = new Promise<void>(resolve => { began = resolve; });
  const credentials = { request: async (action: string) => {
    if (action !== "get") return {};
    if (wait) { began(); await new Promise<void>(resolve => { release = resolve; }); }
    return { credential: { value: { accessToken: "token", webhookSecret: "secret", expiresAt } } };
  } } as unknown as ZaloOaDesktopCredentials;
  const host = createZaloOaRuntimeHost({ credentials, enabled: () => true, publicBase: "https://example.test", home: () => home,
    request: async () => Response.json({ error: 0, data: { oaid: "2", name: "fixture" } }) });
  try {
    const signal = new AbortController().signal;
    expect(await host.activate("1", "2", signal)).toBeDefined();
    expiresAt = time + 180000; wait = true;
    const refresh = host.refreshActive("1", "2", signal, expiresAt); await started;
    const guard = host.beginCredentialMutation("1", "3"); guard.stop();
    release(); await refresh; time += 61000;
    expect(host.status("1", "2")).toBeDefined();
    guard.release();
  } finally { host.close(); clock.mockRestore(); rmSync(home, { recursive: true, force: true }); }
});

it("keeps the active receiver when credential refresh fences a concurrent reactivation", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-oa-runtime-"));
  let wait = false, release!: () => void, began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  const credentials = { request: async (action: string) => {
    if (action !== "get") return {};
    if (wait) { began(); await new Promise<void>(resolve => { release = resolve; }); }
    return { credential: { value: { accessToken: "token", webhookSecret: "secret", expiresAt: Date.now() + 60000 } } };
  } } as unknown as ZaloOaDesktopCredentials;
  const host = createZaloOaRuntimeHost({ credentials, enabled: () => true, publicBase: "https://example.test", home: () => home,
    request: async () => Response.json({ error: 0, data: { oaid: "2", name: "fixture" } }) });
  try {
    const signal = new AbortController().signal;
    expect(await host.activate("1", "2", signal)).toBeDefined(); wait = true;
    const pending = host.activate("1", "2", signal); await started;
    const guard = host.beginCredentialMutation("1", "2"); guard.invalidate();
    release(); expect(await pending).toBeUndefined(); expect(host.status("1", "2")).toBeDefined(); guard.release();
  } finally { host.close(); rmSync(home, { recursive: true, force: true }); }
});
