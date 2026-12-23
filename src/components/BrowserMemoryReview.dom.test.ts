// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { loadLocale, t } from "@/lib/i18n";
import { BrowserMemoryReview } from "./BrowserMemoryReview";

it.each(["de", "fr", "vi"])("reviews, removes and restores only selected memory lines in %s", async locale => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const change = vi.fn();
  const original = "Keep\nKeep\n- 2020-01-01 · old · until 2020-01-02";
  const render = (text: string) => act(async () => {
    root.render(createElement(BrowserMemoryReview, { text, change, busy: false }));
  });
  try {
    expect(await loadLocale(locale)).toBe(locale);
    await render(original);
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain(t("memory.browser.choose"));
    expect(host.textContent).toContain(t("memory.browser.duplicate"));
    expect(host.textContent).toContain(t("memory.browser.expired"));
    expect(host.textContent).not.toContain("Remove selected lines");
    const apply = host.querySelector<HTMLButtonElement>("[data-apply-tidy]")!;
    expect(apply.disabled).toBe(true);
    await act(async () => host.querySelector("input")!.click());
    expect(apply.textContent).toContain(t("memory.browser.remove"));
    expect(change).not.toHaveBeenCalled();
    await act(async () => apply.click());
    const edited = original.slice(5);
    expect(change).toHaveBeenCalledWith(edited);
    await render(edited);
    const undo = host.querySelectorAll("button")[1]!;
    expect(undo.textContent).toBe(t("common.undo"));
    await act(async () => undo.click());
    expect(change).toHaveBeenLastCalledWith(original);
  } finally {
    await act(async () => root.unmount());
    await loadLocale("en");
  }
});
