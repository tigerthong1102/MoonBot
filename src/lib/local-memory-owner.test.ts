// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { deleteWithTwinSources, forPrivateTurn, memoryOwner } from "./local-memory";
import { notifyReferencePermissionChange, watchReferencePermission } from "./browser-reference-permission";

const session = vi.hoisted(() => vi.fn());
vi.mock("./relay-server", () => ({serverFetch:session}));
vi.mock("./companion-bridge", () => ({pageIsThisComputer:()=>true}));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("leaves local sources available when the Twin confirmation is stale", async () => {
  session.mockImplementation(async () => Response.json({kind:"loopback",environmentId:"workspace"}));
  const open = vi.fn();
  vi.stubGlobal("indexedDB", {open});
  const remove = vi.fn();
  const conflict = new Error("twin_changed");
  await expect(deleteWithTwinSources("device/workspace", remove, async () => { throw conflict; }))
    .rejects.toBe(conflict);
  expect(open).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("rechecks the owner after reading the Twin revision before opening storage", async () => {
  let account = "a";
  session.mockImplementation(async () => Response.json({kind:"loopback",environmentId:"workspace"}));
  vi.stubGlobal("ogb", {personalAccount:{localOwner:async () => account}});
  const open = vi.fn();
  vi.stubGlobal("indexedDB", {open});
  const remove = vi.fn();
  await expect(deleteWithTwinSources("a/workspace", remove, async () => { account = "b"; }))
    .rejects.toThrow("changed");
  expect(open).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("checks server permission after another tab saves and ignores late reads after focus or unmount", async () => {
  const changes = new EventTarget();
  const post = vi.fn(() => changes.dispatchEvent(new Event("message")));
  vi.stubGlobal("BroadcastChannel", class {
    addEventListener = changes.addEventListener.bind(changes);
    removeEventListener = changes.removeEventListener.bind(changes);
    postMessage = post;
    close() {}
  });
  const waiting = Promise.withResolvers<Response>();
  const closed = Promise.withResolvers<Response>();
  session.mockReturnValueOnce(waiting.promise)
    .mockResolvedValueOnce(Response.json({ allowReferences: false }))
    .mockResolvedValueOnce(Response.json({ allowReferences: true }))
    .mockReturnValueOnce(closed.promise);
  const changed = vi.fn();
  const stop = watchReferencePermission(changed);
  try {
    window.dispatchEvent(new Event("focus"));
    notifyReferencePermissionChange();
    expect(post).toHaveBeenCalledWith(null);
    expect(session).toHaveBeenCalledWith("/api/web/twin?references=1", expect.objectContaining({cache:"no-store",redirect:"error"}));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(false));
    waiting.resolve(Response.json({ allowReferences: true }));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(changed.mock.calls).toEqual([[false], [true]]);
    notifyReferencePermissionChange();
  } finally {
    stop();
  }
  closed.resolve(Response.json({ allowReferences: false }));
  window.dispatchEvent(new Event("focus"));
  notifyReferencePermissionChange();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(session).toHaveBeenCalledTimes(4);
  expect(changed.mock.calls).toEqual([[false], [true]]);
});

it("keeps the original owner pinned across the desktop session probe even without an account event", async () => {
  let account = "first";
  vi.stubGlobal("ogb", {personalAccount:{localOwner:async () => account}});
  session.mockImplementation(async () => {
    account = "second";
    return Response.json({kind:"loopback",environmentId:"workspace"});
  });
  const changed = vi.fn();
  expect(await memoryOwner(changed)).toBeUndefined();
  expect(await memoryOwner(changed)).toBe("second/workspace");
  expect(changed).toHaveBeenCalledOnce();
});

it("withdraws the preview question on an unannounced switch during the first read", async () => {
  const localOwner = vi.fn().mockResolvedValueOnce("first").mockResolvedValueOnce("second");
  vi.stubGlobal("ogb", {personalAccount:{localOwner}});
  session.mockResolvedValueOnce(Response.json({kind:"loopback",environmentId:"workspace"}));
  const cancel = vi.fn();
  localStorage.setItem("startupbot.hasLocalReferences","1");
  try {
    expect(await forPrivateTurn("twin","Private question",cancel)).toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    localStorage.removeItem("startupbot.hasLocalReferences");
  }
});

it.each(["unresolved","failed probe","unavailable session"])("withdraws on a switch with %s", async mode => {
  const localOwner = vi.fn().mockResolvedValueOnce(mode==="unresolved" ? null : "first").mockResolvedValueOnce("device");
  vi.stubGlobal("ogb", {personalAccount:{localOwner}});
  if (mode==="failed probe") session.mockRejectedValueOnce(new TypeError("offline"));
  else session.mockResolvedValueOnce(new Response(null,{status:503}));
  const cancel = vi.fn();
  expect(await memoryOwner(cancel)).toBeUndefined();
  expect(cancel).toHaveBeenCalledOnce();
});
