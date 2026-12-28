// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { forPrivateTurn, memoryOwner } from "./local-memory";

const session = vi.hoisted(() => vi.fn());
vi.mock("./relay-server", () => ({serverFetch:session}));
vi.mock("./companion-bridge", () => ({pageIsThisComputer:()=>true}));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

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
