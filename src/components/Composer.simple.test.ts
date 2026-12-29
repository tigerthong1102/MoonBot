// Modified for StartupBot.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Group } from "@/state/store";
import { setLocale } from "@/lib/i18n";
import { restoreComposerDraft } from "@/lib/drafts";
import { setCallMode } from "@/lib/call-mode";
import { userBubbleTone } from "@/lib/user-bubble-tone";
import { BOT_BUTTON, botButtonTone } from "@/lib/bot-button";

const fixture = vi.hoisted(() => ({
  advanced: false,
  admin: true,
  agentsMcp: true,
  dispatch: vi.fn(),
  call: null as Record<string, unknown> | null,
  groupCall: null as Record<string, unknown> | null,
  liveCall: null as unknown,
  config: undefined as unknown,
}));
const ENGINE = "claude-3f0c2b1e-9d1a-4c55-8a51-0a3a6f1e2b7c";
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, config: fixture.config ?? original.initialState.config, bots: [bot, peer], liveCall: fixture.liveCall, instances: [{
      instanceId: ENGINE, driverKind: "claudeAgent", displayName: "Claude", models: { options: [{ id: "fake" }] }, capabilities: { agentsMcp: fixture.agentsMcp },
    }] },
    dispatch: fixture.dispatch,
  }) };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/cloud-guest", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/cloud-guest")>(), useReactor: () => "user" }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => fixture.admin }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => fixture.advanced, setAdvancedMode: vi.fn() }));
vi.mock("./CallView", () => ({ CallButton: (props: Record<string, unknown>) => {
  fixture.call = props;
  return null;
} }));
vi.mock("./GroupCallView", () => ({ GroupCallButton: (props: Record<string, unknown>) => {
  fixture.groupCall = props;
  return null;
} }));

import { Composer } from "./Composer";

const bot: Bot = {
  id: "atlas", threadId: "atlas-thread", name: "Atlas", title: "", description: "",
  color: "purple", notifications: false, unread: false, busy: false, messages: [], approvalMode: "ask",
  modelSelection: { instanceId: ENGINE, model: "fake" },
};
const peer: Bot = { ...bot, id: "juniper", threadId: "juniper-thread", name: "Juniper", color: "teal" };
const room: Group = {
  id: "room", threadId: "room-thread", name: "Launch planning", memberIds: [bot.id, peer.id],
  defaultResponder: { kind: "member", botId: bot.id }, bulletin: "", unread: false,
  createdAt: 1, setupCompletedAt: 1, messages: [],
};

let root: Root;
let container: HTMLDivElement;
const render = (props: Parameters<typeof Composer>[0]) => flushSync(() => root.render(createElement(Composer, props)));
const plus = () => container.querySelector<HTMLElement>("[data-composer-plus]")?.closest("button") ?? null;
const menu = () => document.body.querySelector<HTMLElement>("[data-composer-menu]");
const popover = () => document.body.querySelector<HTMLElement>('[data-sidebar-popover-menu="anchored"]');
const item = (key: string) => document.body.querySelector<HTMLButtonElement>(`[data-menu-key="${key}"]`);
const click = (element: Element | null) => {
  if (!element) throw new Error("nothing to click");
  flushSync(() => (element as HTMLElement).click());
};
/** The bot's own button: its bubble's fill and ink, with the darker hover and press steps. */
function expectBotButton(button: HTMLElement | null, color: Bot["color"]) {
  const tone = botButtonTone(color);
  expect(button?.className.split(" ")).toContain(BOT_BUTTON);
  expect(button?.style.getPropertyValue("--bot-button")).toBe(tone.fill);
  expect(button?.style.getPropertyValue("--bot-button-ink")).toBe(tone.ink);
  expect(button?.style.getPropertyValue("--bot-button-hover")).toBe(tone.hover);
  expect(button?.style.getPropertyValue("--bot-button-pressed")).toBe(tone.pressed);
}
const sendButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Send message"]');

function openPlus() {
  click(plus());
  expect(menu()).not.toBeNull();
}

beforeEach(() => {
  vi.stubGlobal("fetch", async () => Response.json({}));
  fixture.advanced = false;
  fixture.admin = true;
  fixture.agentsMcp = true;
  fixture.liveCall = null;
  fixture.config = undefined;
  setCallMode("turns");
  fixture.call = null;
  fixture.groupCall = null;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  for (const id of [`bot:${bot.id}:${bot.threadId}`, `group:${room.id}:${room.threadId}`]) restoreComposerDraft(id, { text: "", attachments: [] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setLocale("en");
});

describe("the Simple composer in a bot chat", () => {
  it("is one pill: a round paperclip with three rows, the field, and one round button in the bot's tone", () => {
    render({ bot });
    expect(plus()?.getAttribute("aria-label")).toBe("Add");
    const pill = container.querySelector('[data-tour="composer"]')!.className.split(" ");
    expect(pill).toEqual(expect.arrayContaining(["rounded-[22px]", "bg-composer", "p-2", "ring-[0.5px]", "hover:ring-ink/[0.22]", "focus-within:ring-ink/[0.22]",
      "[transition:border-radius_300ms,box-shadow_150ms]"]));
    expect(pill.filter((name) => name.startsWith("shadow"))).toEqual(["shadow-(--shadow-composer)"]);
    expect(pill).toContain("composer-shell");
    expect(container.querySelector("[data-composer-row]")!.className).not.toContain("flex-wrap");
    expect(container.querySelector("[data-composer-actions]")!.className.split(" ")).toContain("gap-2");
    expect(container.querySelector("[data-composer-plus]")!.className.split(" ")).toEqual(expect.arrayContaining(["size-7", "bg-ink/[0.06]", "inset-ring-[0.5px]", "inset-ring-ink/[0.08]", "text-ink-tertiary"]));
    expect(container.querySelector('button[aria-label="Attach a file"]')).toBeNull();
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
    expect(container.querySelector("[data-approval-chip]")).toBeNull();
    const tone = userBubbleTone("purple");
    expect(fixture.call).toMatchObject({ bot: { id: "atlas" }, placement: "composer", fill: tone.background, ink: tone.ink });
    openPlus();
    expect([...menu()!.querySelectorAll("[data-menu-key]")].map((row) => row.getAttribute("data-menu-key"))).toEqual(["attach", "goal", "teach"]);
    expect([...menu()!.querySelectorAll("[data-menu-key]")].map((row) => row.textContent)).toEqual(["Attach files", "Work until done", "Teach a task"]);
    const row = menu()!.querySelector("[data-menu-key='attach']")!.className.split(" ");
    expect(row).toEqual(expect.arrayContaining(["h-8", "gap-2", "px-2", "rounded-md", "text-[14px]", "leading-5"]));
    expect(menu()!.className.split(" ")).toEqual(expect.arrayContaining([
      "popover-surface", "rounded-[12px]", "w-max", "min-w-[200px]", "max-w-[min(280px,88vw)]",
      "max-h-[min(60dvh,26rem)]", "overflow-y-auto",
    ]));
  });

  it("waits for the selected invoice and sends the verified lines with the current draft", async () => {
    const message = { id: "invoice", role: "bot", kind: "text", text: "[Totals](file:///work/invoices.csv)" } as Bot["messages"][number];
    const file = () => Response.json({ sha256: "f".repeat(64), text: "invoice,00123,19.95" });
    let finish!: (reply: Response) => void;
    let reads = 0;
    vi.stubGlobal("fetch", (url: string) => {
      if (!String(url).endsWith("/messages/invoice/file")) return Promise.resolve(Response.json({}));
      return ++reads === 1 ? new Promise<Response>(resolve => { finish = resolve; }) : Promise.resolve(file());
    });
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "Compare these totals", attachments: [] });
    render({ bot: { ...bot, messages: [message] } });
    click(container.querySelector("[data-attach-source-lines]"));
    expect(sendButton()?.disabled).toBe(true);
    click(sendButton());
    container.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "send" }));
    await act(async () => finish(file()));
    expect(sendButton()?.disabled).toBe(false);
    await act(async () => sendButton()?.click());
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "send", text: expect.stringContaining("invoice,00123,19.95") }));
    expect(reads).toBe(2);
  });

  it("has no place picker, and only marks a conversation an Advanced choice put somewhere other than its bot", () => {
    const onVm = { ...bot, computer: "vm" as const };
    const chat = (surface?: "cloud" | "vm", surfaceAuto?: true) => ({ ...onVm, tasks: [{ threadId: bot.threadId, title: "Chat", createdAt: 1, surface, surfaceAuto }] });
    render({ bot: chat() });
    expect(container.querySelector('[data-testid="place-chip"]')).toBeNull();
    expect(container.querySelector('[data-testid="place-mark"]')).toBeNull();
    openPlus();
    expect([...menu()!.querySelectorAll("[data-menu-key]")].map((row) => row.getAttribute("data-menu-key"))).toEqual(["attach", "goal", "teach"]);
    expect(document.body.textContent).not.toContain("Works on");

    for (const [shown, marked] of [[chat("cloud"), true], [chat("vm"), false], [chat("cloud", true), false]] as const) {
      flushSync(() => root.unmount());
      root = createRoot(container);
      render({ bot: shown });
      const mark = container.querySelector<HTMLElement>('[data-testid="place-mark"]');
      expect(Boolean(mark), JSON.stringify(shown.tasks)).toBe(marked);
      expect(container.querySelector('[data-testid="place-chip"]')).toBeNull();
      if (!mark) continue;
      expect(mark.getAttribute("aria-label")).toBe("Where this conversation works: Cloud desktop");
      expect(mark.closest("button")).toBeNull();
      expect(mark.querySelector("button, [role=menu], [tabindex]")).toBeNull();
    }
    expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "updateTask" }));
  });

  it("starts a /learn draft from Teach a task, ahead of anything already typed", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "how I file expenses", attachments: [] });
    render({ bot });
    openPlus();
    click(item("teach"));
    expect(container.querySelector("textarea")!.value).toBe("/learn how I file expenses");
  });

  it("opens the file picker straight from the paperclip when attaching is its only row", () => {
    fixture.config = { features: { skillAuthoring: false } };
    const picker = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    render({ group: { ...room, dm: true }, members: [bot, peer] });
    const attach = container.querySelector<HTMLButtonElement>('button[aria-label="Attach files"]')!;
    expect(attach.getAttribute("aria-haspopup")).toBeNull();
    click(attach);
    expect(picker).toHaveBeenCalledOnce();
    expect(menu()).toBeNull();
  });

  it("keeps the plain placeholder while the bot works and says what Send does in the bot's terms", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "and this", attachments: [] });
    render({ bot: { ...bot, busy: true } });
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Message Atlas");
    const send = container.querySelector<HTMLButtonElement>('button[aria-label="Sends when Atlas is done"]')!;
    expect(send.getAttribute("title")).toBe("Sends when Atlas is done");
  });

  it("rounds its corners in from 22 to 18 once the message takes a second line", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "one\ntwo", attachments: [] });
    render({ bot });
    const pill = container.querySelector('[data-tour="composer"]')!;
    expect(pill.hasAttribute("data-multiline")).toBe(true);
    expect(pill.className.split(" ")).toContain("rounded-[18px]");
  });

  it("sets the composer on plain canvas from its middle down, with no fade above it", () => {
    render({ bot });
    const backdrop = container.querySelector("[data-composer-backdrop]")!.className.split(" ");
    expect(backdrop).toEqual(expect.arrayContaining(["bg-app", "top-1/2", "-bottom-4", "-left-4", "-right-4"]));
    expect(backdrop).not.toContain("top-0");
    expect(backdrop.some((name) => /gradient|blur|^from-|^to-|^opacity/.test(name))).toBe(false);
  });

  it("attaches through the same file picker as the paperclip", () => {
    const picker = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    render({ bot });
    openPlus();
    click(item("attach"));
    expect(picker).toHaveBeenCalledOnce();
    expect(plus()?.getAttribute("aria-expanded")).toBe("false");
  });

  it("turns its round button into Send while there is text, in the bot's colour", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "hello", attachments: [] });
    render({ bot });
    const send = sendButton()!;
    expect(send.className.split(" ")).toContain("size-7");
    expectBotButton(send, "purple");
    expect(send.className).not.toMatch(/\bbg-accent\b|brightness/);
    expect(fixture.call).toBeNull();
    render({ bot: { ...bot, color: "yellow" } });
    expectBotButton(sendButton(), "yellow");
  });

  it("keeps Call beside Stop while the bot works, including while typing", () => {
    const busy = { ...bot, busy: true };
    render({ bot: busy });
    const slot = container.querySelector<HTMLButtonElement>('[data-composer-stop="slot"]')!;
    expect(slot.getAttribute("aria-label")).toBe("Stop this turn");
    expectBotButton(slot, "purple");
    expect(fixture.call).toMatchObject({ bot: { id: "atlas" }, placement: "composer" });
    click(slot);
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "interrupt", botId: "atlas", threadId: "atlas-thread" });

    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "and also this", attachments: [] });
    fixture.call = null;
    render({ bot: busy });
    expect(container.querySelector('[data-composer-stop="beside"]')).not.toBeNull();
    expect(container.querySelector('[data-composer-stop="slot"]')).toBeNull();
    expect(fixture.call).toMatchObject({ bot: { id: "atlas" }, placement: "composer" });
  });

  it("shows the approval level as a chip only while this conversation overrides the bot, in the panel's words", () => {
    render({ bot: { ...bot, approvalMode: "full" } });
    expect(container.querySelector("[data-approval-chip]")).toBeNull();
    const task = { threadId: bot.threadId, title: "New thread", createdAt: 1 };
    render({ bot: { ...bot, tasks: [{ ...task, approvalMode: "full" }] } });
    const chip = container.querySelector("[data-approval-chip]")!;
    expect(chip.getAttribute("data-approval-chip")).toBe("full");
    expect(chip.textContent).toBe("Full access");
    click(chip.closest("button"));
    const level = popover()!;
    expect(level.textContent).toContain("Ask for approval");
    expect(level.textContent).toContain("Command allowlist");
    expect(level.querySelector('[data-menu-key="approval:full"] .lucide-check')).not.toBeNull();
    click(level.querySelector('[data-menu-key="approval:ask"]'));
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "updateTask", botId: "atlas", threadId: "atlas-thread", patch: { approvalMode: "ask" } });
  });

  it("shows Work until done as a chip with a × only while it is on, and turns it off from there", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "", attachments: [], channelMode: "goal" });
    render({ bot });
    const chip = container.querySelector<HTMLButtonElement>("[data-goal-chip]")!;
    expect(chip.textContent).toBe("Work until done");
    expect(chip.querySelector(".lucide-x")).not.toBeNull();
    expect(chip.getAttribute("aria-label")).toBe("Turn off Work until done");
    expect(chip.hasAttribute("aria-pressed")).toBe(false);
    expect(chip.className.split(" ")).toEqual(expect.arrayContaining(["h-7", "gap-1", "px-2.5", "text-[13px]"]));
    click(chip);
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
  });
});

describe("the composer after Set me up", () => {
  it("asks for the job and shows a chip to stop it while the conversation waits, and neither once it does not", () => {
    render({ bot: { ...bot, tasks: [{ threadId: bot.threadId, title: "New thread", createdAt: 1, setupRequest: { at: 2 } }] } });
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Tell Atlas what you'd like help with");
    expect(container.querySelector("[data-setup-request]")?.textContent).toContain("Atlas is ready to be set up");
    expect(container.querySelector(`[aria-label="Stop setting up Atlas"]`)).not.toBeNull();
    render({ bot: { ...bot, tasks: [{ threadId: bot.threadId, title: "New thread", createdAt: 1 }] } });
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Message Atlas");
    expect(container.querySelector("[data-setup-request]")).toBeNull();
  });
});

describe("the Simple composer in a group chat", () => {
  it("offers Finish together in the tools menu and keeps its chip in view while it is on", () => {
    render({ group: room, members: [bot, peer] });
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Message Launch planning");
    expect(fixture.groupCall).toMatchObject({ group: { id: "room" }, placement: "composer", fill: "var(--color-accent)", ink: "var(--color-accent-ink)" });
    restoreComposerDraft(`group:${room.id}:${room.threadId}`, { text: "hello room", attachments: [] });
    render({ group: room, members: [bot, peer] });
    const send = sendButton()!;
    expect(send.className.split(" ")).not.toContain(BOT_BUTTON);
    expect(send.style.backgroundColor).toBe("var(--color-accent)");
    expect(send.style.color).toBe("var(--color-accent-ink)");
    restoreComposerDraft(`group:${room.id}:${room.threadId}`, { text: "", attachments: [] });
    render({ group: room, members: [bot, peer] });
    openPlus();
    expect([...menu()!.querySelectorAll("[data-menu-key]")].map((row) => row.getAttribute("data-menu-key"))).toEqual(["attach", "goal", "teach"]);
    click(item("goal"));
    const chip = container.querySelector("[data-goal-chip]");
    expect(chip?.getAttribute("aria-label")).toBe("Turn off Finish together");
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toContain("finish together");
    openPlus();
    expect(item("goal")!.querySelector(".lucide-check")).not.toBeNull();
    click(chip);
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
  });

  it("keeps the room's @ hint only when the room answers to mentions", () => {
    render({ group: { ...room, defaultResponder: { kind: "mentions" } }, members: [bot, peer] });
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Message Launch planning (@ to bring a bot in)");
  });
});

describe("the Simple composer beside Advanced", () => {
  it("keeps Advanced's footer and its quiet paperclip out of the pill, and the call button's own mode menu", () => {
    render({ bot });
    expect(container.querySelector("[data-composer-tools]")).toBeNull();
    expect(container.querySelector(".mention-editor")!.className.split(" ")).not.toContain("basis-full");
    expect(fixture.call?.modeMenu).toBe(true);
  });

  it("never stacks the field over its buttons, however long the message", () => {
    render({ bot });
    const field = container.querySelector("textarea")!;
    flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "a".repeat(25) + "\nb");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector(".mention-editor")!.className.split(" ")).not.toContain("basis-full");
    expect(container.querySelector("[data-composer-row]")!.className).not.toContain("flex-wrap");
  });
});

it.each([false, true])("keeps Call for a shared viewer without Stop permission (waiting for teammates: %s)", waiting => {
  fixture.admin = false;
  fixture.config = { team: true };
  const shared: Bot = { ...bot, tasks: [{ threadId: bot.threadId, title: "Shared", createdAt: 1, busy: !waiting, waitingForTeammates: waiting, askedBy: { id: "other-person", name: "Other person" } }] };
  restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "Follow-up from another viewer", attachments: [] });
  render({ bot: shared });
  expect(container.querySelector('[aria-label="Stop this turn"]')).toBeNull();
  expect(fixture.call).toMatchObject({ bot: { id: "atlas" }, placement: "composer" });
});

it("a My Cloud bot open in place has no call here, and a file dropped on it says where files go instead of uploading", async () => {
  const placed: Bot = { ...bot, id: "cloud:atlas", threadId: "cloud:atlas-thread" };
  restoreComposerDraft(`bot:${placed.id}:${placed.threadId}`, { text: "", attachments: [] });
  const uploads = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", uploads);
  render({ bot: placed });
  expect(fixture.call).toBeNull();
  const field = container.querySelector("textarea")!;
  const file = new File(["png"], "flat.png", { type: "image/png" });
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: { files: [file], items: [{ kind: "file", type: "image/png", getAsFile: () => file }], types: ["Files"], getData: () => "" } });
  flushSync(() => field.dispatchEvent(paste));
  await vi.waitFor(() => expect(container.textContent).toContain("To send files to a My Cloud bot, open it on My Cloud's page"));
  expect(uploads).not.toHaveBeenCalled();
});

it("a file picked for a My Cloud bot open in place says where files go and is never uploaded here", async () => {
  const placed: Bot = { ...bot, id: "cloud:atlas", threadId: "cloud:atlas-thread" };
  restoreComposerDraft(`bot:${placed.id}:${placed.threadId}`, { text: "", attachments: [] });
  const uploads = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", uploads);
  render({ bot: placed });
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["%PDF"], "lease.pdf", { type: "application/pdf" })] });
  flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  await vi.waitFor(() => expect(container.textContent).toContain("To send files to a My Cloud bot, open it on My Cloud's page"));
  expect(uploads).not.toHaveBeenCalled();
});

it("opens a simulated lunch shift directly from a Vietnamese command",async ()=>{
  vi.stubGlobal("ogb", { remoteClient: { active: false } });
  vi.stubGlobal("fetch", () => Response.json({}));
  restoreComposerDraft('bot:'+bot.id+':'+bot.threadId, { text:"Quản lý đơn hàng Zalo",attachments:[] });
  render({bot});click(sendButton());
  await vi.waitFor(()=>expect(document.querySelectorAll(".zo-row")).toHaveLength(100),{timeout:5000});
  expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "send" }));
  click(document.querySelector('[aria-labelledby="zalo-connect-title"] button'));
});

it.each(["desktop", "web"])("opens the full Apps catalog from the %s paperclip and keeps the draft", platform => {
  if (platform === "web") {
    vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
    setLocale("vi");
  } else vi.stubGlobal("ogb", { remoteClient: { active: false } });
  restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "For later", attachments: [] });
  render({ bot });
  expect(plus()?.querySelector(".lucide-paperclip")).toBeTruthy();
  openPlus();
  expect(item("attach")).toBeTruthy();
  expect(item("zalo")).toBeNull();
  if (platform === "web") {
    for (const key of ["image", "video", "dictation"]) expect(item(key)).toBeTruthy();
  }
  expect(item("apps")?.textContent).toBe(platform === "web" ? "Kết nối ứng dụng" : "Connect Apps");
  click(item("apps"));
  expect(fixture.dispatch).toHaveBeenCalledWith({ type: "togglePlugins", open: true, surface: "apps" });
  expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "send" }));
  expect(container.querySelector("textarea")?.value).toBe("For later");
  expect(plus()?.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector("#zalo-connect-title")).toBeNull();
});

it.each(["remote", "cloud", "team", "placed", "room"])("keeps personal app connections out of %s chat", context => {
  vi.stubGlobal("ogb", { remoteClient: { active: context === "remote" } });
  if (context === "cloud") fixture.config = { cloudHome: true };
  if (context === "team") fixture.config = { team: true };
  render(context === "room" ? { group: room, members: [bot, peer] } :
    { bot: context === "placed" ? { ...bot, id: "cloud:atlas", threadId: "cloud:atlas-thread" } : bot });
  openPlus();
  expect(item("attach")).toBeTruthy();
  expect(item("apps")).toBeNull();
  expect(item("zalo")).toBeNull();
});

it("opens the local Zalo dialog via a Vietnamese command without sending a model request", async () => {
  vi.stubGlobal("ogb", { remoteClient: { active: false } });
  const requests: string[] = [];
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    if (!String(path).startsWith("/api/zalo-official/")) return Response.json({});
    if (path === "/api/zalo-official/probe") return Response.json({ enabled: true, ownerDiscoveryPilot: true });
    const body = JSON.parse(String(init?.body || "{}"));
    requests.push(body.action);
    if (body.action === "list") return Response.json({ state: "list", items: [] });
    if (body.action === "begin") return Response.json({ state: "pending", id: "71ab96cd-b118-4055-9f3f-d8d1b66ee900",
      loginUrl: "https://zalo.me/s/fixture", expires: Date.now() + 90_000 });
    return Response.json({ state: "cancelled" });
  });
  restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "Hãy cài đặt StartupBot vào Zalo", attachments: [] });
  render({ bot });
  click(sendButton());
  await vi.waitFor(() => expect(document.querySelector("#zalo-connect-title")?.textContent).toBe("Connect Zalo"), { timeout: 5000 });
  expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "send" }));
  expect(container.querySelector("textarea")?.value).toBe("");
  const dialog = document.querySelector('[aria-labelledby="zalo-connect-title"]')!;
  expect(dialog.querySelector("[data-zalo-logo]")).not.toBeNull();
  await vi.waitFor(() => expect(dialog.querySelector<HTMLInputElement>("input[type=password]")?.disabled).toBe(false));
  expect(requests).toEqual(["list"]);
  click([...dialog.querySelectorAll("button")].find(b => b.textContent === "Show QR code")!);
  await vi.waitFor(() => expect(dialog.querySelector('svg:not([data-zalo-logo])')).not.toBeNull());
  expect(requests).toEqual(["list", "begin"]);
  click(document.querySelector('[aria-labelledby="zalo-connect-title"] button'));
  expect(document.querySelector("#zalo-connect-title")).toBeNull();
});
