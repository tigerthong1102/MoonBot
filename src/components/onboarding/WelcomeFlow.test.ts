// Modified for StartupBot.
// @vitest-environment happy-dom
// The first run: straight into MausBot's chat, unless no AI works yet, when one screen asks for one first. What it saves,
// where it lands, and that someone new gets no What's new.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { introStaged, stageIntro } from "@/lib/default-bot";
import { loadLocale, setLocale } from "@/lib/i18n";
import { WHATS_NEW_COVERS, WHATS_NEW_NOTICE } from "@/lib/notices";
import { EMPTY_ONBOARDING, MET_CHIEF_HINT, WELCOME_VERSION } from "@/lib/onboarding";
import type { InstanceInfo } from "@/state/store";

const f = vi.hoisted(() => ({ state: {} as Record<string, unknown>, dispatch: vi.fn(), api: vi.fn(), onDone: vi.fn(), track: vi.fn(),
  checks: [] as string[], usageData: vi.fn() }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: f.state, dispatch: f.dispatch }), api: f.api }));
vi.mock("@/state/api", () => ({ api: f.api }));
vi.mock("@/lib/analytics", () => ({ track: f.track, setEmailGateDone: vi.fn(), emailGateDone: () => false, setAnalyticsEnabled: f.usageData }));
vi.mock("@/components/Avatar", () => ({ BotAvatar: () => null, MausAvatar: () => null }));
vi.mock("@/components/EngineSetup", async (original) => {
  const { createElement: h } = await import("react");
  return { ...(await original<typeof import("@/components/EngineSetup")>()),
    EngineSetup: ({ instance }: { instance: InstanceInfo }) => h("div", { "data-engine-setup": instance.instanceId }) };
});
vi.mock("@/lib/default-bot", async (original) => ({ ...(await original<typeof import("@/lib/default-bot")>()), useViewerEmail: () => null }));
const { WelcomeFlow } = await import("./WelcomeFlow");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const claude = (ready: boolean, aiTest?: InstanceInfo["aiTest"]): InstanceInfo => ({
  instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude", install: { docsUrl: "https://example.test" },
  snapshot: { state: ready ? "available" : "unavailable", authenticated: ready }, models: { default: "m", options: [] }, ...(aiTest ? { aiTest } : {}),
});
const freeOpenCode: InstanceInfo = {
  instanceId: "opencodeGo", driverKind: "opencodeGo", displayName: "OpenCode", install: { docsUrl: "https://example.test" },
  snapshot: { state: "available", authenticated: true, freeFallback: true }, models: { default: "opencode/big-pickle", options: [] }, aiTest: "passed",
};
const notInstalledOpenCode = { ...freeOpenCode, snapshot: { state: "unavailable" }, aiTest: undefined,
  install: { docsUrl: "https://example.test", server: { standalone: { version: "1", downloadBytes: 1 } } } } as InstanceInfo;
const signIn = (): InstanceInfo => ({ ...claude(false), snapshot: { state: "available", authenticated: false }, authentication: { method: "paste-code" } } as InstanceInfo);
const maus = { id: "maus", threadId: "t", name: "Ken", title: "", description: "", notifications: true, color: "chrome", unread: false,
  modelSelection: { instanceId: "claude", model: "m" }, messages: [], defaultBot: {}, chiefOfStaff: true };
const whatsNew = [WHATS_NEW_NOTICE, ...WHATS_NEW_COVERS];

let host: HTMLDivElement, root: Root;
const text = () => host.textContent ?? "";
const button = (label: string) => [...host.querySelectorAll("button")].find((node) => node.getAttribute("aria-label") === label || node.textContent === label);
const press = async (label: string) => { await act(async () => { button(label)!.click(); }); };
const key = async (name: string) => {
  const screen = host.querySelector<HTMLElement>("[data-welcome]")!;
  await act(async () => { screen.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })); });
};
const show = async (extra: Record<string, unknown> = {}) => {
  await act(async () => { root.render(createElement(WelcomeFlow, { onDone: f.onDone, ...extra })); });
};
const saved = () => f.api.mock.calls.filter(([path, init]) => path === "/api/config" && init?.method === "PUT").map(([, init]) => JSON.parse(init.body));
const completed = () => f.track.mock.calls.filter(([event]) => event === "onboarding_completed").map(([, props]) => props);

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  f.dispatch.mockReset();
  f.onDone.mockReset();
  f.track.mockReset();
  f.api.mockReset();
  f.usageData.mockReset();
  f.checks = [];
  f.api.mockImplementation(async (path: string, init?: { body?: string }) => {
    if (path.endsWith("/check")) { f.checks.push(path); return { ok: true }; }
    return path === "/api/instances" ? { instances: f.state.instances } : JSON.parse(init?.body ?? "{}");
  });
  f.state = { instances: [claude(true)], config: { onboarding: EMPTY_ONBOARDING, profile: { name: "" } }, bots: [maus], groups: [], hydrated: true, cloudAdd: null };
  stageIntro(null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("a new install with an AI working", () => {
  it("lands straight in MausBot's chat: no screens, no test message, the greeting arriving part by part", async () => {
    await show();
    for (const gone of ["Meet MausBot", "Next", "Introducing your Chief of Staff", "Create Chief of Staff", "Hand off any task"]) expect(text()).not.toContain(gone);
    expect(host.querySelector("h1, [role=dialog], [data-demo-composer]")).toBeNull();
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith("maus");
    expect(f.dispatch).toHaveBeenCalledWith({ type: "updateBot", botId: "maus", patch: { welcomed: true } });
    expect(introStaged("maus"), "its first messages arrive one at a time").toBe(true);
    expect(f.checks, "nothing is sent to the AI").toEqual([]);
    expect(completed()).toEqual([{ reason: "completed", at: "chat", replay: false }]);
    await act(async () => {});
    expect(saved()).toEqual([{ onboarding: expect.objectContaining({ version: WELCOME_VERSION, hintsSeen: [MET_CHIEF_HINT, ...whatsNew] }) }]);
  });

  it("makes MausBot the Chief where there is none, and puts it back in the sidebar", async () => {
    f.state = { ...f.state, bots: [{ ...maus, chiefOfStaff: false, sidebarHidden: true }] };
    await show();
    expect(f.dispatch).toHaveBeenCalledWith({ type: "updateBot", botId: "maus", patch: { welcomed: true, sidebarHidden: false, chiefOfStaff: true } });
  });

  it("waits for the bots, the AIs and who is signed in before it decides anything", async () => {
    f.state = { ...f.state, hydrated: false };
    await show();
    f.state = { ...f.state, hydrated: true, instances: [] };
    await show();
    expect(f.onDone).not.toHaveBeenCalled();
    expect(host.querySelector("[data-welcome]")?.getAttribute("data-welcome"), "an empty cover while it waits").toBe("waiting");
    f.state = { ...f.state, instances: [claude(true)] };
    await show();
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith("maus");
  });

  it("opens the chat that is there where StartupBot met the person already, another bot is the Chief, or there is no StartupBot", async () => {
    for (const bots of [[{ ...maus, welcomed: true }], [{ ...maus, chiefOfStaff: false }, { ...maus, id: "research", defaultBot: undefined, chiefOfStaff: true }], []]) {
      f.onDone.mockReset();
      f.dispatch.mockReset();
      f.state = { ...f.state, bots };
      await act(async () => root.unmount());
      root = createRoot(host);
      await show();
      expect(f.onDone).toHaveBeenCalledExactlyOnceWith(null);
      expect(f.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "updateBot" }));
    }
  });
});

describe("What's new", () => {
  it("counts as seen for someone new, here, in this browser and on this desktop: the first reply is theirs", async () => {
    const seen = vi.fn(async (_id: string) => {});
    vi.stubGlobal("ogb", { remoteClient: { active: false }, desktopNotices: { seen } });
    await show();
    await act(async () => {});
    expect(saved()[0].onboarding.hintsSeen).toEqual([MET_CHIEF_HINT, ...whatsNew]);
    expect(whatsNew.map((id) => localStorage.getItem(id))).toEqual(whatsNew.map(() => "1"));
    expect(seen.mock.calls.map(([id]) => id)).toEqual(whatsNew);
  });

  it("stays for someone who used an earlier version: a welcome finished before, or a reply had already", async () => {
    f.state = { ...f.state, config: { onboarding: { ...EMPTY_ONBOARDING, completedAt: "2026-09-01T00:00:00.000Z", version: WELCOME_VERSION - 1 } } };
    await show();
    await act(async () => {});
    expect(saved()[0].onboarding.hintsSeen).toEqual([MET_CHIEF_HINT]);
    expect(localStorage.getItem(WHATS_NEW_NOTICE)).toBeNull();

    f.api.mockClear();
    f.state = { ...f.state, config: { onboarding: EMPTY_ONBOARDING }, bots: [{ ...maus, tasks: [{ threadId: "t", title: "", createdAt: 1, usage: { turns: 2 } }] }] };
    await act(async () => root.unmount());
    root = createRoot(host);
    await show();
    await act(async () => {});
    expect(saved()[0].onboarding.hintsSeen).toEqual([MET_CHIEF_HINT]);
    expect(localStorage.getItem(WHATS_NEW_NOTICE)).toBeNull();
  });
});

describe("the usage-data box", () => {
  const box = () => host.querySelector<HTMLInputElement>("[data-welcome-usage-data]");
  const privacy = () => saved().filter((patch) => patch.privacy).map((patch) => patch.privacy);

  it("starts unticked, links to the privacy docs, and sends an explicit opt-in to the server", async () => {
    f.state = { ...f.state, instances: [signIn()] };
    await show();
    expect(box()?.checked).toBe(false);
    await act(async () => { box()!.click(); });
    expect(box()?.checked).toBe(true);
    expect(box()!.closest("label")!.querySelector("a")?.getAttribute("href")).toBe("https://github.com/tigerthong1102/MoonBot/blob/main/docs/analytics.md");
    await press("Set up later");
    expect(f.usageData).toHaveBeenCalledExactlyOnceWith(true);
    expect(privacy()).toEqual([{ usageData: true }]);
  });

  it("unticked, keeps it off, here and on the server", async () => {
    f.state = { ...f.state, instances: [signIn()] };
    await show();
    expect(box()?.checked).toBe(false);
    await press("Set up later");
    expect(f.usageData).toHaveBeenCalledExactlyOnceWith(false);
    expect(privacy()).toEqual([{ usageData: false }]);
  });

  it("starts unticked where usage data was turned off before, so showing the welcome again never turns it back on", async () => {
    await (await import("@/lib/usage-data")).setLocalUsageChoice(false);
    f.state = { ...f.state, instances: [signIn()] };
    await show();
    expect(box()?.checked).toBe(false);
    await press("Set up later");
    expect(f.usageData).toHaveBeenCalledExactlyOnceWith(false);
    await (await import("@/lib/usage-data")).setLocalUsageChoice(true);
  });

  it("is not shown when no screen is: the choice kept stands", async () => {
    await (await import("@/lib/usage-data")).setLocalUsageChoice(false);
    await show();
    expect(box()).toBeNull();
    expect(localStorage.getItem("omb-analytics-opt-out")).toBe("1");
    expect(privacy()).toEqual([]);
    await (await import("@/lib/usage-data")).setLocalUsageChoice(true);
  });
});

describe("with no AI working yet", () => {
  it("shows one screen with the sign-ins and nothing that looks like it works but doesn't", async () => {
    f.state = { ...f.state, instances: [signIn()] };
    await show();
    expect(host.querySelector("h1")?.textContent).toBe("StartupBot");
    expect(text()).toContain("Build Your AI Team");
    expect(text()).toContain("Connect an AI to start.");
    expect(host.querySelector("[data-demo-composer]")).toBeNull();
    expect(button("Next")).toBeUndefined();
    expect(button("Sign in with Claude")).toBeDefined();
    expect(host.querySelector('[data-welcome=meet] [data-primary]:not([data-sign-in]):not([disabled])')).toBeNull();
    expect(button("See more")).toBeDefined();
    expect(host.querySelector("[data-engine-setup]"), "no setup card on the screen itself").toBeNull();
    expect(f.onDone).not.toHaveBeenCalled();
    expect(f.track).toHaveBeenCalledWith("onboarding_step", { step: "meet", replay: false });
  });

  it("Set up later lands in MausBot's chat as well", async () => {
    f.state = { ...f.state, instances: [signIn()] };
    await show();
    await press("Set up later");
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith("maus");
    expect(introStaged("maus")).toBe(true);
    expect(completed()).toEqual([{ reason: "skipped", at: "meet", replay: false }]);
  });

  it("lands in the chat once an AI connects without sending it a message", async () => {
    f.state = { ...f.state, instances: [claude(false)] };
    await show();
    expect(f.checks).toEqual([]);
    f.state = { ...f.state, instances: [claude(true)] };
    await show();
    await act(async () => {});
    expect(f.checks).toEqual([]);
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith("maus");
    expect(completed()).toEqual([{ reason: "completed", at: "meet", replay: false }]);
  });

  it("asks for an AI whose test message got no answer, and says why", async () => {
    f.state = { ...f.state, instances: [freeOpenCode, claude(true, "failed")] };
    await show();
    expect(f.onDone).not.toHaveBeenCalled();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Claude");
    await press("See more");
    expect(host.querySelector("[data-connect-ai] [data-ai-silent]")).not.toBeNull();
  });

  it("enters chat only after email verification even if the session event arrives first", async () => {
    const sendCode = vi.fn().mockResolvedValue("ok");
    const verify = vi.fn().mockResolvedValueOnce("invalid").mockImplementation(async () => {
      state.mockResolvedValue("member@example.test");
      onChange.mock.calls[0]![0]();
      await new Promise(resolve => setTimeout(resolve, 0));
      return "ok";
    });
    const openPersonalInbox = vi.fn();
    const profile = vi.fn().mockResolvedValue({ usernameRequired: true });
    const state = vi.fn().mockResolvedValue(null);
    const onChange = vi.fn().mockReturnValue(() => {});
    vi.stubGlobal("ogb", { openPersonalInbox, personalAccount: { state, sendCode, verify, profile, onChange } });
    f.state = { ...f.state, instances: [signIn()] };
    await show();
    expect(host.querySelectorAll("[data-primary]")).toHaveLength(1);
    expect(text()).toContain("Sign up with email");
    expect(text()).not.toContain("Connect an AI to start.");
    expect(button("Claude")).toBeDefined();
    expect(text()).toContain("Or connect with");
    expect(sendCode).not.toHaveBeenCalled();
    async function enter(name: string, value: string) {
      const input = host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { host.querySelector<HTMLButtonElement>("button[type=submit]")!.click(); });
    }
    await enter("email", "member@example.test");
    expect(sendCode).toHaveBeenCalledWith("member@example.test");
    await enter("otp", "00000000");
    expect(f.onDone).not.toHaveBeenCalled();
    expect(host.querySelector("[role=alert]")).not.toBeNull();
    await enter("otp", "12345678");
    expect(verify).toHaveBeenCalledWith("member@example.test", "12345678");
    expect(openPersonalInbox).not.toHaveBeenCalled();
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith("maus");
    expect(host.querySelector("[data-connect-ai]")).toBeNull();
  });

  it("starts secure signup first and finishes only after approving the displayed device code", async () => {
    const device = vi.fn().mockResolvedValueOnce({ code: "123456ABCD" }).mockResolvedValueOnce("pending")
      .mockResolvedValueOnce("unavailable").mockResolvedValueOnce("invalid")
      .mockResolvedValueOnce({ code: "4321ABCD56" }).mockResolvedValueOnce("ok");
    const open = vi.fn(), sendCode = vi.fn();
    vi.stubGlobal("ogb", { personalAccount: { state: async () => null, onChange: () => () => {}, browser: { open, device }, sendCode } });
    f.state = { ...f.state, instances: [signIn()] };
    await show();
    const input = host.querySelector<HTMLInputElement>('input[name="email"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "member@example.test");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Sign up or sign in");
    expect(sendCode).not.toHaveBeenCalled();
    expect(text()).toContain("123456ABCD");
    await press("Open in browser");
    expect(open).toHaveBeenCalledWith("123456ABCD");
    await press("Sign in");
    expect(text()).toContain("Approve the device in your browser, then return here and select “Sign in” again.");
    await press("Sign in");
    expect(text()).toContain("123456ABCD");
    await press("Sign in");
    expect(text()).toContain("This device code is no longer valid. Start sign-in again.");
    expect(text()).not.toContain("123456ABCD");
    await press("Sign up or sign in");
    expect(text()).toContain("4321ABCD56");
    expect(f.onDone).not.toHaveBeenCalled();
    await press("Sign in");
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith("maus");
  });

  it.each([
    ["Gemini", "antigravityAgent"],
    ["Grok", "grokAgent"],
    ["DeepSeek", "deepseekAgent"],
    ["Mistral", "mistral"],
    ["Qwen Code", "qwenAgent"],
    ["Kimi", "kimiAgent"],
    ["MiniMax", "minimaxCodeAgent"],
  ])("opens %s setup first without initiating sign-in", async (name, driverKind) => {
    const provider = { ...claude(false), driverKind, instanceId: "alternate", displayName: name,
      access: driverKind === "qwenAgent" ? "custom" : driverKind === "mistral" ? "api" : undefined };
    f.state = { ...f.state, instances: [signIn(), provider] };
    await show();
    expect(button(name)?.getAttribute("aria-label")).toBe("Connect " + name);
    await press(name);
    expect(host.querySelector("[data-ai-recommended]")?.getAttribute("data-ai-recommended")).toBe("alternate");
    expect(host.querySelector("[data-engine-setup=alternate]")).not.toBeNull();
    expect(f.checks).toEqual([]);
    expect(f.onDone).not.toHaveBeenCalled();
  });

  it("keeps Claude API setup reachable without email or a Claude subscription", async () => {
    const api = { ...claude(false), instanceId: "claudeApi", access: "api" as const };
    f.state = { ...f.state, instances: [notInstalledOpenCode, api] };
    await show();
    expect(button("Claude")?.getAttribute("aria-label")).toBe("Connect Claude");
    await press("Claude");
    expect(host.querySelector("[data-ai-recommended=claudeApi] [data-engine-setup=claudeApi]")).not.toBeNull();
    expect(f.onDone).not.toHaveBeenCalled();
  });

  it.each([["Claude", "claudeAgent"], ["ChatGPT", "codex"]])("routes %s from email signup to the selected setup", async (name, driverKind) => {
    vi.stubGlobal("ogb", { personalAccount: { state: async () => null, onChange: () => () => {} } });
    const provider = { ...claude(false), driverKind, instanceId: "selected", access: driverKind === "claudeAgent" ? "api" as const : undefined };
    f.state = { ...f.state, instances: [notInstalledOpenCode, provider] };
    await show();
    await press(name);
    expect(host.querySelector("[data-ai-recommended=selected] [data-engine-setup=selected]")).not.toBeNull();
    expect(f.onDone).not.toHaveBeenCalled();
  });

  it("keeps six frequent providers on signup and puts MiniMax in the full list", async () => {
    vi.stubGlobal("ogb", { personalAccount: { state: async () => null, onChange: () => () => {} } });
    const drivers = ["kimiAgent", "grokAgent", "claudeAgent", "minimaxCodeAgent", "codex", "mistral", "deepseekAgent", "qwenAgent", "geminiAgent"];
    f.state = { ...f.state, instances: [notInstalledOpenCode, { ...claude(false), instanceId: "openrouter", driverKind: "openai-compat", access: "api" }, ...drivers.map(driverKind => ({ ...claude(false), driverKind, instanceId: driverKind, access: driverKind === "claudeAgent" ? "api" : undefined }))] };
    await show();
    expect([...host.querySelectorAll("[data-provider-grid] button")].map(node => node.lastChild?.textContent)).toEqual([
      "ChatGPT", "Claude", "Gemini", "OpenRouter", "Grok", "DeepSeek",
    ]);
    await press("See more");
    expect(host.querySelector("[data-connect-ai]")).not.toBeNull();
    expect(host.querySelector("[data-connect-ai] [data-engine-setup=opencodeGo]")).not.toBeNull();
    expect(f.checks).toEqual([]);
  });

  it("omits unavailable or restricted shortcuts", async () => {
    const gemini = { ...claude(false), instanceId: "gemini", driverKind: "geminiAgent" };
    f.state = { ...f.state, instances: [signIn(), { ...gemini, readOnly: true },
      { ...gemini, instanceId: "grok", driverKind: "grokAgent", snapshot: { ...gemini.snapshot, authenticationUnavailableReason: "disabled" } }] };
    await show();
    for (const name of ["Gemini", "Grok", "DeepSeek"]) expect(button(name)).toBeUndefined();
  });

  it("offers Claude, ChatGPT and OpenCode as equal pills, Claude first and the one Enter presses", async () => {
    const plan = { instanceId: "chatgpt", driverKind: "codex", displayName: "ChatGPT plan", install: { docsUrl: "https://example.test" },
      snapshot: { state: "available", authenticated: false }, authentication: { method: "browser-pkce" }, models: { default: "m", options: [] } } as InstanceInfo;
    f.state = { ...f.state, instances: [signIn(), plan, notInstalledOpenCode] };
    await show();
    const pills = [...host.querySelectorAll("[data-first-ais] button")].map((node) => node.getAttribute("aria-label") ?? node.textContent);
    expect(pills).toEqual(["Sign in with Claude", "Sign in with ChatGPT", "Install OpenCode"]);
    expect(button("Sign in with ChatGPT")?.textContent).toBe("Sign in with ChatGPT");
    expect([...host.querySelectorAll("[data-primary]")].map((node) => node.textContent), "one primary pill").toEqual(["Claude"]);
  });

  it("installs OpenCode from its pill and lands once its free model is available, since the person picked it", async () => {
    f.state = { ...f.state, instances: [signIn(), notInstalledOpenCode] };
    await show();
    await press("Install OpenCode");
    expect(f.api).toHaveBeenCalledWith("/api/instances/opencodeGo/install", { method: "POST" });
    f.state = { ...f.state, instances: [signIn(), { ...freeOpenCode, snapshot: { state: "available", authenticated: true }, models: { default: "", options: [] }, aiTest: undefined }] };
    await show();
    expect(button("Waiting for OpenCode…")).toBeDefined();
    expect(f.checks).toEqual([]);
    f.state = { ...f.state, instances: [signIn(), { ...freeOpenCode, aiTest: undefined }] };
    await show();
    await act(async () => {});
    expect(f.checks).toEqual([]);
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith("maus");
  });

  it("uses an OpenCode that already works only once its pill is pressed", async () => {
    f.state = { ...f.state, instances: [freeOpenCode, claude(false)] };
    await show();
    expect(f.onDone).not.toHaveBeenCalled();
    await press("Connect OpenCode");
    await act(async () => {});
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith("maus");
  });

  it("Escape sets up later, and Enter presses the first pill, never past an AI still to connect", async () => {
    f.state = { ...f.state, instances: [claude(false)] };
    await show();
    await key("Enter");
    expect(host.querySelector("[data-connect-ai]"), "Enter pressed Connect Claude").not.toBeNull();
    expect(f.onDone).not.toHaveBeenCalled();
    await act(async () => { host.querySelector("[data-connect-ai]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(f.onDone, "Escape closed the dialog only").not.toHaveBeenCalled();
    await key("Escape");
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith("maus");
  });
});

describe("a hosted place's admin", () => {
  it("goes straight to the team's chat: the organization provides the AI and the Chief, and nothing is tested", async () => {
    f.state = { ...f.state, instances: [] };
    await show({ hosted: true });
    expect(f.onDone).toHaveBeenCalledExactlyOnceWith(null);
    expect(f.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "updateBot" }));
    expect(f.checks).toEqual([]);
  });
});

it("lets a newcomer pick Vietnamese without completing setup or changing server settings", async () => {
  f.state = { ...f.state, instances: [claude(false)] };
  const set = vi.fn(async () => {});
  vi.stubGlobal("ogb", { desktopLanguage: { choice: () => null, set, onChange: () => () => {} } });
  await show();
  const picker = host.querySelector("select")!;
  expect(picker.value).toBe("");
  expect(picker.textContent).toContain("Tiếng Việt");
  await act(async () => {
    picker.value = "vi";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(set).toHaveBeenCalledWith("vi");
  // App loads the pack outside the welcome subtree. Its children must react without remounting.
  await act(async () => { await loadLocale("vi"); });
  expect(host.querySelector("#welcome-title")?.textContent).toBe("StartupBot");
  expect(text()).toContain("Xây dựng đội ngũ AI của bạn");
  expect(host.querySelector("[data-welcome-later]")?.textContent).toBe("Thiết lập sau");
  expect(host.querySelector("select")).toBe(picker);
  expect(localStorage.getItem("omb-language")).toBe("vi");
  expect(f.onDone).not.toHaveBeenCalled();
  expect(saved()).toEqual([]);
});
