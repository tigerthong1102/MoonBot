import { afterEach, expect, it, vi } from "vitest";
import { bindBrowserSession, confirmedBrowserStorageOwner, enterGuestMode, fetchApprovedBrowserSession, serverFetch } from "./relay-server";
import { readSessionState } from "./session";

afterEach(() => { vi.unstubAllGlobals(); });

it("only releases note titles to the still-bound, freshly verified browser session",async()=>{
  vi.stubGlobal("location",{origin:"https://app.example"});
  const active={kind:"session",id:"one",environmentId:"account",expiresAt:Date.now()+60_000};
  const read=vi.fn(async()=>Response.json(active));
  vi.stubGlobal("fetch",read);
  bindBrowserSession(active.id,active.environmentId);
  try {
    expect(await confirmedBrowserStorageOwner()).toBe("account");
    expect(read).toHaveBeenCalledWith("/api/auth/session",expect.objectContaining({cache:"no-store",redirect:"error"}));
    for (const change of [{id:"other"},{environmentId:"different"},{expiresAt:1},
      {expiresAt:String(active.expiresAt)},{expiresAt:null},{kind:"guest"}]) {
      read.mockResolvedValueOnce(Response.json({...active,...change}));
      expect(await confirmedBrowserStorageOwner()).toBeUndefined();
    }
    read.mockImplementationOnce(async()=>{
      bindBrowserSession("other","different");
      return Response.json(active);
    });
    expect(await confirmedBrowserStorageOwner()).toBeUndefined();
  } finally { bindBrowserSession(""); }
});

it("isolates guest reads, checks the approved email session and keeps model previews anonymous", async () => {
  const session = { kind: "session", id: "new-session", via: "cookie", label: "StartupBot", scopes: ["client"], expiresAt: Date.now() + 60000, environmentId: "test" };
  const request = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(session));
  vi.stubGlobal("location", { origin: "https://app.example" });
  vi.stubGlobal("fetch", request);
  enterGuestMode();
  expect((await serverFetch("/api/auth/session")).status).toBe(401);
  expect((await serverFetch("/api/config")).status).toBe(428);
  expect((await serverFetch("/api/web/friend-invites")).status).toBe(428);
  expect((await serverFetch("/api/web/friend-invites", { method: "POST" })).status).toBe(428);
  expect(request).not.toHaveBeenCalled();
  expect(await readSessionState(fetchApprovedBrowserSession, true)).toMatchObject({ kind: "session", id: session.id });
  expect(request).toHaveBeenCalledWith("/api/auth/session", { credentials: "same-origin", cache: "no-store", redirect: "error" });
  expect((await serverFetch("/api/auth/session")).status).toBe(401);
  bindBrowserSession(session.id);
  for (const method of ["GET","POST"]) {
    await serverFetch("/api/web/friend-invites", { method });
    expect(new Headers(request.mock.calls.at(-1)?.[1]?.headers).get("x-startupbot-session")).toBe(session.id);
  }
  expect((await serverFetch("/api/web/friend-invites", { method: "DELETE" })).status).toBe(428);
  expect((await serverFetch("/api/web/friend-invites/other")).status).toBe(428);
  await serverFetch("/api/web/provider");
  expect(new Headers(request.mock.calls.at(-1)?.[1]?.headers).get("x-startupbot-session")).toBe(session.id);
  await serverFetch("/api/web/featured-model", { credentials: "omit" });
  expect(request).toHaveBeenLastCalledWith("/api/web/featured-model", { credentials: "omit" });
  expect((await serverFetch("/api/config")).status).toBe(428);
});
