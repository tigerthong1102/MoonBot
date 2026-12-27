// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { loadLocale, setLocale, t } from "@/lib/i18n";
import { LocalMemory } from "./LocalMemory";

vi.mock("@/lib/local-memory", () => ({
  memoryOwner: async () => "test-owner",
  listMemory: async () => ({ items: [], used: 0, limit: 2e9 }),
}));

afterEach(() => { setLocale("en"); });

it("uses the active catalog for sources, accessible controls and privacy notices", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    expect(await loadLocale("fr")).toBe("fr");
    await act(async () => root.render(createElement(LocalMemory, { expanded: true })));
    expect(host.textContent).toContain("Mémoire");
    expect(host.textContent).toContain("Compétence");
    expect(host.textContent).toContain(t("localMemory.sharing"));
    const paste = [...host.querySelectorAll("button")].find(element => element.textContent === "Coller du texte");
    expect(paste).toBeDefined();
    await act(async () => paste!.click());
    expect(host.querySelector("textarea")?.getAttribute("aria-label")).toBe("Coller du texte");
    expect(t("localMemory.draft", { provider: "Test AI" })).toContain("Test AI reçoit");
    expect(t("localMemory.delete")).not.toContain("Export each source");
  } finally {
    await act(async () => root.unmount());
  }
});
