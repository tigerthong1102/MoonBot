// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError } from "@/state/api";
import { CloudMailboxApproval } from "./CloudMailboxApproval";

const fixture = vi.hoisted(() => ({ config: { cloudHome: true, team: false }, owner: true }));
vi.mock("@/state/store-select", () => ({ useStoreSelector: (select: (state: typeof fixture) => unknown) => select(fixture) }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => fixture.owner }));
vi.mock("@/state/api", async original => ({ ...await original<object>(), api: vi.fn() }));

let host: HTMLElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fixture.config = { cloudHome: true, team: false };
  fixture.owner = true;
  vi.mocked(api).mockReset();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const render = async (id = "casey", granted = true) => act(async () => {
  root.render(createElement(CloudMailboxApproval, {
    bot: { id, name: id.toUpperCase() }, apps: [{ slug: "email", scope: granted ? "read" : null }],
  }));
});
const click = async () => act(async () => host.querySelector("button")!.click());
const pending = { disconnected: true, disconnectedRevision: "a".repeat(64) };
const nextRevision = "b".repeat(64);

it.each([true, false])("lets a verified server owner approve only the disconnection on screen (cloudHome=%s)", async cloudHome => {
  fixture.config.cloudHome = cloudHome;
  expect(window.ogb).toBeUndefined();
  vi.mocked(api).mockResolvedValueOnce(pending).mockResolvedValueOnce({ disconnected: false });
  await render();
  expect(api).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api).mock.calls[0]?.[1]?.body).toBeUndefined();
  expect(host.textContent).toContain("Shared mail is blocked for CASEY");
  expect(host.textContent).toContain("including those added later");
  await click();
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenLastCalledWith("/api/email/shared-access/casey", expect.objectContaining({
    method: "PUT", body: JSON.stringify({ useShared: true, disconnectedRevision: pending.disconnectedRevision }),
  }));
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).toContain("approved for CASEY");
});

it("hides the approval and all diagnostics when the server rejects a browser admin", async () => {
  fixture.config.cloudHome = false;
  vi.mocked(api).mockRejectedValueOnce(new ApiError("private", 403));
  await render();
  expect(api).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api).mock.calls[0]?.[1]?.body).toBeUndefined();
  expect(host.textContent).toBe("");
  expect(host.querySelector("button")).toBeNull();
});

it("requires refresh and a new decision after a stale approval, without replaying the write", async () => {
  vi.mocked(api).mockResolvedValueOnce(pending).mockRejectedValueOnce(new ApiError("private", 409))
    .mockResolvedValueOnce({ ...pending, disconnectedRevision: nextRevision }).mockResolvedValueOnce({ disconnected: false });
  await render();
  await click();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Refresh");
  expect(host.textContent).not.toContain("private");
  await click();
  expect(vi.mocked(api).mock.calls[2]?.[1]?.body).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
  await click();
  expect(JSON.parse(String(vi.mocked(api).mock.calls[3]?.[1]?.body))).toEqual({ useShared: true, disconnectedRevision: nextRevision });
});

it("clears stale permissions on a bot change and on authorization loss", async () => {
  vi.mocked(api).mockResolvedValueOnce(pending).mockResolvedValueOnce({ disconnected: false })
    .mockResolvedValueOnce(pending).mockRejectedValueOnce(new ApiError("private", 403));
  await render();
  await render("other");
  expect(host.textContent).toBe("");
  await render();
  await click();
  expect(host.textContent).toBe("");
  expect(host.querySelector("button")).toBeNull();
});

it.each([undefined, "invalid"])("cannot grant access with an unverified disconnection revision (%s)", async disconnectedRevision => {
  vi.mocked(api).mockResolvedValue({ disconnected: true, disconnectedRevision });
  await render();
  expect(host.textContent).not.toContain("Allow this bot");
  await click();
  expect(vi.mocked(api).mock.calls.every(([, init]) => !init?.body)).toBe(true);
});

it("never probes from a team, guest, desktop, ungranted bot or paired client", async () => {
  fixture.config.team = true;
  await render();
  fixture.config.team = false;
  fixture.owner = false;
  await render();
  fixture.owner = true;
  fixture.config.cloudHome = false;
  vi.stubGlobal("ogb", { companion: {} });
  await render();
  fixture.config.cloudHome = true;
  await render("casey", false);
  vi.stubGlobal("ogb", { remoteClient: { active: true } });
  await render();
  expect(api).not.toHaveBeenCalled();
  expect(host.textContent).toBe("");
});
