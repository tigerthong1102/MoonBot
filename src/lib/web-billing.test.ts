import { afterEach, expect, it, vi } from "vitest";
import { activeWebPlan } from "./web-billing";
import { setRelayLink } from "./relay-server";
import { readSessionState } from "./session";

vi.mock("./session", () => ({ readSessionState: vi.fn() }));
const user = { kind: "session" as const, label: "Me", scopes: ["admin"], expiresAt: Date.now() + 300000, id: "a" };
const plan = { name: "StartupBot Max", active: true, end: Date.now() + 60000 };

afterEach(() => {
  setRelayLink(null);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("never forwards a hosted account identifier to a paired computer or uses its plan", async () => {
  const relay = { fetch: vi.fn(), close: vi.fn() };
  const load = vi.fn(async () => {
    setRelayLink(relay);
    return Response.json({ account: "buyer", sessionId: user.id, commercial: plan });
  });
  vi.stubGlobal("fetch", load);
  const { signal } = new AbortController();
  expect(await activeWebPlan(user.id, signal)).toBeUndefined();
  expect(await activeWebPlan(user.id, signal)).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(1);
  expect(relay.fetch).not.toHaveBeenCalled();
  expect(readSessionState).not.toHaveBeenCalled();
});

it("shows a current entitlement only after a same-session server read", async () => {
  const load = vi.fn(async () => Response.json({ account: "buyer", sessionId: "a", commercial: plan }));
  vi.stubGlobal("fetch", load);
  vi.mocked(readSessionState).mockResolvedValue(user);
  const { signal } = new AbortController();
  expect(await activeWebPlan(user.id, signal)).toEqual({ name: plan.name, end: plan.end });
  expect(load).toHaveBeenCalledExactlyOnceWith("/api/account-usage", {
    headers: { "x-startupbot-session": user.id },
    signal, credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  });
  expect(readSessionState).toHaveBeenCalledWith(undefined, true);
  for (const change of [{ id: "b" }, { expiresAt: 0 }, { cloudGuest: true as const }, { scopes: ["client"] }]) {
    vi.mocked(readSessionState).mockResolvedValue({ ...user, ...change });
    expect(await activeWebPlan(user.id, signal)).toBeUndefined();
  }
});

it("ignores unverified, expired and delayed responses, including responses after leaving the page", async () => {
  for (const payload of [{}, { commercial: plan }, { account: "buyer", commercial: plan },
    { account: "buyer", sessionId: "other", commercial: plan }, { account: "buyer", sessionId: "a", commercial: { ...plan, active: false } },
    { account: "buyer", sessionId: "a", commercial: { ...plan, end: 0 } }, { account: "buyer", sessionId: "a", commercial: { ...plan, name: 1 } }]) {
    vi.stubGlobal("fetch", async () => Response.json(payload));
    expect(await activeWebPlan(user.id, new AbortController().signal)).toBeUndefined();
  }
  const controller = new AbortController();
  vi.stubGlobal("fetch", async () => Response.json({ account: "buyer", sessionId: "a", commercial: plan }));
  const response = activeWebPlan(user.id, controller.signal);
  controller.abort();
  expect(await response).toBeUndefined();
  expect(readSessionState).not.toHaveBeenCalled();
});
