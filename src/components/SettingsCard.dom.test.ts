// Modified for StartupBot.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import type { Message } from "@/state/store";
import type { CompanionState } from "./PhoneSetupFlow";

const f = vi.hoisted(() => ({ here: true, state: null as object | null, act: null as unknown, messages: [] as Message[], forkPanel: undefined as object | undefined }));
vi.mock("@/lib/companion-bridge", () => ({ pageIsThisComputer: () => f.here }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { config: {}, forkPanel: f.forkPanel, bots: [{ id: "kiwi", threadId: "t-kiwi", messages: f.messages }] }, dispatch: () => {} }), api: async () => ({}) }));
vi.mock("./ServerPairingCard", async () => {
  const { createElement: h } = await import("react");
  return { ServerPairingCard: (props: { forComputer?: boolean }) => h("div", { "data-pairing-card": props.forComputer ? "computer" : "phone" }) };
});
vi.mock("./PhoneSetupFlow", () => ({
  companionBridge: () => ({}),
  companionAccountBridge: () => null,
  usePhoneSetupController: () => ({ state: f.state, busy: false, accountBusy: false, account: null, act: f.act, error: null }),
  PhoneSetupFlowView: () => null,
  companionAccountActionError: () => null,
  loadCompanionBridgeState: () => null,
  shouldHydrateCompanionEmail: () => false,
}));

const { RichMessageRow, richRowKind } = await import("./RichMessageRow");

const TEXT = "Let my other computers connect: this is turned on in StartupBot on the computer itself, in Settings → Devices, with the switch on the Private network row.";
const message = { id: "m1", role: "bot", kind: "text", text: TEXT, settingsCard: { id: "other-computers" } } as unknown as Message;
const off = { on: false, since: null };
const state = (tailscale: object = off, extra: Partial<CompanionState> = {}) => ({ enabled: false, keepAwake: false, port: 8810, devices: [], pairing: null, notices: [], routes: { wifi: off, relay: off, https: off, tailscale }, ...extra });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  f.here = true;
  f.messages = [];
  f.forkPanel = undefined;
  f.state = state();
  f.act = vi.fn(async () => null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function show(row: Message = message, history: Message[] = [row]) {
  f.messages = history;
  await act(async () => {
    root.render(createElement(RichMessageRow, { botId: "kiwi", botName: "Kiwi", threadId: "t-kiwi", message: row }));
  });
  if (row.settingsCard?.id === "other-computers" && f.here) {
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(host.querySelector('[data-route-row="tailscale-computers"] [role="switch"]')).not.toBeNull();
  }
  return host;
}
const rowOf = (within: ParentNode) => within.querySelector('[data-settings-block="computers"]');

describe("a settings card in chat", () => {
  it("puts cancel first and keeps both clear-message choices at the same minimum height", async () => {
    const chat = await show({ ...message, settingsCard: { id: "clear-messages", threadId: "t-kiwi" } });
    const buttons = Array.from(chat.querySelectorAll('[data-settings-card="clear-messages"] button'));
    expect(document.activeElement).toBe(buttons[0]);
    expect(buttons.map(b => b.textContent)).toEqual(["Cancel", "Delete messages"]);
    for (const b of buttons) expect(b.classList.contains("min-h-9")).toBe(true);
    expect(buttons[1].classList.contains("bg-danger")).toBe(true);
    expect(buttons[1].classList.contains("text-danger-ink")).toBe(true);
    expect(buttons[1].className).not.toContain("brightness-110");
  });

  it.each([
    ["kiwi", "side", false, true], ["mango", "side", false, false], ["kiwi", "other", false, false], ["kiwi", "side", true, false],
  ] as const)("focuses Cancel only for the live fork (%s, %s, superseded=%s)", async (ownerId, threadId, superseded, expected) => {
    const row: Message = { ...message, settingsCard: { id: "clear-messages", threadId: "side" } };
    f.forkPanel = { kind: "bot", ownerId, threadId, messages: superseded ? [row, { id: "new", role: "user" }] : [row] };
    await act(async () => root.render(createElement(RichMessageRow, { botId: "kiwi", botName: "Kiwi", threadId: "side", message: row })));
    const cancel = host.querySelector('[data-settings-card="clear-messages"] button');
    expect(cancel?.textContent).toBe("Cancel");
    expect(document.activeElement === cancel).toBe(expected);
  });

  it.each(["", "unfinished message"])("protects a pending draft when a clear-messages confirmation arrives (%s)", async draft => {
    const chat = document.createElement("main");
    chat.dataset.look = "chat";
    document.body.append(chat);
    const row = document.createElement("div");
    row.dataset.composerRow = "";
    const composer = document.createElement("textarea");
    composer.value = draft;
    row.append(composer);
    chat.append(host, row);
    try {
      composer.focus();
      await show({ ...message, settingsCard: { id: "clear-messages", threadId: "t-kiwi" } });
      expect(document.activeElement).toBe(draft ? composer : host.querySelector('[data-settings-card="clear-messages"] button'));
      expect(composer.value).toBe(draft);
    } finally {
      document.body.append(host);
      chat.remove();
    }
  });

  it.each(["reply", "confirmation"])("does not focus an older card superseded by a %s", async newer => {
    const old: Message = { ...message, settingsCard: { id: "clear-messages", threadId: "t-kiwi" } };
    const latest: Message = newer === "reply"
      ? { id: "user-2", at: 2, role: "user", kind: "text", text: "Keep this" }
      : { ...old, id: "clear-2" };
    await show(old, [old, latest]);
    expect(document.activeElement).toBe(document.body);
    if (newer === "confirmation") {
      await show(latest, [old, latest]);
      expect(document.activeElement).toBe(host.querySelector('[data-settings-card="clear-messages"] button'));
    }
  });

  it("is drawn as a card row, not as the bot's text", () => {
    expect(richRowKind(message)).toBe("widget");
  });

  it("draws Let my other computers connect as a Settings row, with its switch", async () => {
    const chat = await show();
    const inChat = rowOf(chat)!;
    expect(inChat).not.toBeNull();
    expect(chat.querySelector('[data-settings-card="other-computers"][data-settings-look="simple"]')).not.toBeNull();
    expect(chat.textContent).not.toContain(TEXT);
    expect(inChat.textContent).toContain("Let my other computers connect");
    expect(inChat.textContent).toContain("Needs Tailscale on both.");
    const toggle = inChat.querySelector<HTMLButtonElement>('[data-route-row="tailscale-computers"] [role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => toggle.click());
    expect(f.act).toHaveBeenCalledTimes(1);
  });

  it("shows the state the app has now when the row is drawn again later", async () => {
    f.state = state({ on: true, since: 1, name: "macmini.tail1234.ts.net", computers: true }, { tailnetShare: { on: true, origin: "http://macmini.tail1234.ts.net:8799", https: false, problem: null } });
    const chat = await show();
    expect(chat.querySelector('[data-route-row="tailscale-computers"] [role="switch"]')!.getAttribute("aria-checked")).toBe("true");
    expect(chat.querySelector('[data-pairing-card="computer"]')).not.toBeNull();
  });

  it("on a Cloud's page, a browser or another computer's window, says where it is set and draws no switch", async () => {
    f.here = false;
    const chat = await show();
    expect(chat.querySelector("[data-settings-card-elsewhere]")!.textContent).toBe("This is set on the computer itself: open StartupBot there, then Settings → Devices → Private network → Let my other computers connect.");
    expect(chat.querySelector('[role="switch"]')).toBeNull();
    expect(chat.querySelector("button")).toBeNull();
    expect(rowOf(chat)).toBeNull();
  });

  it("falls back to the row's own words for a card this version does not know", async () => {
    const chat = await show({ ...message, settingsCard: { id: "phone-pairing" } } as unknown as Message);
    expect(chat.textContent).toBe(TEXT);
    expect(chat.querySelector('[role="switch"]')).toBeNull();
  });
});
