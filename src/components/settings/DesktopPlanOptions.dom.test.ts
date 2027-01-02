// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { loadLocale, setLocale } from "@/lib/i18n";
import { planBrowserOpened } from "@/lib/plan-browser";
import { useStartupBotPlan } from "../StartupBotPlanStatus";
import { DesktopPlanOptions } from "./DesktopPlanOptions";

const free = {ready:false, billingScope:"local-scope", email:"buyer@example.test"};
const paid = {...free, ready:true, accountId:"buyer", sessionScope:"period", plan:"plus", ends:Date.now()+86400000, canPrepare:false};
const pass = {...paid, autoRenew:false, canPrepare:undefined};
let root: Root, host: HTMLElement;
async function mount(statusValue: object, compact = false) {
  const status = vi.fn().mockResolvedValue(statusValue);
  const openBilling = vi.fn().mockResolvedValue("opened");
  const openExternal = vi.fn(), openAccount = vi.fn(), comparePlans = vi.fn();
  let changed = () => {};
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ogb", {companion:{}, openExternal, paidPlanChat:{status, openBilling},
    personalAccount:{onChange:(handler:()=>void) => {changed = handler;return ()=>{};}}});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  function Options() {
    const state = useStartupBotPlan(true, true);
    return createElement(DesktopPlanOptions, {
      key:state.accountRevision, state, openAccount, comparePlans:compact ? comparePlans : undefined,
    });
  }
  await act(async () => root.render(createElement(Options)));
  return {status, openBilling, openExternal, openAccount, comparePlans, change: () => changed()};
}
const buy = (target:string) => host.querySelector<HTMLButtonElement>('[data-ai-purchase="' + target + '"]');
const click = async (target:string) => act(async () => {buy(target)!.click();});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setLocale("en");
  vi.unstubAllGlobals();
});

it("shows all six prices in order without a browser and only requests explicit targets", async () => {
  const {openBilling, openExternal, status} = await mount(free);
  expect(status).toHaveBeenCalledWith(true);
  expect(host.textContent).toContain(free.email);
  expect(host.querySelector("a")).toBeNull();
  expect([...host.querySelectorAll("[data-ai-tier]")].map(el => el.getAttribute("data-ai-tier")))
    .toEqual(["starter", "plus", "pro", "super", "max", "ultra"]);
  expect([...host.querySelectorAll("strong")].map(el => el.textContent)).toEqual(["$10","$20","$50","$100","$200","$500"]);
  expect(openBilling).not.toHaveBeenCalled();
  const opened = vi.fn();
  window.addEventListener(planBrowserOpened, opened);
  try {
    expect(buy("credits")).toBeNull();
    for (const target of ["starter","plus","pro","super","max","ultra","billing"]) {
      await click(target);
      expect(openBilling).toHaveBeenLastCalledWith(target, "en", free.billingScope);
    }
    expect(opened).toHaveBeenCalledTimes(7);
    expect(openExternal).not.toHaveBeenCalled();
  } finally { window.removeEventListener(planBrowserOpened, opened); }
});

it("offers higher upgrades without credit for a one-time pass in Vietnamese", async () => {
  await loadLocale("vi");
  const {openBilling} = await mount(pass);
  expect(host.querySelector('[aria-current="true"]')?.textContent).toContain("Gói của bạn");
  expect(buy("starter")).toBeNull();
  expect(buy("plus")).toBeNull();
  expect(buy("pro")?.textContent).toContain("Nâng cấp");
  expect(buy("pro")?.getAttribute("aria-label")).toBe("Nâng cấp lên Pro");
  expect(host.textContent).toContain("/tháng");
  expect(buy("credits")).toBeNull();
  await click("pro");
  expect(openBilling).toHaveBeenCalledExactlyOnceWith("pro", "vi", paid.billingScope);
});
it("keeps credit and invoices but no tier changes through the end of a cancelled monthly plan", async () => {
  await loadLocale("vi");
  const f = await mount({...paid, autoRenew:false});
  expect(host.querySelectorAll("[data-ai-tier] button")).toHaveLength(0);
  expect(buy("service")).toBeNull();
  expect(buy("credits")?.textContent).toContain("Mua thêm Startup AI Credit");
  await click("credits");
  expect(f.openBilling).toHaveBeenCalledExactlyOnceWith("credits", "vi", paid.billingScope);
  expect(buy("billing")?.disabled).toBe(false);
});
it.each(["settling", "reconciling", "receiptReview"])("shows only invoices during %s", async flag => {
  const f = await mount({...paid, autoRenew:true, [flag]:true});
  expect(host.querySelectorAll("[data-ai-tier] button")).toHaveLength(0);
  expect(buy("credits")).toBeNull();
  expect(buy("service")).toBeNull();
  await click("billing");
  expect(f.openBilling).toHaveBeenCalledExactlyOnceWith("billing", "en", paid.billingScope);
});
it.each([["en", "Choose", "Upgrade"], ["vi", "Chọn", "Nâng cấp"]] as const)(
  "offers lower tiers as choices only for a renewing subscription in %s", async (locale, choose, upgrade) => {
    await loadLocale(locale);
    const { openBilling } = await mount({...paid, plan:"pro", autoRenew:true});
    expect(buy("credits")?.disabled).toBe(false);
    expect(buy("pro")?.getAttribute("aria-label")).toContain(" · Pro");
    expect(buy("pro")?.textContent).not.toBe(upgrade);
    expect(openBilling).not.toHaveBeenCalled();
    await click("pro");
    expect(openBilling).toHaveBeenCalledExactlyOnceWith("pro", locale, paid.billingScope);
    openBilling.mockClear();
    expect(buy("starter")?.textContent).toBe(choose);
    expect(buy("plus")?.getAttribute("aria-label")).toBe(choose + " Plus");
    expect(buy("super")?.textContent).toBe(upgrade);
    await click("plus");
    expect(openBilling).toHaveBeenCalledExactlyOnceWith("plus", locale, paid.billingScope);
  });
it.each([
  ["de", "Wählen", "Verwalten"], ["es", "Elegir", "Gestionar"], ["fa", "انتخاب", "مدیریت"],
  ["fr", "Choisir", "Gérer"], ["hi", "चुनें", "प्रबंधित करें"], ["pl", "Wybierz", "Zarządzaj"],
  ["ru", "Выбрать", "Управлять"], ["tr", "Seçin", "Yönet"], ["uk", "Вибрати", "Керувати"],
] as const)("labels both plan selection and subscription management in %s", async (locale, choose, manage) => {
  await loadLocale(locale);
  const {openBilling} = await mount({...paid, plan:"pro", autoRenew:true});
  expect(buy("plus")?.textContent).toBe(choose);
  expect(buy("pro")?.textContent).toBe(manage);
  expect(openBilling).not.toHaveBeenCalled();
});

it("keeps servicing and invoices at Ultra without offering any purchase for unknown renewal", async () => {
  await mount({...paid, plan:"ultra"});
  expect(host.querySelectorAll("[data-ai-tier]")).toHaveLength(6);
  expect(host.querySelectorAll("[data-ai-tier] button")).toHaveLength(0);
  expect(buy("credits")).toBeNull();
  expect(buy("billing")?.disabled).toBe(false);
  expect(buy("service")?.disabled).toBe(false);
});

it.each([["en", false, "Manage subscription"], ["vi", true, "Quản lý gói đăng ký"]] as const)(
  "separates renewal recovery from the invoice handoff when renewal is unknown in %s", async (lang, compact, label) => {
    await loadLocale(lang);
    const f = await mount(paid, compact);
    expect(buy("service")?.textContent).toBe(label);
    expect(buy("starter")).toBeNull();
    expect(buy("plus")).toBeNull();
    expect(f.openExternal).not.toHaveBeenCalled();
    f.openExternal.mockResolvedValueOnce(true);
    await click("service");
    expect(f.openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://app.startupbot.ai/billing?lang=" + lang + "&view=invoices&entry=service");
    expect(f.openBilling).not.toHaveBeenCalled();
    await click("billing");
    expect(f.openBilling).toHaveBeenCalledExactlyOnceWith("billing", lang, paid.billingScope);
    expect(f.openExternal).toHaveBeenCalledOnce();
  });

it("rechecks recovery on focus and removes it after confirmed cancellation, renewal or logout", async () => {
  const f = await mount(paid);
  const refresh = async (value: object) => {
    f.status.mockResolvedValue(value);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
  };
  expect(buy("service")?.disabled).toBe(false);
  await refresh({...paid, autoRenew:false});
  expect(buy("service")).toBeNull();
  expect(buy("plus")).toBeNull();
  await refresh({...paid, autoRenew:true});
  expect(buy("service")).toBeNull();
  await click("plus");
  expect(f.openBilling).toHaveBeenCalledExactlyOnceWith("plus", "en", paid.billingScope);
  await refresh(paid);
  expect(buy("service")?.disabled).toBe(false);
  await refresh({ready:false, requiresSignIn:true});
  expect(buy("service")).toBeNull();
  expect(buy("billing")?.disabled).toBe(true);
  expect(f.openExternal).not.toHaveBeenCalled();
});

it("locks other launches during recovery and never substitutes checkout if the browser fails", async () => {
  const f = await mount(paid);
  let finish!: (opened: boolean) => void;
  f.openExternal.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
  await click("service");
  expect(buy("credits")).toBeNull();
  expect(buy("pro")).toBeNull();
  for (const id of ["service", "billing"]) {
    expect(buy(id)?.disabled).toBe(true);
    await click(id);
  }
  await act(async () => finish(false));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not open");
  expect(buy("service")?.disabled).toBe(false);
  expect(f.openExternal).toHaveBeenCalledOnce();
  expect(f.openBilling).not.toHaveBeenCalled();
});
it("compares from Account in place and never launches a browser to browse prices", async () => {
  const {comparePlans, openExternal, openBilling} = await mount(paid, true);
  const compare = [...host.querySelectorAll("button")].find(button => button.textContent === "Compare plans");
  await act(async () => compare!.click());
  expect(comparePlans).toHaveBeenCalledOnce();
  expect(openBilling).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
});
it("does not retry, expose a failure or keep purchase access after logout", async () => {
  const f = await mount({...paid, autoRenew:true});
  f.openBilling.mockRejectedValueOnce(Error("private-url"));
  await click("credits");
  expect(host.textContent).not.toContain("private-url");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not open");
  f.status.mockResolvedValueOnce({ready:false});
  await act(async () => f.change());
  expect(host.textContent).not.toContain(free.email);
  expect(host.textContent).toContain("Sign in or create an account");
  expect(buy("credits")?.disabled).toBe(true);
  await click("credits");
  expect(f.openBilling).toHaveBeenCalledOnce();
  expect(f.openExternal).not.toHaveBeenCalled();
});

it("keeps all prices but continues only the buyer's open checkout, with no implicit launch", async () => {
  await loadLocale("vi");
  const f = await mount({...free, resumePlan:"pro"});
  expect([...host.querySelectorAll("strong")]).toHaveLength(6);
  expect(buy("pro")?.textContent).toContain("Tiếp tục thanh toán");
  expect(buy("pro")?.getAttribute("aria-label")).toContain("Pro");
  for (const id of ["starter", "plus", "super", "max", "ultra", "credits"]) expect(buy(id)).toBeNull();
  expect(buy("billing")?.disabled).toBe(false);
  expect(f.openBilling).not.toHaveBeenCalled();
  await click("pro");
  expect(f.openBilling).toHaveBeenCalledExactlyOnceWith("pro", "vi", free.billingScope);
  f.status.mockResolvedValue({...free, email:"new@example.test", billingScope:"new"});
  await act(async () => f.change());
  expect(host.textContent).not.toContain(free.email);
  expect(host.textContent).not.toContain("Tiếp tục thanh toán");
  await click("plus");
  expect(f.openBilling).toHaveBeenLastCalledWith("plus", "vi", "new");
});

it("keeps Plus marked current while a partially completed Super upgrade can be resumed", async () => {
  const f = await mount({...pass, resumePlan:"super"});
  expect(buy("service")).toBeNull();
  expect(host.querySelector('[aria-current="true"]')?.getAttribute("data-ai-tier")).toBe("plus");
  expect(buy("super")?.getAttribute("aria-label")).toBe("Continue checkout · Super");
  expect(buy("super")?.classList.contains("ui-button-primary")).toBe(true);
  expect(buy("billing")?.classList.contains("ui-button-primary")).toBe(false);
  expect(buy("super")?.getAttribute("aria-describedby")).toBe("ai-price-super");
  for (const id of ["starter", "plus", "pro", "max", "ultra", "credits"]) expect(buy(id)).toBeNull();
  expect(f.openBilling).not.toHaveBeenCalled();
  await click("super");
  expect(f.openBilling).toHaveBeenCalledExactlyOnceWith("super", "en", free.billingScope);
});

it.each([["en", false], ["vi", true]] as const)("keeps only web servicing available while chat cannot verify access in %s", async (lang, compact) => {
  await loadLocale(lang);
  const f = await mount(paid, compact);
  f.status.mockRejectedValueOnce(Error("503 provisioning"));
  await act(async () => f.change());
  expect(host.textContent).not.toContain(paid.email);
  expect(f.openExternal).not.toHaveBeenCalled();
  expect(buy("billing")?.disabled).toBe(false);
  if (!compact) {
    for (const target of ["starter", "plus", "pro", "super", "max", "ultra", "credits"]) {
      expect(buy(target)?.disabled).toBe(true);
      await click(target);
    }
  }
  f.openExternal.mockResolvedValueOnce(true);
  await click("billing");
  expect(f.openExternal).toHaveBeenCalledExactlyOnceWith(
    "https://app.startupbot.ai/billing?lang=" + lang + "&view=invoices&entry=service");
  expect(f.openBilling).not.toHaveBeenCalled();
  f.status.mockResolvedValueOnce({...paid, billingScope:"fresh"});
  await act(async () => f.change());
  await click("billing");
  expect(f.openBilling).toHaveBeenCalledExactlyOnceWith("billing", lang, "fresh");
  expect(f.openExternal).toHaveBeenCalledOnce();
});

it("never reuses a failed service link on logout or after a browser error", async () => {
  const f = await mount(free);
  f.status.mockRejectedValueOnce(Error("503 review"));
  await act(async () => f.change());
  f.openExternal.mockRejectedValueOnce(Error("private details"));
  await click("billing");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not open");
  expect(host.textContent).not.toContain("private details");
  f.status.mockResolvedValueOnce({ready:false, requiresSignIn:true});
  await act(async () => f.change());
  expect(buy("billing")?.disabled).toBe(true);
  await click("billing");
  expect(f.openExternal).toHaveBeenCalledOnce();
  expect(f.openBilling).not.toHaveBeenCalled();
});

it.each([true, false])("hides tier switches during a pending change, monthly=%s", async monthly => {
  await mount({...paid, autoRenew:monthly, canPrepare:!monthly, allowedTiers:monthly?["plus"]:[]});
  expect(host.querySelectorAll("[data-ai-tier] button")).toHaveLength(monthly ? 1 : 0);
  expect(!!buy("plus")).toBe(monthly);
  expect(!!buy("credits")).toBe(monthly);
  expect(buy("super")).toBeNull();
  expect(buy("billing")?.disabled).toBe(false);
});

it.each([false, true])("offers only the verified recovery during a monthly change, reviewed=%s", async reviewed => {
  await mount({...paid, autoRenew:true, canPrepare:false, allowedTiers:reviewed?["starter"]:[]});
  expect(host.querySelectorAll("[data-ai-tier] button")).toHaveLength(reviewed ? 1 : 0);
  expect(!!buy("starter")).toBe(reviewed);
  expect(buy("plus")).toBeNull();
  expect(buy("credits")?.disabled).toBe(false);
  expect(buy("billing")?.disabled).toBe(false);
});
