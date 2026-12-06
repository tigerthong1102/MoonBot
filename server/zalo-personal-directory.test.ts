import { expect, it, vi } from "vitest";
import type { ZaloPersonalDesktopCredentials } from "./zalo-personal-desktop-credentials.ts";
import { createZaloPersonalRuntime } from "./zalo-personal-runtime.ts";

it("returns only bounded names and IDs for the owner-requested contact page", async () => {
  const friends = vi.fn(async () => [{ userId: "321", displayName: "Fixture", phoneNumber: "private", avatar: "private" },
    { userId: "123", displayName: "Self" }, { userId: "bad", displayName: "Ignored" }]);
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as ZaloPersonalDesktopCredentials;
  const client = (() => ({ login: async () => ({ getOwnId: () => "123", getAllFriends: friends }) })) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"];
  const release = vi.fn(), runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: vi.fn(), acquireLease: () => release, client });
  const result = await runtime.directory("123", 1, new AbortController().signal);
  expect(result).toEqual({ friends: [{ id: "321", name: "Fixture" }], hasMore: false });
  expect(JSON.stringify(result)).not.toContain("private"); expect(friends).toHaveBeenCalledExactlyOnceWith(100, 1); expect(release).toHaveBeenCalledOnce();
});

it("blocks credential removal during discovery and discards a late result after cancellation", async () => {
  let finish!: (value: unknown[]) => void, began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  const credentials = { request: async () => ({ credential: "{}" }) } as unknown as ZaloPersonalDesktopCredentials;
  const client = (() => ({ login: async () => ({ getOwnId: () => "123", getAllFriends: () => new Promise(resolve => { finish = resolve; began(); }) }) })) as unknown as Parameters<typeof createZaloPersonalRuntime>[0]["client"];
  const release = vi.fn(), runtime = createZaloPersonalRuntime({ enabled: () => true, credentials, openDatabase: vi.fn(), acquireLease: () => release, client });
  const controller = new AbortController(), pending = runtime.directory("123", 1, controller.signal); await started;
  expect(() => runtime.blockAccount("123")).toThrow(); controller.abort(); await expect(pending).rejects.toThrow();
  expect(release).toHaveBeenCalledOnce(); finish([{ userId: "321", displayName: "Fixture" }]); await Promise.resolve();
  const unblock = runtime.blockAccount("123"); unblock();
});
