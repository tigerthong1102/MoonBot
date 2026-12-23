// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { loadLocale, t } from "@/lib/i18n";
import { api } from "@/state/api";
import { BrowserConnections } from "./BrowserConnections";

vi.mock("@/state/api", async (load) => ({ ...await load<object>(), api: vi.fn() }));

it.each(["de", "fr", "vi"])("distinguishes preview from consent to run in %s", async locale => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent === text)!;
  try {
    expect(await loadLocale(locale)).toBe(locale);
    await act(async () => root.render(createElement(BrowserConnections, {
      configured: true, initial: "gmail", accountButton: createRef<HTMLButtonElement>(),
      refresh: vi.fn(), name: () => "Gmail",
      status: { gmail: { connected: true, accounts: [{ id: "test", status: "ACTIVE" }] } },
    })));
    expect(host.textContent).toContain(t("keys.composio.browser.disclosure"));
    expect(host.textContent).not.toContain("Preview shares");
    const input = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Inbox");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(api).not.toHaveBeenCalled();
    vi.mocked(api).mockResolvedValueOnce({ ticket: "demo", operation: { tool: "LIST", arguments: {} } });
    await act(async () => button(t("apps.browser.preview")).click());
    expect(vi.mocked(api).mock.calls.map(c => c[0])).toEqual(["/api/connectors/plan"]);
    expect(host.textContent).toContain("LIST");
    vi.mocked(api).mockRejectedValueOnce(new Error());
    await act(async () => button(t("apps.browser.confirm")).click());
    expect(vi.mocked(api).mock.calls.map(c => c[0])).toEqual(["/api/connectors/plan", "/api/connectors/execute"]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("apps.browser.unconfirmed"));
  } finally {
    await act(async () => root.unmount());
    vi.mocked(api).mockReset();
    await loadLocale("en");
  }
});
