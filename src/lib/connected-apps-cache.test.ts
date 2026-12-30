import { describe, expect, it, vi } from "vitest";

import { CONNECTED_APPS_CACHE_KEY, readCachedInventory, writeCachedInventory } from "./connected-apps-cache";

const fakeStorage = (seed: Record<string, string> = {}): Storage => {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
};

const gmail = { connected: true, pending: false, status: "ACTIVE", accounts: [{ id: "ca_1", status: "ACTIVE" }] };

vi.mock("@/state/store", () => ({ api: vi.fn() }));

describe("connected apps cache", () => {
  it.each(["success", "offline", "incomplete"])("discards a previous account's late %s response", async (outcome) => {
    vi.resetModules();
    const { api } = await import("@/state/store");
    const { preloadConnectedApps, forgetConnectedApps, connectorStatusMemory, ownAppsPossible } = await import("./connected-apps");
    const storage = fakeStorage({ unrelated: "keep" });
    vi.stubGlobal("localStorage", storage);
    try {
      const prior = { services: { gmail }, ownApps: true };
      const next = { services: { files: { connected: true } } };
      let finish!: (result: typeof prior & { inventoryComplete?: boolean }) => void;
      let reject!: (cause: Error) => void;
      const pending = new Promise<typeof prior>((resolve, fail) => { finish = resolve; reject = fail; });
      vi.mocked(api).mockReset().mockResolvedValueOnce(prior).mockReturnValueOnce(pending).mockResolvedValueOnce(next);
      await preloadConnectedApps();
      expect(ownAppsPossible()).toBe(true);
      expect(readCachedInventory()?.services).toEqual(prior.services);
      const old = preloadConnectedApps(true);
      forgetConnectedApps();
      expect(ownAppsPossible()).toBe(false);
      expect(connectorStatusMemory()).toBeNull();
      expect(readCachedInventory()).toBeNull();
      expect(storage.getItem("unrelated")).toBe("keep");
      await preloadConnectedApps(true);
      if (outcome === "offline") reject(new Error("offline"));
      else finish({ ...prior, inventoryComplete: outcome === "success" });
      expect(await old).toEqual({ services: {}, authoritative: false });
      expect(ownAppsPossible()).toBe(false);
      expect(await preloadConnectedApps()).toEqual({ ...next, authoritative: true });
      expect(readCachedInventory()?.services).toEqual(next.services);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("round-trips an inventory", () => {
    const storage = fakeStorage();
    writeCachedInventory({ gmail }, 1_700_000_000_000, storage);
    expect(readCachedInventory(storage)).toEqual({ at: 1_700_000_000_000, services: { gmail } });
  });

  it("returns nothing when the user has no cache yet", () => {
    expect(readCachedInventory(fakeStorage())).toBeNull();
  });

  it("ignores a cache it cannot make sense of, rather than throwing at paint time", () => {
    expect(readCachedInventory(fakeStorage({ [CONNECTED_APPS_CACHE_KEY]: "{{{" }))).toBeNull();
    expect(readCachedInventory(fakeStorage({ [CONNECTED_APPS_CACHE_KEY]: '{"services":"nope"}' }))).toBeNull();
    expect(readCachedInventory(fakeStorage({ [CONNECTED_APPS_CACHE_KEY]: '"a string"' }))).toBeNull();
  });

  it("rejects malformed service and account records before the panel paints them", () => {
    const cached = (services: unknown) => fakeStorage({
      [CONNECTED_APPS_CACHE_KEY]: JSON.stringify({ at: 1, services }),
    });
    expect(readCachedInventory(cached({ gmail: { connected: "yes" } }))).toBeNull();
    expect(readCachedInventory(cached({ gmail: { connected: true, accounts: "invalid" } }))).toBeNull();
    expect(readCachedInventory(cached({
      gmail: { connected: true, accounts: [{ id: "ca_1", status: 42 }] },
    }))).toBeNull();
    expect(readCachedInventory(cached({
      gmail: { connected: true, accounts: [{ id: "ca_1", status: "ACTIVE", alias: 7 }] },
    }))).toBeNull();
  });

  it("survives storage that throws, which a private window does", () => {
    const throwing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    } as unknown as Storage;
    expect(readCachedInventory(throwing)).toBeNull();
    expect(() => writeCachedInventory({ gmail }, 1, throwing)).not.toThrow();
  });

  it("keeps only what the panel paints, never a credential", () => {
    const storage = fakeStorage();
    writeCachedInventory({ gmail }, 1, storage);
    const raw = storage.getItem(CONNECTED_APPS_CACHE_KEY) ?? "";
    expect(raw).toContain("gmail");
    expect(raw).toContain("ca_1");
    expect(raw).not.toMatch(/ak_|token|secret|key"\s*:/i);
  });

  it("does not blow up when storage is missing entirely", () => {
    const spy = vi.fn();
    expect(readCachedInventory(undefined)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
});
