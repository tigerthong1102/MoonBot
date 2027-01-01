// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";
import { ProviderSettings } from "./BrowserProviderSettings";

const state = vi.hoisted(() => {
  const modelSelection = { instanceId: "openai", model: "alpha" };
  const tasks = ["one", "two"].map(threadId => ({
    threadId, title: "Work " + threadId, followsBotModel: false, modelSelection,
  }));
  const bot = { id: "lead", name: "Lead", modelSelection, tasks, threadId: "one", switchingTo: "two" };
  const models = { default: "alpha", options: [{ id: "alpha", label: "Alpha" }, { id: "beta", label: "Beta" }] };
  return { bots: [bot, { ...bot, id: "peer", name: "Peer", switchingTo: "" }], selectedId: bot.id,
    instances: [{ instanceId: "openai", driverKind: "openai-compat", displayName: "OpenAI", models }] };
});
vi.mock("@/state/api", async load => ({ ...await load<object>(), api: vi.fn() }));
vi.mock("@/state/store-select", () => ({
  useStoreActions: () => ({ dispatch: vi.fn(), flushBotPatches: vi.fn() }),
  useStoreSelector: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock("./BrowserBilling", () => ({ BrowserBilling: () => null }));
vi.mock("./BrowserMedia", () => ({ BrowserMedia: () => null }));
vi.mock("./BrowserVoice", () => ({ BrowserVoiceSettings: () => null }));

it("offers no stale model edit while the visible conversation is loading", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () => act(async () => { root.render(createElement(ProviderSettings, {})); });
  try {
    await render();
    expect(host.textContent).toContain(t("botOverview.loading"));
    expect(host.textContent).not.toContain("Work one");
    expect(host.querySelector("[data-model-scope],[data-web-model],[data-model-save]")).toBeNull();
    expect([...host.querySelectorAll("[aria-label]")].some(e => e.getAttribute("aria-label") === t("usage.history.byBot"))).toBe(true);
    Object.assign(state.bots[0]!, { threadId: "two", switchingTo: "" });
    await render();
    expect(host.textContent).toContain("Work two");
    expect(host.textContent).not.toContain("Work one");
    expect(host.querySelector("[data-model-save]")).not.toBeNull();
    expect(api).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
