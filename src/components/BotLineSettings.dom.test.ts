// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError } from "@/state/api";
import { TEXTING_TERMS } from "../../shared/imessage";
import { LINE_CONSENT } from "../../shared/imessage-service";
import { BotLineSettings } from "./BotLineSettings";
vi.mock("@/state/api", async original => ({ ...await original<object>(), api: vi.fn() }));
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.mocked(api).mockReset(); vi.unstubAllGlobals(); });

it.each(["hello@example.test", "+tag@example.test"])("never orders during render and requires explicit approval for a paid line with %s", async email => {
  const host = document.createElement("div"), root = createRoot(host);
  const posted: unknown[] = [];
  vi.mocked(api).mockImplementation(async (_, init) => {
    if (init?.body) {
      posted.push(JSON.parse(String(init.body)));
      return { configured: true, kind: "dedicated", order: "pending" };
    }
    return { configured: true, canOrder: true };
  });
  const click = async (node: HTMLElement) => act(async () => node.click());
  const checks = () => Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "x", name: "Mai", threadId: "y" } })));
    await click(host.querySelector("button")!);
    expect(posted).toHaveLength(0);
    expect(checks()[0]!.checked).toBe(false);
    await click(checks()[0]!);
    expect(host.querySelector('input[type="tel"]')).not.toBeNull();
    await click(Array.from(host.querySelectorAll("button")).find(b => b.textContent === "Use an Apple ID email instead")!);
    const input = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, email);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(checks()).toHaveLength(4);
    const order = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "Order one paid number")!;
    await click(checks()[1]!);
    await click(checks()[2]!);
    expect(order.disabled).toBe(true);
    expect(posted).toHaveLength(0);
    await click(checks()[3]!);
    expect(order.disabled).toBe(false);
    await click(order);
    expect(posted).toEqual([{ action: "pair", accept: TEXTING_TERMS, provider: LINE_CONSENT, peer: email,
      kind: "dedicated", purchase: true, fallback: false }]);
    expect(host.textContent).toContain("without another purchase");
  } finally { await act(async () => root.unmount()); }
});

it("uses the international number and clears approvals when switching sender identity", async () => {
  const host = document.createElement("div"), root = createRoot(host);
  const posted: unknown[] = [];
  vi.mocked(api).mockImplementation(async (_, init) => {
    if (init?.body) posted.push(JSON.parse(String(init.body)));
    return { configured: true, canOrder: false, kind: "dedicated" };
  });
  const click = async (node: HTMLElement) => act(async () => node.click());
  const checks = () => Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === text)!;
  async function phone() {
    await act(async () => {
      const input = host.querySelector<HTMLInputElement>('input[type="tel"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "+1 (202) 555-0155");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "x", name: "Casey", threadId: "y" } })));
    await click(host.querySelector("button")!);
    await phone();
    expect(host.textContent).toContain("+12025550155");
    for (const box of checks()) await click(box);
    await click(button("Use an Apple ID email instead"));
    expect(checks().every(c => !c.checked)).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe("");
    await click(button("Use a phone number instead"));
    await phone();
    for (const box of checks()) await click(box);
    await click(button("Get my bot’s number"));
    expect(posted).toEqual([{ action: "pair", accept: TEXTING_TERMS, provider: LINE_CONSENT, peer: "+12025550155",
      kind: "dedicated", purchase: false, fallback: true }]);
  } finally { await act(async () => root.unmount()); }
});

it.each(["accepted", "delivered"])("distinguishes the last Linq receipt %s without posting", async lastReply => {
  const host = document.createElement("div"), root = createRoot(host);
  vi.mocked(api).mockReset().mockResolvedValue({ configured: true, session: {
    peer: "owner@example.test", until: Date.now() + 60000, remaining: 19, model: "Local", provider: "Fixture", lastReply,
  } });
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "b", threadId: "t", name: "Test" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain(lastReply === "accepted" ? "Delivery unconfirmed" : "Linq confirmed delivery");
    expect(host.textContent).not.toContain(lastReply === "accepted" ? "Linq confirmed delivery" : "Delivery unconfirmed");
    expect(vi.mocked(api).mock.calls.every(([, init]) => !init?.body)).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it.each(["desktop_owner_required", "unavailable"])("explains a denied hosted session without disclosing identity or actions (%s)", async error => {
  const host = document.createElement("div"), root = createRoot(host);
  vi.mocked(api).mockReset().mockRejectedValue(new ApiError("Private diagnostic", 403, { error }));
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "bot", threadId: "t", name: "Test" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Only the bot owner");
    expect(host.textContent).toContain("select a bot you own");
    expect(host.textContent).not.toContain("Private diagnostic");
    expect(host.querySelectorAll("input, textarea, a, section button")).toHaveLength(0);
    expect(vi.mocked(api).mock.calls.every(([, init]) => !init?.body)).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it.each([401, 403])("clears the hosted pairing and consent after a rejected verification (%s)", async status => {
  const host = document.createElement("div"), root = createRoot(host);
  const posted: string[] = [];
  vi.mocked(api).mockReset().mockImplementation(async (_, init) => {
    if (init?.body) {
      posted.push(JSON.parse(String(init.body)).action);
      throw new ApiError("Private diagnostic", status, { error: "unavailable" });
    }
    return { configured: true, number: "+12025550101", kind: "shared",
      pairing: { peer: "owner@example.test", phrase: "SB-123456789", expires: Date.now() + 60000 } };
  });
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "b", threadId: "t", name: "Test" } })));
    await act(async () => host.querySelector("button")!.click());
    for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) await act(async () => box.click());
    const verify = [...host.querySelectorAll("button")].find(b => b.textContent === "Verify my message")!;
    await act(async () => verify.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(status === 401 ? "Sign in again" : "Only the bot owner");
    expect(host.textContent).not.toMatch(/Private diagnostic|owner@example|12025550101|SB-123456789/);
    expect(host.querySelector("section input, section button, section svg, section a")).toBeNull();
    expect(posted).toEqual(["verify"]);
  } finally { await act(async () => root.unmount()); }
});

it.each([
  ["awaiting_first_message", "Send & Receive"],
  ["not_linked", "Delivered in Messages"],
])("keeps an unverified assignment closed and shows recovery for %s", async (error, guidance) => {
  const host = document.createElement("div"), root = createRoot(host);
  const posted: string[] = [];
  vi.mocked(api).mockReset().mockImplementation(async (_, init) => {
    if (init?.body) {
      posted.push(JSON.parse(String(init.body)).action);
      throw new ApiError("Private diagnostic", 409, { error });
    }
    return { configured: true, number: "+12025550101", kind: "shared",
      pairing: { peer: "owner@example.test", phrase: "SB-123456789", expires: Date.now() + 60000 } };
  });
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "b", threadId: "t", name: "Test" } })));
    await act(async () => host.querySelector("button")!.click());
    for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) await act(async () => box.click());
    const verify = [...host.querySelectorAll("button")].find(b => b.textContent === "Verify my message")!;
    await act(async () => verify.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(guidance);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("without resending");
    expect(host.textContent).not.toContain("Private diagnostic");
    expect(host.textContent).not.toContain("Allow automatic replies");
    expect(posted).toEqual(["verify"]);
  } finally { await act(async () => root.unmount()); }
});

it.each([
  [409, "inventory", "No approved Linq number"],
  [502, "line_inventory_denied", "Linq denied access to the number list"],
] as const)("clears only a recovered polling failure and preserves the %s owner error", async (code, reason, notice) => {
  vi.useFakeTimers();
  const host = document.createElement("div"), root = createRoot(host);
  let fail = false;
  vi.mocked(api).mockReset().mockImplementation(async (_, init) => {
    if (init?.body) throw new ApiError("Private action", code, { error: reason });
    if (fail) throw new ApiError("Private connection", 503);
    return { configured: true, kind: "dedicated", canOrder: false };
  });
  async function tick() { await act(async () => { await vi.advanceTimersByTimeAsync(6000); }); }
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "bot", threadId: "t", name: "Test" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).not.toMatch(/Photon|Order one paid/);
    expect(host.querySelector("section a")?.getAttribute("href")).toMatch(/^https:\/\/dashboard\.linqapp\.com\//);
    fail = true;
    await tick();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("confirm the Linq connection");
    fail = false;
    await tick();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    const input = host.querySelector<HTMLInputElement>('input[type="tel"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "+12025550155");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const checks = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(checks).toHaveLength(3);
    const assign = [...host.querySelectorAll("button")].find(b => b.textContent === "Get my bot’s number")!;
    for (const box of checks) {
      expect(assign.disabled).toBe(true);
      await act(async () => box.click());
    }
    await act(async () => assign.click());
    await tick();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(notice);
    expect(host.textContent).not.toContain("Private");
    expect(vi.mocked(api).mock.calls.filter(([, init]) => init?.body)).toHaveLength(1);
  } finally { await act(async () => root.unmount()); vi.useRealTimers(); }
});

it.each(["recover", "stop", "denied", "truncated"])("keeps a private stop action after repeated offline status checks while collapsed (%s)", async mode => {
  vi.useFakeTimers();
  const host = document.createElement("div"), root = createRoot(host);
  const posted: string[] = [];
  let error = 0, active = true;
  vi.mocked(api).mockImplementation(async (_, init) => {
    if (init?.body) {
      posted.push(JSON.parse(String(init.body)).action);
      active = false;
      return { configured: true };
    }
    if (error === 200) return {};
    if (error) throw new ApiError("Private network detail", error);
    return { configured: true, session: active ? {
      peer: "owner@example.test", model: "Private model", provider: "Test", remaining: 9, until: Date.now() + 60000,
    } : undefined };
  });
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(6000); });
  const stop = () => [...host.querySelectorAll("button")].find(b => b.textContent === "Stop automatic replies");
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "bot", threadId: "t", name: "Test" } })));
    error = mode === "truncated" ? 200 : 503;
    await tick();
    await tick();
    const reads = vi.mocked(api).mock.calls.length;
    if (mode === "recover") error = 0;
    await tick();
    expect(vi.mocked(api).mock.calls.length).toBeGreaterThan(reads);
    await act(async () => host.querySelector("button")!.click());
    expect(stop()).toBeTruthy();
    if (mode === "recover") {
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.textContent).toContain("owner@example.test");
    } else {
      expect(host.textContent).not.toMatch(/owner@example|Private/);
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("confirm the Linq connection");
      if (mode === "stop") await act(async () => stop()!.click());
      else { error = 403; await tick(); expect(host.textContent).toContain("Only the bot owner"); }
      expect(stop()).toBeUndefined();
    }
    expect(posted).toEqual(mode === "stop" ? ["stop"] : []);
  } finally { await act(async () => root.unmount()); vi.useRealTimers(); }
});

it("shows operator setup for Linq without offering a Photon fallback", async () => {
  const host = document.createElement("div"), root = createRoot(host);
  vi.mocked(api).mockReset().mockResolvedValue({ configured: false });
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "bot", threadId: "t", name: "Test" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain("LINQ_API_KEY");
    expect(host.textContent).toContain("STARTUPBOT_LINQ_POOL");
    expect(host.textContent).not.toContain("Photon");
    expect(host.querySelector("section a")?.getAttribute("href")).toMatch(/^https:\/\/docs\.linqapp\.com\//);
    expect(host.querySelector("section input, section button")).toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it("shows the phone pairing QR alongside the full carrier phrase without submitting anything", async () => {
  const host = document.createElement("div"), root = createRoot(host);
  const phrase = "SB-123456789 ALLOW SMS";
  const post = vi.fn();
  vi.mocked(api).mockImplementation(async (_, init) => {
    if (init?.body) post();
    return { configured: true, kind: "dedicated", number: "+12025550101",
      pairing: { peer: "+12025550100", phrase, expires: Date.now() + 300_000 } };
  });
  try {
    await act(async () => root.render(createElement(BotLineSettings, { bot: { id: "x", name: "Mai", threadId: "y" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.querySelector("section strong")?.textContent).toBe(phrase);
    expect(host.querySelector('section svg[aria-label][width="190"]')).toBeTruthy();
    expect(host.textContent).toContain("RCS");
    expect(post).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});
