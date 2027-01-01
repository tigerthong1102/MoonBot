// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeWebPlan, billingReturn, useWebPlan } from "./web-billing";
import { setRelayLink } from "./relay-server";
import { readSessionState, type SessionState } from "./session";

it("only resumes an unambiguous local plan, invoice or credit page after sign-in", () => {
  const resolve = (path: string) => billingReturn(new URL(path, "https://app.startupbot.ai"));
  expect(resolve("/sign-in?billing=pro&lang=vi&next=https://example.org")).toBe("https://app.startupbot.ai/billing?lang=vi&plan=pro");
  expect(resolve("/sign-in?billing=plus&entry=web")).toBe("https://app.startupbot.ai/billing?lang=en&plan=plus&entry=web");
  expect(resolve("/sign-in?billing=invoices")).toBe("https://app.startupbot.ai/billing?lang=en&view=invoices");
  expect(resolve("/sign-in?billing=invoices&lang=vi&entry=service&next=other")).toBe(
    "https://app.startupbot.ai/billing?lang=vi&view=invoices&entry=service");
  for (const target of ["starter", "credits", "invoices&entry=web"]) {
    expect(resolve("/sign-in?billing=" + target + "&entry=service")).toBeUndefined();
  }
  expect(resolve("https://other.example.test/sign-in?billing=invoices&entry=service")).toBeUndefined();
  expect(resolve("/sign-in?billing=credits")).toBe("https://app.startupbot.ai/billing?lang=en&view=credits");
  expect(resolve("/sign-in?billing=credits&lang=vi&entry=web&next=https://example.org")).toBe(
    "https://app.startupbot.ai/billing?lang=vi&view=credits&entry=web");
  for (const path of ["/sign-in?billing=credits&billing=plus", "/sign-in?billing=credits#other",
    "/?billing=pro", "/sign-in?billing=pro&billing=max", "/sign-in?billing=constructor",
    "/sign-in?billing=plus#other", "/sign-in?billing=unknown", "/sign-in"]) expect(resolve(path)).toBeUndefined();
});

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
  expect(readSessionState).toHaveBeenCalledWith(expect.any(Function), true);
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

describe("the hosted account plan", () => {
  let host: HTMLDivElement, root: Root;
  let focused: boolean, hidden: boolean;
  const load = vi.fn<typeof fetch>();
  const usage = (name?: string, end = Date.now() + 300000) => Response.json({
    sessionId: user.id, account: "buyer", commercial: name ? { name, end, active: true } : undefined,
  });
  function Status({ session }: { session: SessionState }) {
    return useWebPlan(true, session) ?? "portal";
  }
  const render = (session: SessionState = user) => act(async () => root.render(createElement(Status, { session })));
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const emit = (type: string) => act(async () => { window.dispatchEvent(new Event(type)); });
  const storage = (key: string, newValue = "signal") => act(async () => {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(user.expiresAt - 300000);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", load.mockReset());
    vi.mocked(readSessionState).mockResolvedValue(user);
    focused = true;
    hidden = false;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("checks for revocation while focused without flashing the fallback during a check", async () => {
    const delayed = Promise.withResolvers<Response>();
    load.mockResolvedValueOnce(usage("Max")).mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(usage("Plus"));
    await render();
    expect(host.textContent).toBe("Max");
    await wait(59999);
    expect(load).toHaveBeenCalledOnce();
    await wait(1);
    await emit("focus");
    expect(load).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe("Max");
    await act(async () => delayed.resolve(usage()));
    expect(host.textContent).toBe("portal");
    await emit("online");
    expect(host.textContent).toBe("Plus");
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("coalesces a plan change during a read and never accepts the stale result or a storage payload", async () => {
    const delayed = Promise.withResolvers<Response>(), next = Promise.withResolvers<Response>();
    load.mockResolvedValueOnce(usage("Plus")).mockReturnValueOnce(delayed.promise).mockReturnValueOnce(next.promise);
    await render();
    await storage("other");
    expect(load).toHaveBeenCalledOnce();
    for (let i = 0; i < 3; i++) await storage("sb.plan.refresh.v1", "fake plan");
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => delayed.resolve(usage("Stale")));
    expect(load).toHaveBeenCalledTimes(3);
    expect(host.textContent).toBe("Plus");
    await act(async () => next.resolve(usage("Pro")));
    expect(host.textContent).toBe("Pro");
  });

  it("suspends hidden or blurred pages and drops pending results from the previous session", async () => {
    const delayed = Promise.withResolvers<Response>();
    load.mockResolvedValueOnce(usage("Plus")).mockReturnValueOnce(delayed.promise);
    focused = false;
    await render();
    await emit("online");
    await wait(61000);
    expect(load).not.toHaveBeenCalled();
    focused = true;
    await emit("focus");
    expect(host.textContent).toBe("Plus");
    hidden = true;
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await storage("sb.plan.refresh.v1");
    await wait(61000);
    expect(host.textContent).toBe("portal");
    expect(load).toHaveBeenCalledOnce();
    hidden = false;
    await emit("pageshow");
    const request = load.mock.calls[1][1]!.signal!;
    await storage("startupbot.web.session", "someone-else");
    expect(request.aborted).toBe(true);
    await act(async () => delayed.resolve(usage("Previous")));
    await emit("focus");
    await wait(61000);
    expect(host.textContent).toBe("portal");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("expires the displayed plan on time and aborts a stuck identity check before recovering", async () => {
    const stalled = Promise.withResolvers<Response>();
    load.mockResolvedValueOnce(usage("Plus", Date.now() + 65000)).mockResolvedValueOnce(usage("Old"))
      .mockReturnValueOnce(stalled.promise).mockResolvedValueOnce(usage("New"));
    await render();
    vi.mocked(readSessionState).mockImplementationOnce(async read => {
      await read!("/api/auth/session", { credentials: "same-origin" });
      return user;
    });
    await wait(60000);
    const signal = load.mock.calls[2][1]!.signal!;
    expect(signal).toBe(load.mock.calls[1][1]!.signal);
    expect(host.textContent).toBe("Plus");
    await wait(5000);
    expect(host.textContent).toBe("portal");
    await wait(5000);
    expect(signal.aborted).toBe(true);
    await wait(60000);
    expect(host.textContent).toBe("New");
    await act(async () => stalled.resolve(Response.json({})));
    expect(host.textContent).toBe("New");
  });

  it("aborts on disconnect, waits for focus, and stops checking at the original session deadline", async () => {
    const delayed = Promise.withResolvers<Response>();
    load.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(usage("Plus"));
    await render({ ...user, expiresAt: Date.now() + 90000 });
    const request = load.mock.calls[0][1]!.signal!;
    await emit("offline");
    expect(request.aborted).toBe(true);
    await act(async () => delayed.resolve(usage("Old")));
    focused = false;
    await emit("blur");
    await emit("online");
    await wait(61000);
    expect(host.textContent).toBe("portal");
    expect(load).toHaveBeenCalledOnce();
    focused = true;
    await emit("focus");
    expect(host.textContent).toBe("Plus");
    await wait(29000);
    expect(host.textContent).toBe("portal");
    await emit("pageshow");
    await wait(60000);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
