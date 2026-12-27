// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { activeLocale, loadLocale, setLocale, t } from "@/lib/i18n";
import { api } from "@/state/api";
import { TEXTING_TERMS } from "../../shared/imessage";
import { AGENTMAIL_CONSENT } from "../../shared/email";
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

it("binds start, pause and disconnect to the displayed mailbox without retrying a stale action", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const assignment = "a".repeat(64), address = "alerts=ops@example.test";
  const routine = { id: "review", name: "Inbox review", revision: "b".repeat(64) };
  const status = { allowed: true, sending: true, routines: [routine], address, assignment };
  vi.mocked(api).mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ ...status, active: routine.id, until: Date.now() + 60_000 })
    .mockResolvedValueOnce(status).mockRejectedValueOnce(new Error("stale mailbox"));
  const click = (label: string) => act(async () => {
    [...host.querySelectorAll("button")].find(button => button.textContent === label)!.click();
  });
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "alpha", name: "Alpha" } })));
    await act(async () => host.querySelector("button")!.click());
    await click(t("botAddress.watch", { name: routine.name }));
    await click(t("botAddress.pause"));
    await click(t("email.disconnect", { address }));
    expect(vi.mocked(api).mock.calls.slice(1).map(([, init]) => [init?.method, JSON.parse(String(init?.body))])).toEqual([
      ["PUT", { assignment, routine: routine.id, revision: routine.revision }],
      ["PUT", { assignment, routine: null }],
      ["DELETE", { assignment }],
    ]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("botAddress.failed"));
    expect(host.textContent).not.toContain(assignment);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["en", "vi"])("creates a hosted address only after confirming both disclosures in %s", async locale => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const oldLocale = activeLocale();
  await loadLocale(locale);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const status = { allowed: true, sending: true, routines: [], managed: { available: true, known: false, connected: false, domain: "mail.example.test" } };
  vi.mocked(api).mockImplementation(async (_path, init) => init?.method === "POST"
    ? { ok: true, value: { ...status, address: "hosted@mail.example.test", managed: { ...status.managed, connected: true, known: true } } } : status);
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "alpha", name: "Alpha" } })));
    await act(async () => host.querySelector("button")!.click());
    const boxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const create = [...host.querySelectorAll("button")].find(button => button.textContent.includes("mail.example.test"))!;
    expect(create.disabled).toBe(true);
    expect(host.querySelector('a[href="https://www.agentmail.to/pricing"]')).not.toBeNull();
    await act(async () => boxes[1]!.click());
    expect(create.disabled).toBe(true);
    await act(async () => boxes[0]!.click());
    expect(create.disabled).toBe(false);
    expect(vi.mocked(api).mock.calls.filter(([, init]) => init?.method === "POST")).toEqual([]);
    await act(async () => create.click());
    const post = vi.mocked(api).mock.calls.filter(([, init]) => init?.method === "POST");
    expect(post).toHaveLength(1);
    expect(post[0]?.[0]).toBe("/api/email/bot-address/alpha");
    expect(JSON.parse(String(post[0]?.[1]?.body))).toEqual({ provider: "agentmail", domain: "mail.example.test", accept: TEXTING_TERMS, consent: AGENTMAIL_CONSENT });
    expect(host.textContent).toContain("hosted@mail.example.test");
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "beta", name: "Beta" } })));
    expect(host.textContent).not.toContain("hosted@mail.example.test");
    await act(async () => host.querySelector("button")!.click());
    expect([...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].every(input => !input.checked)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    setLocale(oldLocale);
  }
});
