// Modified for StartupBot.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWelcomingBot, stageIntro } from "@/lib/default-bot";
import { loadLocale, setLocale, t } from "@/lib/i18n";
import { localeChoices } from "@/locales";
import type { Bot, InstanceInfo, Message } from "@/state/store";
import type { HelperFollowupFacts } from "../../shared/helper-followup";

const f = vi.hoisted(() => ({
  state: {} as Record<string, unknown>, dispatch: vi.fn(), advanced: false, local: false, reduced: false,
  services: {} as Record<string, { connected: boolean }>, phones: [] as unknown[], found: null as unknown, detect: vi.fn(),
  followups: [] as unknown[], welcome: vi.fn(),
}));
vi.mock("@/state/store", () => ({
  useStore: () => ({ state: f.state, dispatch: f.dispatch }),
  api: async (path: string, init?: { body?: string }) => {
    if (path === "/api/announcements?kenWelcome=1") return f.welcome();
    if (path === "/api/phones") return { phones: f.phones };
    if (path.endsWith("/helper-followup")) {
      const body = JSON.parse(init?.body ?? "{}");
      f.followups.push(body);
    }
    return {};
  },
}));
vi.mock("@/lib/connected-apps", () => ({ preloadConnectedApps: async () => ({ services: f.services, authoritative: true }) }));
vi.mock("./Avatar", () => ({ BotAvatar: () => null }));
vi.mock("./mascot-clock", () => ({ usePrefersReducedMotion: () => f.reduced }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => f.advanced }));
vi.mock("./onboarding/ConnectAi", async () => {
  const { createElement: h } = await import("react");
  return { ConnectAiDialog: ({ onClose, preferredId }: { onClose: () => void; preferredId?: string }) => h("div", { "data-connect-ai": preferredId ?? "", onClick: onClose }) };
});
vi.mock("./onboarding/welcome-ai", () => ({ useWelcomeAi: () => null }));
const analytics = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@/lib/analytics", () => analytics);
vi.mock("@/lib/setup-import", () => ({
  localSetupImport: () => f.local,
  setupImportApi: {},
  detectSetupWithin: () => { f.detect(); return { found: Promise.resolve(f.found), cancel: () => {} }; },
}));
const { HelperIntro } = await import("./HelperIntro");
const { followupLine, INTRO_TIMING, introLines, whoConnectsAi } = await import("./SimpleHelperIntro");
const { setTeamPeople } = await import("@/state/team-people");
const { chipAction, setupAction } = await import("./HelperSetup");
const { SIMPLE_BOT_BUBBLE } = await import("./chat-bubble");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const claude = (ready: boolean): InstanceInfo => ({ instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude",
  snapshot: { state: ready ? "available" : "unavailable", authenticated: ready }, models: { default: "m", options: [] } });
const maus = (extra: Partial<Bot> = {}): Bot => ({ id: "maus", threadId: "t", name: "Ken", title: "", description: "", notifications: true,
  color: "chrome", unread: false, modelSelection: { instanceId: "claude", model: "m" }, messages: [], defaultBot: {}, chiefOfStaff: true, ...extra });
const intro: Message = { id: "intro", role: "bot", kind: "options", at: 1, helperIntro: true, text: "Hey! I'm Ken. I'm new here.",
  card: { title: "Hey! I'm Ken. I'm new here.", subtitle: "", options: ["What are my bots up to?"] } };
const saved = (facts: HelperFollowupFacts): Message => ({ id: "f", role: "bot", kind: "text", at: 2, text: "English", helperFollowup: facts });

let host: HTMLDivElement, root: Root;
const lines = () => [...host.querySelectorAll("[data-helper-line]")].map((node) => node.textContent);
const chips = () => [...host.querySelectorAll<HTMLElement>("[data-helper-step]")].map((node) => node.dataset.helperStep);
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => {}); };
const show = async (answered = false, followup?: Message) => {
  await act(async () => { root.render(createElement(HelperIntro, { botId: "maus", threadId: "t", message: intro, answered, followup })); });
  await settle();
};
const tick = async (ms: number) => {
  await act(async () => { vi.advanceTimersByTime(ms); });
  await settle();
};

beforeEach(() => {
  setLocale("en");
  f.dispatch.mockReset();
  f.welcome.mockReset();
  f.detect.mockReset();
  analytics.track.mockReset();
  f.advanced = false;
  f.local = false;
  f.reduced = false;
  f.services = {};
  f.phones = [];
  f.found = null;
  f.followups = [];
  f.state = { bots: [maus()], instances: [claude(true)], config: { profile: { name: "" } } };
  stageIntro(null);
  setWelcomingBot(null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("what Ken says first", () => {
  it("introduces the Chief in two lines without addressing the person by name", () => {
    const said = [
      "Hey! I'm Ken. I'm new here.",
      "I'm here to be your Chief of Staff. I can manage your other bots. Task me with anything. I'll make sure it gets to the right bot.",
    ];
    expect(introLines({ name: "Ken", chief: true, ceo: true })[1]).toBe(t("helperIntro.ceo"));
    expect(introLines({ name: "Ken", chief: true })).toEqual(said);
    expect(introLines({ name: "Ken", chief: true, person: "Ada" })).toEqual(said);
    expect(introLines({ name: "Ken", chief: true, team: "Acme" })[1]).toBe(`${said[1]} On Acme, I'm here for you and look after your own bots.`);
  });

  it.each(localeChoices.map(({ code }) => code))("limits the introduction to the greeting and role in %s", async code => {
    expect(await loadLocale(code)).toBe(code);
    const name = "Ken";
    expect(introLines({ name, chief: true, ceo: true })).toEqual([t("helperIntro.hello", { name }), t("helperIntro.ceo")]);
    expect(introLines({ name, chief: false })).toEqual([t("helperIntro.hi.helper", { name }), t("helperIntro.lead.helper")]);
    expect(introLines({ name, chief: false, team: "Acme" })).toHaveLength(2);
    await show(false, saved({ ai: "own", apps: [], bots: 0, routines: 0 }));
    expect(lines()).toEqual([t("helperIntro.hello", { name }), t("helperIntro.ceo")]);
    expect(host.querySelector("[data-helper-followup]")).toBeNull();
    expect(f.followups).toEqual([]);
  });

  it("keeps a helper's lines for a Ken that is not the Chief", () => {
    expect(introLines({ name: "Ken", chief: false })[0]).toBe("Hi! I'm Ken, your helper for everything here.");
    expect(introLines({ name: "Ken", chief: false, person: "Ada" })[0]).toBe("Hi Ada! I'm Ken, your helper for everything here.");
    const member = introLines({ name: "Ken", chief: false, team: "Acme" });
    expect(member[1]).toBe("Ask me how to do anything here. I can set up bots, apps and routines with you. On Acme, I'm here for you and look after your own bots.");
  });

  it("only gives setup guidance when a connection is missing", () => {
    expect(followupLine({ ai: "own" })).toBeUndefined();
    expect(followupLine({ ai: "own", connects: "Olive" })).toBeUndefined();
    expect(followupLine({ ai: "none" })).toBe(t("helperIntro.followup.noAi"));
    expect(followupLine({ ai: "backup" })).toContain("free backup model");
    expect(whoConnectsAi(null), "off a team").toBeUndefined();
    expect(followupLine({ ai: "backup", connects: "" })).toBe(t("helperIntro.followup.backupTeamOwner"));
  });
});

describe("in the chat (Simple mode)", () => {
  it("omits the saved inventory report and keeps setup actions", async () => {
    f.services = { gmail: { connected: false } };
    await show(false, saved({ ai: "own", apps: [], bots: 0, routines: 0 }));
    expect(lines()).toHaveLength(2);
    expect(host.querySelector("[data-helper-followup]")).toBeNull();
    const first = host.querySelector<HTMLElement>('[data-helper-line="0"]')!;
    expect(first.dataset.chatBubble, "the chat's own Simple bubble").toBe("simple");
    expect(first.className).toContain(SIMPLE_BOT_BUBBLE);
    expect(chips()).toEqual(["apps", "phone", "cloud"]);
    expect([...host.querySelectorAll("[data-helper-step]")].map((node) => node.textContent)).toEqual(["Connect email & calendar", "Connect your phone", "Try Cloud"]);
    expect(f.followups).toEqual([]);
  });

  it("keeps team setup with the owner when the member list is unavailable", async () => {
    f.state = { ...f.state, config: { team: { id: "one", name: "Acme" } }, instances: [] };
    setTeamPeople(null);
    await show();
    expect(lines()[2]).toBe(t("helperIntro.followup.noAiTeamOwner"));
    expect(chips()).toEqual([]);
    await show(false, saved({ ai: "none", apps: [], bots: 0, routines: 0, connects: "Olive" }));
    expect(lines()[2]).toBe(t("helperIntro.followup.noAiOwner", { name: "Olive" }));
    setTeamPeople({ people: [], me: null, admin: true, needsYou: [] });
    await show(false, saved({ ai: "none", apps: [], bots: 0, routines: 0, connects: "Olive" }));
    expect(lines()[2]).toBe(t("helperIntro.followup.noAi"));
    setTeamPeople(null);
  });

  it("tells a User the team's owner connects the AI, even under a follow-up written before it knew to", async () => {
    const dana = { email: "dana@acme.test", name: "Dana", role: "member", you: true as const };
    const olive = { email: "olive@acme.test", name: "Olive", role: "owner" };
    f.state = { ...f.state, instances: [] };
    setTeamPeople({ people: [dana, olive], me: dana, admin: false, needsYou: [] });
    await show(false, saved({ ai: "none", apps: [], bots: 0, routines: 0 }));
    expect(lines()[2]).toBe(t("helperIntro.followup.noAiOwner", { name: "Olive" }));
    expect(lines()[2]).not.toMatch(/sign in/i);
    setTeamPeople({ people: [dana], me: dana, admin: false, needsYou: [] });
    await show(false, saved({ ai: "none", apps: [], bots: 0, routines: 0 }));
    expect(lines()[2]).toBe(t("helperIntro.followup.noAiTeamOwner"));
    setTeamPeople({ people: [{ ...dana, role: "admin" }, olive], me: dana, admin: true, needsYou: [] });
    await show(false, saved({ ai: "none", apps: [], bots: 0, routines: 0 }));
    expect(lines()[2], "an admin can connect one").toBe(t("helperIntro.followup.noAi"));
    setTeamPeople(null);
  });

  it("shows three chips at most, AI first, and one tapped makes room for the next", async () => {
    f.state = { ...f.state, instances: [claude(false)] };
    await show();
    expect(lines()[2]).toBe(t("helperIntro.followup.noAi"));
    expect(chips()).toEqual(["ai", "apps", "phone"]);
    await act(async () => { host.querySelector<HTMLElement>('[data-helper-step="phone"]')!.click(); });
    expect(f.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "toggleAppSettings", section: "phone" }));
    expect(chips()).toEqual(["ai", "apps", "cloud"]);
  });

  it("opens the Connect an AI dialog in place from its chip, not Settings", async () => {
    f.state = { ...f.state, instances: [claude(false)] };
    await show();
    await act(async () => { host.querySelector<HTMLElement>('[data-helper-step="ai"]')!.click(); });
    expect(host.querySelector("[data-connect-ai]")).not.toBeNull();
    await act(async () => { host.querySelector<HTMLElement>("[data-connect-ai]")!.click(); });
    expect(chips()[0]).toBe("ai");
    f.state = { ...f.state, instances: [claude(true)] };
    await show();
    expect(chips()).not.toContain("ai");
    expect(f.dispatch).not.toHaveBeenCalled();
  });

  it("opens an eligible model directly and hides blocked options", async () => {
    const provider = { ...claude(false), install: { docsUrl: "https://example.test" } };
    f.state = { ...f.state, instances: [provider, { ...provider, driverKind: "codex", instanceId: "blocked", readOnly: true }] };
    await show();
    expect(host.querySelector('[aria-label="Connect ChatGPT"]')).toBeNull();
    expect(host.querySelector('[data-helper-step="ai"]')?.textContent).toBe("See more");
    await act(async () => { host.querySelector<HTMLElement>('[aria-label="Connect Claude"]')!.click(); });
    expect(host.querySelector("[data-connect-ai]")?.getAttribute("data-connect-ai")).toBe("claude");
  });

  it("never counts OpenCode's free model as the person's own AI", async () => {
    f.state = { ...f.state, instances: [{ instanceId: "opencodeGo", driverKind: "opencodeGo", displayName: "OpenCode",
      snapshot: { state: "available", authenticated: true, freeFallback: true }, models: { default: "m", options: [] } }] };
    await show();
    expect(lines()[2]).toContain("free backup model");
    expect(chips()[0]).toBe("ai");
  });

  it("offers to bring in skills this computer has, looking only from its own window", async () => {
    f.local = true;
    f.found = { skills: [{ name: "pdf", source: "claudeCode" }], tools: [] };
    await show();
    expect(chips()).toEqual(["apps", "import", "phone"]);
    expect(chipAction("import")).toEqual({ type: "toggleAppSettings", open: true, section: "import" });
  });

  it("drops the chips once the person has written, and no longer looks for skills", async () => {
    f.local = true;
    await show(true, saved({ ai: "own", apps: [], bots: 0, routines: 0 }));
    expect(lines()).toHaveLength(2);
    expect(chips()).toEqual([]);
    expect(f.detect).not.toHaveBeenCalled();
  });

  it("counts Try Cloud as the first run's Cloud moment, then opens Add a Cloud", async () => {
    await show();
    await act(async () => { host.querySelector<HTMLElement>('[data-helper-step="cloud"]')!.click(); });
    expect(analytics.track).toHaveBeenCalledWith("onboarding_cloud", { action: "start_trial" });
    expect(f.dispatch).toHaveBeenCalledWith({ type: "openCloudAdd", source: "app_onboarding" });
  });

  it("opens the app's own flow for each chip", () => {
    expect(chipAction("apps")).toEqual({ type: "togglePlugins", open: true, surface: "apps" });
    expect(chipAction("phone")).toMatchObject({ type: "toggleAppSettings", section: "phone", phonePairing: true });
    expect(chipAction("cloud")).toEqual({ type: "openCloudAdd", source: "app_onboarding" });
  });

  it("says nothing while the Chief step still introduces Ken", async () => {
    setWelcomingBot("maus");
    await show();
    expect(host.querySelector("[data-helper-intro]")).toBeNull();
  });
});

describe("as a first run lands in the chat", () => {
  it("shows two lines and setup actions without a typing pause or an inventory post", async () => {
    vi.useFakeTimers();
    stageIntro("maus");
    await show();
    expect(lines()).toEqual([]);
    await tick(INTRO_TIMING.first);
    expect(lines()).toHaveLength(1);
    await tick(INTRO_TIMING.line);
    expect(lines()).toHaveLength(2);
    expect(chips()).toEqual([]);
    await tick(INTRO_TIMING.chips);
    expect(host.querySelector("[data-helper-typing]")).toBeNull();
    expect(chips()).toEqual(["apps", "phone", "cloud"]);
    await tick(5000);
    await show();
    expect(lines()).toHaveLength(2);
    expect(f.followups).toEqual([]);
  });

  it("keeps the visible greeting even if a legacy report arrives later", async () => {
    vi.useFakeTimers();
    await show();
    const original = lines();
    expect(original).toHaveLength(2);
    stageIntro("maus");
    await show(false, saved({ ai: "own", apps: ["Gmail"], bots: 2, routines: 3 }));
    expect(lines()).toEqual(original);
    expect(f.followups).toEqual([]);
  });

  it("still arrives part by part when it was drawn only behind the welcome's cover", async () => {
    vi.useFakeTimers();
    const cover = document.createElement("div");
    cover.dataset.welcome = "waiting";
    document.body.append(cover);
    await show();
    cover.remove();
    stageIntro("maus");
    await show();
    expect(lines()).toEqual([]);
    await tick(INTRO_TIMING.first);
    expect(lines()).toHaveLength(1);
  });

  it("with no AI shows no typing row, and follows up soon after the last line", async () => {
    vi.useFakeTimers();
    f.state = { ...f.state, instances: [claude(false)] };
    stageIntro("maus");
    await show();
    await tick(INTRO_TIMING.first);
    await tick(INTRO_TIMING.line);
    expect(lines()).toHaveLength(2);
    await tick(INTRO_TIMING.chips);
    expect(host.querySelector("[data-helper-typing]")).toBeNull();
    expect(lines()[2]).toBe(t("helperIntro.followup.noAi"));
  });

  it("shows the greeting and actions at once with reduced motion", async () => {
    f.reduced = true;
    stageIntro("maus");
    await show();
    expect(f.followups).toEqual([]);
    expect(lines()).toHaveLength(2);
    expect(chips()).toEqual(["apps", "phone", "cloud"]);
  });
});

describe("in Advanced mode", () => {
  beforeEach(() => { f.advanced = true; });

  it("is the one bubble it always was: who it is, the setup still to do, and asks", async () => {
    await show();
    expect(host.textContent).toContain(t("helperIntro.title", { name: "Ken" }));
    expect(host.textContent).toContain(t("helperIntro.ceo"));
    expect(host.querySelector('[data-helper-ask="helperIntro.ask.overview"]')).not.toBeNull();
    expect(chips()).toEqual(["bots", "apps", "phone", "cloud"]);
    expect(host.querySelector("[data-helper-line]"), "no Simple bubbles").toBeNull();
    expect(f.followups).toEqual([]);
  });

  it("drops the asks and setup once they were answered or dismissed, keeping what it said", async () => {
    await show(true);
    expect(host.querySelector('[data-helper-intro="intro"]')).not.toBeNull();
    expect(host.querySelector("[data-helper-ask]")).toBeNull();
    expect(chips()).toEqual([]);
  });

  it("opens the app's own flow for each setup step", () => {
    expect(setupAction("ai")).toEqual({ type: "toggleAppSettings", open: true, section: "engines" });
    expect(setupAction("bots")).toEqual({ type: "newBot" });
    expect(setupAction("apps")).toEqual({ type: "togglePlugins", open: true, surface: "apps" });
    expect(setupAction("phone")).toMatchObject({ type: "toggleAppSettings", section: "phone", phonePairing: true });
    expect(setupAction("cloud")).toEqual({ type: "openCloudAdd", source: "app_onboarding" });
  });
});

describe("StartupBot CEO greetings", () => {
  const view = async (id: string, answered = false) => {
    await act(async () => {
      root.render(createElement(HelperIntro, { botId: "maus", threadId: "t", message: { ...intro, id, kenWelcome: true }, answered }));
    });
    await settle();
  };

  it.each([true, false])("respects a change of chief before answering the greeting (advanced: %s)", async advanced => {
    f.advanced = advanced;
    f.state = { ...f.state, bots: [maus({ chiefOfStaff: false })] };
    await view("former-chief-" + advanced);
    expect(host.textContent).toContain(t(advanced ? "helperIntro.title" : "helperIntro.hi.helper", { name: "Ken" }));
    expect(f.welcome).not.toHaveBeenCalled();
    expect(f.followups).toEqual([]);
  });

  it("uses the approved text once for the new intro, without an inventory report or a change of model context", async () => {
    f.welcome.mockResolvedValue({ schema: 1, updatedAt: "2025-01-01T00:00:00.000Z",
      languages: { en: { greeting: "Welcome, I’m {name}.", question: "What comes first?" } } });
    f.state = { ...f.state, bots: [maus({ name: "Mika" })] };
    stageIntro("maus");
    await view("new-ken");
    expect(lines()).toEqual(["Welcome, I’m Mika.", "What comes first?"]);
    expect(host.querySelector("[data-helper-typing]")).toBeNull();
    expect(chips()).toContain("phone");
    expect(f.followups).toEqual([]);
    expect(f.dispatch).not.toHaveBeenCalled();
    f.welcome.mockRejectedValue(new Error("offline"));
    f.advanced = true;
    await view("new-ken", true);
    expect(host.textContent).toContain("Welcome, I’m Mika.");
    expect(host.textContent).toContain("What comes first?");
    expect(chips()).toEqual([]);
    expect(f.welcome).toHaveBeenCalledTimes(1);
  });

  it("keeps the offline greeting, the name fallback and AI setup guidance", async () => {
    f.welcome.mockRejectedValue(new Error("offline"));
    f.state = { ...f.state, bots: [maus({ name: "  " })], instances: [claude(false)] };
    await view("offline-ken");
    expect(lines()[0]).toBe("Hi, I’m Ken, your AI CEO at StartupBot.");
    expect(lines()[1]).toContain("What’s your top priority today?");
    expect(lines()[2]).toBe(t("helperIntro.followup.noAi"));
    expect(chips()[0]).toBe("ai");
    expect(f.followups).toEqual([]);
  });

  it("shows a greeting saved by another tab while its own request is pending", async () => {
    const pending = Promise.withResolvers<unknown>();
    f.welcome.mockReturnValue(pending.promise);
    const id = "parallel-tab";
    await view(id);
    const key = "startupbot:welcome:v1:" + id;
    const saved = JSON.stringify({ schema: 1, updatedAt: "2025-01-01T00:00:00.000Z",
      languages: { en: { greeting: "Hello, I’m {name}.", question: "Where shall we start?" } } });
    localStorage.setItem(key, saved);
    try {
      await act(async () => pending.resolve(undefined));
      await settle();
      expect(lines()).toEqual(["Hello, I’m Ken.", "Where shall we start?"]);
      expect(localStorage.getItem(key)).toBe(saved);
    } finally {
      localStorage.removeItem(key);
    }
  });

  it("keeps an intro stable when the user answers before the website responds", async () => {
    const pending = Promise.withResolvers<unknown>();
    f.welcome.mockReturnValue(pending.promise);
    await view("fast-answer");
    await view("fast-answer", true);
    const original = lines();
    expect(original).toHaveLength(2);
    await act(async () => pending.resolve({ schema: 1, updatedAt: "2025-01-01T00:00:00.000Z",
      languages: { en: { greeting: "Late, {name}.", question: "Did this arrive?" } } }));
    await settle();
    expect(lines()).toEqual(original);
  });

  it("does not go online to replace an old conversation or a member introduction", async () => {
    await view("old-answered", true);
    expect(lines()).toHaveLength(2);
    await show(true, saved({ ai: "own", apps: [], bots: 0, routines: 0 }));
    expect(lines()).toHaveLength(2);
    expect(f.welcome).not.toHaveBeenCalled();
  });
});
