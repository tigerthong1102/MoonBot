// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://app.startupbot.ai/"}
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { browserPlanItems, type BrowserPlanEntry } from "./BrowserPlanLinks";
import BrowserProfileMenu from "./BrowserProfileMenu";
import { StartupBotPlan } from "./StartupBotPlan";
import { serverFetch } from "@/lib/relay-server";
import { loadLocale, t } from "@/lib/i18n";

vi.mock("@/lib/relay-server", () => ({ serverFetch:vi.fn() }));

let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const expected = (lang:string) => ["plans", "billing", "credits"].map(
  anchor => "https://app.startupbot.ai/billing?lang=" + lang + "&entry=web#" + anchor);

it.each(["vi", "en"] as const)("opens the three %s menu links with no customer identifiers", async lang => {
  await loadLocale(lang);
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const items = browserPlanItems();
  expect(items.map(i => i.label)).toEqual(lang === "vi"
    ? ["Startup AI Plan", "Thanh toán và hóa đơn", "Mua thêm Startup AI Credit"]
    : ["Startup AI Plan", "Billing and invoices", "Buy Startup AI Credit"]);
  items.forEach(i => i.onSelect());
  expect(open.mock.calls).toEqual(expected(lang).map(url => [url, "_blank", "noopener,noreferrer"]));
});

it.each(["en", "vi"] as const)("shows the verified %s allowance and the reset in Settings before opening billing", async lang => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await loadLocale(lang);
  const plan = {ready:true, via:"app", plan:"pro", remaining:37, ends:Date.now()+86400000,
    next:Date.now()+3600000, email:"account@example.org", models:["openrouter/auto"]};
  vi.mocked(serverFetch).mockResolvedValueOnce(Response.json(plan));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(StartupBotPlan, {detail:true})));
  const summary = document.querySelector('[data-startupbot-plan="pro"]')!;
  expect(summary.querySelector("progress")?.value).toBe(37);
  expect(summary.textContent).toContain(t("paidChat.resets"));
  expect(summary.textContent).toContain(t("settings.plan.thisWeek"));
  expect(summary.querySelector("progress")?.getAttribute("aria-label")).toBe(t("paidChat.remaining"));
  expect(summary.querySelector("progress")?.getAttribute("aria-valuetext")).toBe(t("planUsage.left", {remaining:"37"}));
  expect(summary.textContent).not.toContain(plan.email);
  expect(document.querySelector("dialog")).toBeNull();
  expect(serverFetch).toHaveBeenCalledTimes(1);
});

it("retries a failed first check in Usage without exposing a stale allowance", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await loadLocale("en");
  let complete!: (result: Response) => void;
  vi.mocked(serverFetch)
    .mockResolvedValueOnce(new Response(null, {status:503}))
    .mockReturnValueOnce(new Promise<Response>(resolve => { complete = resolve; }));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(StartupBotPlan, {detail:true})));
  expect(document.querySelector("progress")).toBeNull();
  expect(document.querySelector('[role="status"]')?.textContent).toBe(t("planUsage.fetchError"));
  const retry = document.querySelector("button")!;
  expect(retry.textContent).toBe(t("common.tryAgain"));
  await act(async () => retry.click());
  expect(retry.disabled).toBe(true);
  expect(document.querySelector('[role="status"]')?.textContent).toBe(t("planUsage.loading"));
  await act(async () => complete(Response.json({ready:true, via:"app", plan:"pro", remaining:0,
    ends:Date.now()+86400000, email:"account@example.org", models:["openrouter/auto"]})));
  expect(serverFetch).toHaveBeenCalledTimes(2);
  expect(document.querySelector("progress")?.getAttribute("value")).toBe("0");
  expect(document.body.textContent).not.toContain(t("planUsage.fetchError"));
});

it.each([401,403,200])("keeps the plan hidden when no usable membership is returned (%i)", async status => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await loadLocale("en");
  vi.mocked(serverFetch).mockResolvedValueOnce(Response.json({ready:false}, {status}));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(StartupBotPlan, {detail:true})));
  expect(document.body.textContent).toBe("");
  expect(document.querySelector("progress,button")).toBeNull();
});

it.each(["purchase", "app"])("shows the prepaid Pro name and portal links via %s", async via => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await loadLocale("en");
  localStorage.setItem("sb.plan.refresh.v1", String(Date.now()));
  const plan = {ready:true, via, plan:"pro", autoRenew:false, email:"buyer@example.org",
    remaining:100, ends:Date.now()+3600000, models:["openrouter/auto"]};
  vi.mocked(serverFetch).mockImplementation(async url => Response.json(
    via === "purchase" && url === "/api/web/startupbot-plan" ? {via} : plan));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(StartupBotPlan)));
  const button = document.querySelector<HTMLButtonElement>('[data-startupbot-plan="pro"]')!;
  expect(button.textContent).toBe("Pro");
  await act(async () => button.click());
  const dialog = document.querySelector("dialog")!;
  expect(dialog.textContent).toContain("Startup AI Pro");
  expect(dialog.textContent).toContain(t("settings.plan.noRenewal"));
  expect(dialog.textContent).not.toContain("Plus");
  const settingsShortcut = vi.fn();
  window.addEventListener("keydown", settingsShortcut);
  try {
    for (const key of ["Tab", "Escape"]) {
      const event = new KeyboardEvent("keydown", {key, shiftKey:key === "Tab", bubbles:true, cancelable:true});
      dialog.querySelector("button")!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(settingsShortcut).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", settingsShortcut);
  }
  const links = [...dialog.querySelectorAll("a")];
  expect(links.map(a => a.href)).toEqual([...expected("en"), "https://app.startupbot.ai/?chat=startupbot"]);
  expect(links[2].textContent).toBe("Buy Startup AI Credit ↗");
  expect(links.every(a => a.target === "_blank" && a.rel === "noopener noreferrer")).toBe(true);
  const urls = vi.mocked(serverFetch).mock.calls.map(([url]) => url);
  expect(urls.includes("https://startupbot.ai/billing/plan/status")).toBe(via === "purchase");
});

it("uses a single account row for the active plan and restores the catalog on expiry", async () => {
  await loadLocale("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let current: BrowserPlanEntry | undefined;
  let ready = true;
  const compare = vi.fn();
  const ends = Date.now()+3600000;
  vi.mocked(serverFetch).mockImplementation(async () => Response.json(ready
    ? {ready, via:"app", plan:"pro", remaining:72, ends, models:["openrouter/auto"]}
    : {ready}));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(StartupBotPlan, {onMenuPlan: entry => {current = entry}})));
  const items = browserPlanItems(current, compare);
  expect(items.map(i => i.label)).toEqual(["Startup AI Pro", "Billing and invoices", "Buy Startup AI Credit"]);
  expect(document.querySelector("[data-startupbot-plan]")).toBeNull();
  await act(async () => items[0]!.onSelect());
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  expect(document.querySelector("dialog progress")?.getAttribute("value")).toBe("72");
  expect(compare).not.toHaveBeenCalled();
  ready = false;
  await act(async () => {window.dispatchEvent(new Event("focus"))});
  expect(document.querySelector("dialog")).toBeNull();
  expect(current).toBeUndefined();
  browserPlanItems(current, compare)[0]!.onSelect();
  expect(compare).toHaveBeenCalledOnce();
});

it("keeps the plan dialog accessible from the guest profile without a web login", async () => {
  await loadLocale("vi");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("sb.plan.refresh.v1", String(Date.now()));
  const plan = {ready:true, via:"purchase", plan:"plus", autoRenew:false, email:"qa@example.org",
    remaining:80, ends:Date.now()+3600000, models:["example/test"]};
  vi.mocked(serverFetch).mockImplementation(async url => Response.json(
    url === "/api/web/startupbot-plan" ? {via:"purchase"} : plan));
  const closeDrawer = vi.fn();
  function Guest() {
    const [entry, setEntry] = useState<BrowserPlanEntry>();
    return [
      createElement(BrowserProfileMenu, {key:"profile", plan:entry, openAccount:vi.fn(), closeDrawerForMenu:closeDrawer}),
      createElement(StartupBotPlan, {key:"home", home:true, onMenuPlan:setEntry}),
    ];
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(Guest)));
  expect(document.querySelector("header [data-startupbot-plan]")).toBeNull();
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
  const rows = document.querySelectorAll<HTMLButtonElement>('[data-menu-key="browser-plans"]');
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("Startup AI Plus");
  expect(document.querySelector('[data-menu-key="invite-friends"]')).toBeNull();
  await act(async () => rows[0]!.click());
  expect(closeDrawer).toHaveBeenCalledOnce();
  expect(document.querySelector("dialog progress")?.getAttribute("value")).toBe("80");
});
