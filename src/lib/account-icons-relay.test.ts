// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { bindBrowserSession, enterGuestMode, serverFetch } from "./relay-server";

it("offers the account icon picker before provider setup only once the browser session is bound", async () => {
  const fetch = vi.fn(async (_path: string, _init: RequestInit) => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const call = (action: string) => serverFetch("/api/web/discovery", {method:"POST", body: JSON.stringify({action})});
  try {
    enterGuestMode();
    expect((await call("appearance.read")).status).toBe(428);
    bindBrowserSession("fixture-session");
    expect((await call("assist")).status).toBe(428);
    expect((await call("next")).status).toBe(428);
    expect((await call("appearance.read")).status).toBe(200);
    expect((await call("appearance.save")).status).toBe(200);
    const profiles = "/api/web/business-profiles";
    expect((await serverFetch(profiles, { method: "POST" })).status).toBe(428);
    bindBrowserSession("fixture-session", "fixture-owner");
    expect((await serverFetch(profiles)).status).toBe(428);
    expect((await serverFetch(profiles, { method: "POST" })).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [,init] of fetch.mock.calls) expect(new Headers(init.headers).get("x-startupbot-session")).toBe("fixture-session");
  } finally { vi.unstubAllGlobals(); }
});
