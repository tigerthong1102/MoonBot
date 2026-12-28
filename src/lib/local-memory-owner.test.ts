// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { memoryOwner } from "./local-memory";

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
