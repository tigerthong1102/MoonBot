import { expect, it } from "vitest";
import { BASE, api, useIndexServer } from "./testing/index-fixture.ts";
useIndexServer();
it("allows only a paired administrator to read bounded diagnostics from the real host", async () => {
  const pair = async (scopes: string[]) => {
    const opened = await api("POST", "/api/auth/pairing", { scopes }); expect(opened.status).toBe(200);
    const paired = await api("POST", "/api/auth/pair", { code: opened.body.code }); expect(paired.status).toBe(200);
    return paired.body.token as string;
  };
  const admin = await pair(["admin", "client"]), member = await pair(["client"]);
  const path = `${BASE}/api/provider-diagnostics`;
  expect((await api("GET", "/api/provider-diagnostics")).status).toBe(403);
  const get = (token: string) => fetch(path, { headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "192.0.2.10" } });
  expect((await get(member)).status).toBe(403);
  const owner = await get(admin); expect(owner.status).toBe(200); expect(owner.headers.get("cache-control")).toBe("no-store");
  const { version, cachedAt, truncated, providers, ...extra } = await owner.json() as any;
  expect(version).toBe(1); expect(typeof cachedAt).toBe("number"); expect(typeof truncated).toBe("boolean"); expect(extra).toEqual({});
  expect(providers.length).toBeGreaterThan(0); expect(providers.length).toBeLessThanOrEqual(100);
  for (const provider of providers) {
    expect(Object.keys(provider).sort()).toEqual(["healthAt", "healthState", "ordinal", "provider", "usageAt", "usageState", "windows"].sort());
    for (const window of provider.windows) expect(Object.keys(window).sort()).toEqual(["window", "usedPercent", "resetsAt"].sort());
  }
  expect((await fetch(path, { method: "POST", headers: { authorization: `Bearer ${admin}` } })).status).not.toBe(200);
});
