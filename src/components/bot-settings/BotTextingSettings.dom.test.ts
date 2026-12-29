// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TextingBotLinks } from "../settings/pages/TextingBotLinks";
import { BotTextingSettings } from "./BotTextingSettings";

const fixture = vi.hoisted(() => ({
  config: { cloudHome: false, team: false }, selectedId: "room:team", draft: false,
  bots: [
    { id: "a", name: "Ada", threadId: "ask" }, { id: "b", name: "Ben", threadId: "plan" },
    { id: "hidden", name: "Hidden", threadId: "secret", hidden: true },
  ],
  dispatch: vi.fn(),
}));
vi.mock("@/state/store-select", () => ({
  useStoreSelector: (select: (state: typeof fixture) => unknown) => select(fixture),
  useStoreDispatch: () => fixture.dispatch,
}));
vi.mock("./BotEditorContext", () => ({ useBotEditor: () => ({ draft: fixture.draft }) }));
vi.mock("../BotLineSettings", () => ({ BotLineSettings: ({ bot }: { bot: { id: string; threadId: string } }) => "phone:" + bot.id + "/" + bot.threadId }));
vi.mock("../BotAddressSettings", () => ({ BotAddressSettings: ({ bot }: { bot: { id: string } }) => "mail:" + bot.id }));

let host: HTMLElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fixture.dispatch.mockReset();
  fixture.selectedId = "room:team";
  fixture.config = { cloudHome: false, team: false };
  fixture.draft = false;
  vi.stubGlobal("ogb", { companion: {} });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("opens the chosen visible bot from a room without rendering phone or mailbox controls in Account", async () => {
  await act(async () => root.render(createElement(TextingBotLinks)));
  await act(async () => host.querySelector("button")!.click());
  const target = host.querySelector("button")!.getAttribute("aria-controls");
  expect(target).toBeTruthy();
  expect(host.querySelectorAll(`[id="${target}"]`)).toHaveLength(1);
  expect(host.textContent).not.toContain("Hidden");
  expect(host.textContent).not.toContain("phone:");
  expect(host.textContent).not.toContain("mail:");
  const links = [...host.querySelectorAll("button")];
  await act(async () => links.find(button => button.textContent === "Ben")!.click());
  expect(fixture.dispatch).toHaveBeenCalledWith({ type: "toggleSettings", open: true, section: "access", botId: "b" });
});

const show = (index = 1) => act(async () => root.render(createElement(BotTextingSettings, { bot: fixture.bots[index]! })));
it("uses the explicit bot panel identity and thread even when another bot is selected", async () => {
  fixture.selectedId = "a";
  await show();
  expect(host.textContent).toContain("phone:b/plan");
  expect(host.textContent).toContain("mail:b");
  expect(host.textContent).not.toContain("mail:a");
});

it("keeps dedicated controls off drafts, hidden bots, team, Cloud and paired pages", async () => {
  await show(2);
  expect(host.textContent).toBe("");
  fixture.draft = true;
  await show();
  expect(host.textContent).toBe("");
  fixture.draft = false;
  fixture.config.team = true;
  await show();
  expect(host.textContent).toBe("");
  fixture.config = { team: false, cloudHome: true };
  await show();
  expect(host.textContent).toBe("");
  fixture.config.cloudHome = false;
  vi.stubGlobal("ogb", { companion: {}, remoteClient: { active: true } });
  await show();
  expect(host.textContent).toBe("");
});
