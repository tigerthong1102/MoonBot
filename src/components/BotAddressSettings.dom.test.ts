// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { activeLocale, loadLocale, setLocale } from "@/lib/i18n";
import { api } from "@/state/api";
import { TEXTING_TERMS } from "../../shared/imessage";
import { BotAddressSettings } from "./BotAddressSettings";

vi.mock("@/state/api", async load => ({ ...await load<object>(), api: vi.fn() }));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

it.each(["en", "vi"])("requires separate mailbox consent and links the %s policy before posting credentials", async locale => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const oldLocale = activeLocale();
  await loadLocale(locale);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const address = "bot@example.test";
  const status = { allowed: true, sending: true, routines: [] };
  vi.mocked(api).mockImplementation(async (_path, init) => init?.method === "POST" ? { ok: true, value: { ...status, address } } : status);
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "b1", name: "Mai" } })));
    await act(async () => host.querySelector("button")!.click());
    const fieldset = host.querySelector("fieldset")!;
    expect(fieldset.disabled).toBe(true);
    expect([...host.querySelectorAll("a")].map(a => a.href)).toEqual([
      "https://startupbot.ai/" + locale + "/terms/#texting", "https://startupbot.ai/" + locale + "/privacy/#texting",
    ]);
    expect(vi.mocked(api).mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(fieldset.disabled).toBe(false);
    for (const [type, value] of [["email", address], ["password", "synthetic-credential"]]) {
      const field = fieldset.querySelector<HTMLInputElement>('input[type="' + type + '"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await act(async () => { fieldset.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    const post = vi.mocked(api).mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[0]).toBe("/api/email/bot-address/b1");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ address, password: "synthetic-credential", accept: TEXTING_TERMS });
    expect(host.textContent).toContain(address);
    expect(host.querySelector('input[type="password"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    setLocale(oldLocale);
  }
});
