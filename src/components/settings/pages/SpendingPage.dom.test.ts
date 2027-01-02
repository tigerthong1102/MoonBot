// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SpendingPage } from "./SpendingPage";

const shell = vi.hoisted(() => ({
  ctx: { desktop: true, admin: true, cloud: false, client: false, team: false },
  place: { kind: "computer" },
  go: vi.fn(),
}));
vi.mock("../settings-shell", () => ({ useSettingsShell: () => shell }));
vi.mock("../../AdminOnly", () => ({ AdminOnly: ({children}: {children: unknown}) => children }));
vi.mock("../../UsageSection", () => ({ UsageSection: () => "Workspace usage" }));
const host = document.createElement("div");
const root = () => createRoot(host);
let ui: ReturnType<typeof root>;
afterEach(async () => {
  await act(async () => ui.unmount());
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "ogb");
});

it("shows personal allowance above workspace usage and clears it outside the local account", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const status = vi.fn(async () => ({
    ready: true, accountId: "a", sessionScope: "one", email: "buyer@example.org",
    plan: "plus", remaining: 33, ends: Date.now() + 86400000, next: Date.now() + 3600000,
  }));
  Object.defineProperty(window, "ogb", {configurable:true, value:{paidPlanChat:{status}}});
  ui = root();
  const render = () => act(async () => ui.render(createElement(SpendingPage)));
  await render();
  expect(host.querySelector("progress")?.value).toBe(33);
  expect(host.textContent).toMatch(/Startup AI Plus.*Workspace usage/s);
  for (const state of [{client:true}, {cloud:true}, {team:true}, {admin:false}, {desktop:false}]) {
    const previous = shell.ctx;
    shell.ctx = {...previous, ...state};
    await render();
    expect(host.querySelector("progress")).toBeNull();
    expect(host.textContent).not.toContain("buyer@example.org");
    shell.ctx = previous;
  }
  expect(status).toHaveBeenCalledTimes(1);
});
