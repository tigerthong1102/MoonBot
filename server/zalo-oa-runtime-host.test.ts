import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
