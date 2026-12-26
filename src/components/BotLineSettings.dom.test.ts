// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "@/state/api";
import { TEXTING_TERMS } from "../../shared/imessage";
import { LINE_CONSENT } from "../../shared/imessage-service";
import { BotLineSettings } from "./BotLineSettings";
vi.mock("@/state/api", async original => ({ ...await original<object>(), api: vi.fn() }));

it("never orders during render, defaults to shared and requires explicit approval for a paid line", async () => {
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
    const input = host.querySelector<HTMLInputElement>('input[dir="ltr"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "hello@example.test");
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
    expect(posted).toEqual([{ action: "pair", accept: TEXTING_TERMS, provider: LINE_CONSENT, peer: "hello@example.test",
      kind: "dedicated", purchase: true, fallback: false }]);
    expect(host.textContent).toContain("without another purchase");
  } finally { await act(async () => root.unmount()); }
});
