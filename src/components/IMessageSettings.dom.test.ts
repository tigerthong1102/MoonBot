// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadLocale, setLocale, t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { IMessageLinkForm } from "./IMessageLinkForm";
import { IMessageSettings } from "./IMessageSettings";
vi.mock("@/state/api", async load => ({ ...await load<object>(), api: vi.fn() }));
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.mocked(api).mockReset(); vi.unstubAllGlobals(); });

it("shows the exact audience before an explicit start, then exposes a stop without fetching history again", async () => {
  const host = document.createElement("div"), root = createRoot(host);
  const posted: Record<string,string>[] = [];
  const address = "owner@example.test", destination = "bot@example.test";
  let active = false;
  vi.mocked(api).mockImplementation(async (_, init) => {
    const data = init?.body && JSON.parse(String(init.body));
    if (data) posted.push(data);
    if (data?.action === "review") return { chats: [{ key: "group", members: [address, "other@example.test"],
      name: "Weekend", group: true, at: Date.now() }], offer: { token: "fixture", model: "model", provider: "Provider" } };
    if (data?.action === "history") return { lines: [{ from: address, text: "lunch", at: Date.now() }] };
    if (data?.action === "start") active = true;
    if (data?.action === "stop") active = false;
    return { links: [{ address, destination }], session: active ? { key: "group", members: [address, "other@example.test"], remaining: 20, until: Date.now() + 1000 } : undefined };
  });
  const click = async (name: string) => act(async () => {
    const button = [...host.querySelectorAll("button")].find(b => b.textContent?.includes(name));
    expect(button, name).toBeDefined();
    button!.click();
  });
  try {
    await act(async () => root.render(createElement(IMessageSettings, { bot: { id: "bot", threadId: "thread", name: "Mai" } })));
    expect(posted).toHaveLength(0);
    await click("iMessage");
    expect(posted).toHaveLength(0);
    expect([...host.querySelectorAll("button")].find(b => b.textContent?.includes("Show recent chats"))?.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await click("Show recent chats");
    expect(posted[0]).toEqual({ action: "review", accept: "texting-v4" });
    await click("Weekend");
    expect(host.textContent).toContain("other@example.test");
    expect(host.textContent).toContain("@StartupBot");
    expect(host.textContent).toContain("Provider / model");
    expect(host.textContent).toContain("lunch");
    expect(posted.map(p => p.action)).toEqual(["review","history"]);
    expect(host.textContent).toContain("STOP");
    expect([...host.querySelectorAll("button")].find(b => b.textContent?.includes("Review automatic replies"))?.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await click("Review automatic replies");
    expect(posted.at(-1)).toEqual({ action: "start", key: "group", consent: true, token: "fixture", groupConsent: true });
    expect(host.textContent).not.toContain("lunch");
    expect(host.textContent).toContain("other@example.test");
    await click("Stop automatic replies");
    expect(posted.at(-1)).toEqual({ action: "stop" });
  } finally { await act(async () => root.unmount()); }
});

it.each([["vi", "+84", "0912345678", "+84912345678"], ["en", "+39", "0212345678", "+390212345678"]])(
  "requires consent in %s for the exact address and links to the texting terms before either code flow", async (lang, country, local, address) => {
    await loadLocale(lang);
    const host = document.createElement("div"), root = createRoot(host);
    const posted: Record<string, unknown>[] = [];
    const destination = "bot@example.test";
    vi.mocked(api).mockImplementation(async (_, init) => {
      const data = JSON.parse(String(init?.body));
      posted.push(data);
      if (data.action === "link") return { id: "challenge", address: data.address, destination, expires: Date.now() + 300_000,
        ...(data.sendCode ? {} : { code: "SB-123456789" }) };
      return { links: [{ address, destination }] };
    });
    const button = (name: string) => [...host.querySelectorAll("button")].find(b => b.textContent === name)!;
    const fill = async (field: HTMLInputElement, text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const consent = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    function Form() {
      const [accepted, onAccept] = useState(false);
      return createElement(IMessageLinkForm, { path: "/fixture", links: [], onUpdate: vi.fn(), accepted, onAccept });
    }
    try {
      await act(async () => root.render(createElement(Form)));
      expect(host.textContent).toContain("START");
      expect([...host.querySelectorAll("a")].map(a => a.href)).toEqual([
        "https://startupbot.ai/" + lang + "/terms/#texting", "https://startupbot.ai/" + lang + "/privacy/#texting",
      ]);
      const inputs = host.querySelectorAll<HTMLInputElement>("input");
      await fill(inputs[0]!, destination);
      const picker = host.querySelector<HTMLSelectElement>("select")!;
      if (lang === "vi") expect(picker.value).toBe("VN");
      else await act(async () => { picker.value = "IT"; picker.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(picker.options[picker.selectedIndex]?.textContent).toContain(country);
      await fill(host.querySelector<HTMLInputElement>('input[type="tel"]')!, local);
      expect(host.textContent).toContain(address);
      expect(button(t("imessage.sendCode")).disabled).toBe(true);
      expect(button(t("imessage.qr")).disabled).toBe(true);
      expect(posted).toHaveLength(0);
      await act(async () => consent().click());
      await act(async () => button(t("imessage.sendCode")).click());
      expect(posted[0]).toEqual({ action: "link", accept: "texting-v4", address, destination, sendCode: true });
      expect(host.textContent).toContain(address);
      expect(host.textContent).not.toContain("SB-");
      expect(button(t("imessage.verify")).disabled).toBe(true);
      await fill(host.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, "123456789");
      await act(async () => button(t("imessage.verify")).click());
      expect(posted[1]).toEqual({ action: "verify", id: "challenge", code: "SB-123456789" });
      await act(async () => button(t("imessage.useEmail")).click());
      expect(consent().checked).toBe(false);
      await fill(host.querySelector<HTMLInputElement>('input[type="email"]')!, "+tag@example.test");
      await act(async () => consent().click());
      await act(async () => button(t("imessage.qr")).click());
      expect(posted[2]).toEqual({ action: "link", accept: "texting-v4", address: "+tag@example.test", destination, sendCode: false });
      expect(host.querySelector("svg")).not.toBeNull();
      expect(host.textContent).toContain("SB-123456789");
      await act(async () => button(t("imessage.verify")).click());
      expect(posted[3]).toEqual({ action: "verify", id: "challenge" });
    } finally { await act(async () => root.unmount()); setLocale("en"); }
  });

it.each(["desktop_owner_required", "unavailable"])("explains an owner restriction without exposing controls for %s", async error => {
  const host = document.createElement("div"), root = createRoot(host);
  vi.mocked(api).mockReset().mockRejectedValue(new ApiError("Private diagnostic", 403, { error }));
  try {
    await act(async () => root.render(createElement(IMessageSettings, { bot: { id: "bot", threadId: "thread", name: "Test" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.querySelector('[role="status"]')?.textContent).toBe(t("imessage.ownerOnly"));
    expect(host.textContent).toContain("Only the bot owner");
    expect(host.textContent).toContain("select a bot you own");
    expect(host.textContent).not.toContain(t("imessage.error"));
    expect(host.textContent).not.toContain("Private diagnostic");
    expect(host.querySelectorAll("input, textarea, a")).toHaveLength(0);
    expect(vi.mocked(api).mock.calls.every(([, init]) => !init?.body)).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it("clears linked addresses and consent when an owner loses access during review", async () => {
  const host = document.createElement("div"), root = createRoot(host);
  vi.mocked(api).mockReset().mockImplementation(async (_, init) => {
    if (init?.body) throw new ApiError("Forbidden", 403, { error: "unavailable" });
    return { links: [{ address: "person@example.test", destination: "bot@example.test" }] };
  });
  try {
    await act(async () => root.render(createElement(IMessageSettings, { bot: { id: "bot", threadId: "thread", name: "Test" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain("person@example.test");
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    const review = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("Show recent chats"));
    await act(async () => review!.click());
    expect(host.textContent).toContain(t("imessage.ownerOnly"));
    expect(host.textContent).not.toContain("person@example.test");
    expect(host.querySelector("input")).toBeNull();
    expect(vi.mocked(api).mock.calls.filter(([, init]) => init?.body)).toHaveLength(1);
  } finally { await act(async () => root.unmount()); }
});

it("checks Messages access only on request and never fetches conversations in the probe", async () => {
  const host = document.createElement("div"), root = createRoot(host);
  const actions: unknown[] = [];
  vi.mocked(api).mockReset().mockImplementation(async (_, init) => {
    if (!init?.body) return { links: [] };
    actions.push(JSON.parse(String(init.body)));
    return { access: actions.length === 1 ? "unavailable" : "ready" };
  });
  try {
    await act(async () => root.render(createElement(IMessageSettings, { bot: { id: "bot", threadId: "thread", name: "Test" } })));
    await act(async () => host.querySelector("button")!.click());
    const inspect = [...host.querySelectorAll("button")].find(b => b.textContent === "Check Messages access")!;
    expect(actions).toEqual([]);
    await act(async () => inspect.click());
    expect(host.textContent).toContain(t("imessage.access"));
    await act(async () => inspect.click());
    expect(host.textContent).toContain(t("imessage.accessReady"));
    expect(host.textContent).not.toContain(t("imessage.access"));
    expect(actions).toEqual([{ action: "sms-access" }, { action: "sms-access" }]);
  } finally { await act(async () => root.unmount()); }
});

it("requires desktop terms and an explicit confirmation for first contact and clears the draft on cancellation", async () => {
  await loadLocale("en");
  const host = document.createElement("div"), root = createRoot(host);
  const posted: unknown[] = [];
  vi.mocked(api).mockImplementation(async (_, init) => {
    if (!init?.body) return {};
    posted.push(JSON.parse(String(init.body)));
    return { result: "cancelled" };
  });
  const fill = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  try {
    await act(async () => root.render(createElement(IMessageSettings, { bot: { id: "bot", threadId: "thread", name: "Mai" } })));
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent?.includes("iMessage"))!.click());
    expect(host.querySelector("details fieldset")).toBeNull();
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    const form = host.querySelector("details fieldset")!;
    const inputs = form.querySelectorAll("input");
    const button = form.querySelector("button")!;
    expect(button.disabled).toBe(true);
    await fill(inputs[0]!, "+12025550100");
    await fill(inputs[1]!, "+12025550101");
    await fill(form.querySelector("textarea")!, "Hello");
    expect(posted).toHaveLength(0);
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(posted).toEqual([{ action: "first", consent: true, accept: "texting-v4", from: "+12025550100", to: "+12025550101", text: "Hello" }]);
    expect(host.textContent).toContain("No message was sent");
    expect(host.querySelector("details textarea")).toHaveProperty("value", "");
  } finally { await act(async () => root.unmount()); }
});
