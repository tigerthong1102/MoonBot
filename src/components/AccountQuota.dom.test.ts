// @vitest-environment happy-dom
import { usageScope, useMarkPaidScope } from "@/lib/paid-usage-scope";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LOCAL_INJECT_HOST_IDS } from "../../shared/local-inject-id";
import { AccountQuota, modelLimit, quotaReading, quotaText, quotaWindowRows } from "./AccountQuota";
import { loadLimits, limitsCheckedAt, releaseLimit, rememberLimits, useEngineLimits, type EngineLimit } from "@/lib/limit-resets";
import { api } from "@/state/store";

const now = Date.UTC(2026, 11, 10);
const sample: EngineLimit = {
  engine: "engine-a", name: "Codex", driver: "codex", window: "5-hour", usedPercent: 70,
  resetsAt: now + 70_000, blocked: false, windows: [
    { window: "5-hour", usedPercent: 70, resetsAt: now + 70_000 },
    { window: "weekly", usedPercent: 12, resetsAt: now + 120_000 },
  ],
};
const state = {
  connected: true, activeView: "chat", groups: [], selectedId: "a",
  bots: [{ id: "a", threadId: "t1", modelSelection: { instanceId: "engine-a", model: "cloud" } }],
  instances: [{ instanceId: "engine-a", displayName: "Codex", snapshot: { state: "available", authenticated: true, chatgptPlan: false } }],
};
vi.mock("@/state/store", () => ({ api: vi.fn() }));
vi.mock("@/state/store-select", () => ({
  useStoreSelector: (select: (s: typeof state) => unknown) => select(state),
  useStoreDispatch: () => vi.fn(),
}));

it("hides local AI without borrowing a cloud reading or opening a meter request", async () => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const report = { checkedAt: now, engines: [sample] };
  const read = vi.mocked(api).mockReset().mockResolvedValue(report);
  const original = state.instances[0];
  const change = async (model: string, overrides: Record<string, unknown> = {}) => {
    state.bots[0].modelSelection.model = model;
    state.instances[0] = { ...original, ...overrides };
    await act(async () => root.render(createElement(AccountQuota)));
    return host.querySelector("button");
  };
  try {
    rememberLimits(report);
    for (const hostId of LOCAL_INJECT_HOST_IDS) expect(await change(hostId + "::qwen3:8b")).toBeNull();
    expect(await change("same", {serverKind: "ollama"})).toBeNull();
    expect(await change("same", {models: {options: [{id: "same", local: {bytes: 123}}]}})).toBeNull();
    for (const url of ["http://localhost:1234/v1", "http://[::1]:11434/v1", "http://192.168.1.15/v1"]) {
      expect(await change("same", {driverKind: "openai-compat", url})).toBeNull();
    }
    for (const id of ["cloud:a", "s1234abcd:a"]) {
      state.selectedId = state.bots[0].id = id;
      expect(await change("cloud")).toBeNull();
    }
    state.selectedId = state.bots[0].id = "a";
    expect(read).not.toHaveBeenCalled();
    expect((await change("ollama-cloud", {driverKind: "openai-compat", url:"https://10.example.com/v1"}))?.textContent).toBe("30%");
    expect(await change("ollama::qwen3:8b")).toBeNull();
    expect((await change("cloud"))?.textContent).toBe("30%");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    state.selectedId = state.bots[0].id = "a";
    state.instances[0] = original;
    state.bots[0].modelSelection.model = "cloud";
    rememberLimits(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("removes the personal meter only while this conversation uses a StartupBot plan", async () => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const report = { checkedAt: now, engines: [sample] };
  vi.mocked(api).mockReset().mockResolvedValue(report);
  function View({ thread, paid }: { thread: string; paid: boolean }) {
    useMarkPaidScope(usageScope("a", thread), paid);
    return createElement(AccountQuota);
  }
  async function show(thread: string, paid: boolean) {
    await act(async () => root.render(createElement(View, { thread, paid })));
    return host.querySelector("button")?.textContent;
  }
  try {
    rememberLimits(report);
    expect(await show("t1", false)).toBe("30%");
    expect(await show("t1", true)).toBeUndefined();
    expect(await show("t2", true)).toBe("30%");
    expect(await show("t1", true)).toBeUndefined();
    expect(await show("t1", false)).toBe("30%");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    rememberLimits(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("does not borrow a Codex subscription for a separate provider", () => {
  expect(modelLimit(sample, "magpie::m1")).toBeUndefined();
  expect(modelLimit(sample, "openai::gpt")).toBe(sample);
  expect(modelLimit(sample, "gpt")).toBe(sample);
  const held = modelLimit({ ...sample, held: true, blocked: true }, "magpie::m1");
  expect(held).toMatchObject({ held: true, usedPercent: null, windows: undefined });
});

it("keeps the Go subscription separate from Zen on one login and preserves engine-wide holds", () => {
  const go: EngineLimit = { ...sample, driver: "opencode", blocked: true, usedPercent: 100 };
  expect(modelLimit(go, "typed::opencode-go/kimi-k2")).toBe(go);
  expect(modelLimit(go, "opencode-go/kimi-k2")).toBe(go);
  expect(modelLimit(go, "opencode/big-pickle")).toBeUndefined();
  expect(modelLimit(go, undefined)).toBeUndefined();
  const refusal = modelLimit({ ...go, held: true }, "opencode/big-pickle");
  expect(refusal?.held).toBe(true);
  expect(refusal?.windows).toBeUndefined();
});

it("keeps fractional balances distinct from an exhausted or untouched allowance", () => {
  expect([0, 0.2, 5, 60, 99.9, 100].map(quotaText)).toEqual(["0", "<1", "5", "60", ">99", "100"]);
});

it("keeps a dated window separate when the full monthly window has no known reset", () => {
  const limit: EngineLimit = { ...sample, window: "5-hour", usedPercent: 100, resetsAt: null, blocked: true,
    windows: [{window:"5-hour", usedPercent:100, resetsAt:now+1000}, {window:"monthly", usedPercent:100, resetsAt:null}] };
  expect(quotaWindowRows(limit, now, now).map(row => row.reset)).toEqual([now+1000, null]);
  expect(quotaWindowRows(limit, now, now+1000).map(row => row.window)).toEqual(["monthly"]);
});

it("never infers a full quota from a missing, expired or cached provider report", () => {
  for (const usedPercent of [null, -1, NaN, 101, Infinity]) {
    expect(quotaReading({ ...sample, usedPercent }, now, now)).toBeNull();
  }
  for (const resetsAt of [now, now - 1, NaN, Infinity]) {
    expect(quotaReading({ ...sample, resetsAt }, now, now)).toBeNull();
  }
  expect(quotaReading({ ...sample, checkedAt: now - 1 }, now, now)).toBeNull();
  expect(quotaReading(sample, now - 360_000, now)).toBeNull();
  expect(quotaReading({ ...sample, blocked: true, usedPercent: null }, now, now)?.left).toBe(0);
  expect(quotaReading({ ...sample, usedPercent: 0 }, now, now)?.left).toBe(100);
  expect(quotaReading({ ...sample, usedPercent: 100 }, now, now)?.left).toBe(0);
});

it("opens both windows, handles Escape, expires without crediting a reset and isolates direct sign-in", async () => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const report = { checkedAt: now, engines: [{ ...sample, engine: "other", usedPercent: 99 }, sample] };
  rememberLimits(report);
  vi.mocked(api).mockResolvedValue(report);
  const render = async () => { await act(async () => root.render(createElement(AccountQuota))); };
  try {
    await render();
    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("30%");
    expect(button.getAttribute("aria-label")).toContain("Codex");
    expect(host.querySelector("[stroke-dashoffset]")?.getAttribute("stroke-dashoffset")).toBe("70");
    host.setAttribute("data-sidebar-root", "");
    const sidebar = vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 280, 720));
    const bounds = vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(60, 6, 40, 40));
    const percent = button.querySelector("span")!;
    host.tabIndex = -1;
    await act(async () => percent.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector("[data-quota-panel]")?.textContent).toContain("Codex · 30% left");
    const close = host.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    close.focus();
    await act(async () => {
      percent.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      host.focus(); // Safari may focus the sidebar before delivering the ring click.
    });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      button.focus();
      percent.click();
    });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.hasAttribute("aria-controls")).toBe(false);
    expect(host.querySelector("[data-quota-panel]")).toBeNull();
    expect(document.activeElement).toBe(button);
    await act(async () => button.click());
    const panel = host.querySelector<HTMLElement>('[role="group"]')!;
    expect(panel.getAttribute("popover")).toBe("manual");
    expect(panel.style.top).toBe("50px");
    expect(panel.style.left).toBe("12px");
    expect(panel.style.width).toBe("256px");
    bounds.mockReturnValue(new DOMRect(window.innerWidth - 48, window.innerHeight - 48, 40, 40));
    sidebar.mockReturnValue(new DOMRect(window.innerWidth - 240, 0, 240, 720));
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(panel.style.top).toBe("auto");
    expect(panel.style.bottom).toBe("52px");
    expect(panel.style.left).toBe((window.innerWidth - 228) + "px");
    expect(panel.style.width).toBe("216px");
    sidebar.mockReturnValue(new DOMRect(window.innerWidth - 80, 0, 80, 720));
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(panel.style.left).toBe((window.innerWidth - 368) + "px");
    expect(panel.style.width).toBe("360px");
    await act(async () => panel.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
    expect(document.activeElement).toBe(button);
    expect(host.querySelector("[data-quota-panel]")).toBeNull();
    await act(async () => button.click());
    await act(async () => {
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles:true }));
      host.focus();
    });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await act(async () => button.click());
    sidebar.mockRestore();
    bounds.mockRestore();
    expect(host.textContent).toContain("88%");
    expect(host.textContent).toContain("30%");
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    vi.mocked(api).mockRejectedValueOnce(Object.assign(new Error("Unavailable"), {status: 500}));
    await act(async () => { await loadLimits(true); });
    expect(button.textContent).toBe("–");
    expect(limitsCheckedAt()).toBe(now);
    await act(async () => { await loadLimits(true); });
    expect(button.textContent).toBe("30%");
    await act(async () => { await vi.advanceTimersByTimeAsync(70_001); });
    expect(button.dataset.accountQuota).toBe("unknown");
    expect(button.textContent).not.toContain("%");
    state.instances[0].snapshot.chatgptPlan = true;
    await act(async () => rememberLimits({ checkedAt: Date.now(), engines: [{ ...sample, resetsAt: null }] }));
    await render();
    expect(host.textContent).not.toContain("%");
    await act(async () => rememberLimits({checkedAt: Date.now(), engines: [
      {...sample, blocked:true, held:true, resetsAt:Date.now() + 60_000},
    ]}));
    expect(host.querySelector("button")!.textContent).toBe("Ⅱ");
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).not.toContain("%");
    state.connected = false;
    await render();
    expect(host.querySelector("button")).toBeNull();
    state.connected = true;
    state.instances[0].snapshot.chatgptPlan = false;
    rememberLimits({ ...report, checkedAt: Date.now(), engines: [{ ...sample, resetsAt: Date.now() + 30_000 }] });
    let finish!: (value: unknown) => void;
    vi.mocked(api).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render();
    expect(host.querySelector("button")!.textContent).toBe("–");
    await act(async () => { finish({ checkedAt: Date.now(), engines: [{ ...sample, usedPercent: 80, resetsAt: Date.now() + 30_000 }] }); });
    expect(host.querySelector("button")!.textContent).toBe("20%");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    rememberLimits(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    state.connected = true;
    state.instances[0].snapshot.chatgptPlan = false;
  }
});

it("keeps a late background poll from replacing a newer manual reading or reviving a revoked one", async () => {
  const read = vi.mocked(api);
  let finish!: (value: unknown) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const poll = loadLimits();
  read.mockResolvedValueOnce({ checkedAt: now, engines: [sample] });
  await loadLimits(true);
  expect(limitsCheckedAt()).toBe(now);
  finish({ checkedAt: now - 1000, engines: [sample] });
  await poll;
  expect(limitsCheckedAt()).toBe(now);
  read.mockRejectedValueOnce(Object.assign(new Error("Expired"), { status: 401 }));
  await loadLimits(true);
  expect(limitsCheckedAt()).toBe(0);
});

it("clears the displayed report immediately after revocation", async () => {
  rememberLimits({ checkedAt: now, engines: [sample] });
  vi.mocked(api).mockRejectedValueOnce(Object.assign(new Error("No access"), { status: 403 }));
  await loadLimits();
  expect(limitsCheckedAt()).toBe(0);
});

it("follows the current thread and its pending switch, while blank chats use their own draft selection", async () => {
  vi.useFakeTimers({now});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const defaults = state.bots[0];
  const local = {instanceId:"engine-a", model:"ollama::qwen"};
  const remote = {instanceId:"engine-b", model:"remote"};
  const thread = { ...defaults, threadId:"local", switchingTo:undefined as string | undefined,
    tasks:[{threadId:"local", modelSelection:local}, {threadId:"remote", modelSelection:remote}] };
  const report = {checkedAt:now, engines:[sample, {...sample,engine:"engine-b",name:"Other",usedPercent:37}]};
  const render = async () => {
    await act(async () => root.render(createElement(AccountQuota)));
    return host.querySelector("button")?.textContent;
  };
  try {
    state.bots[0] = thread;
    state.instances.push({...state.instances[0],instanceId:"engine-b",displayName:"Other"});
    rememberLimits(report);
    vi.mocked(api).mockResolvedValue(report);
    expect(await render()).toBeUndefined();
    thread.switchingTo = "remote";
    expect(await render()).toBe("63%");
    thread.threadId = "remote";
    thread.switchingTo = undefined;
    expect(await render()).toBe("63%");
    Object.assign(state, {newChat:{botId:"a",held:[{type:"setModel",selection:local}]}});
    expect(await render()).toBeUndefined();
    Object.assign(state, {newChat:{botId:"a",held:[]}});
    expect(await render()).toBe("30%");
    expect(defaults.modelSelection.model).toBe("cloud");
  } finally {
    Reflect.deleteProperty(state,"newChat");
    state.bots[0] = defaults;
    state.instances.pop();
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("unmounts a retained compact rail meter and its poll when the viewport becomes a phone", async () => {
  vi.useFakeTimers({now});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const media = Object.assign(new EventTarget(), {matches:false});
  vi.spyOn(window, "matchMedia").mockReturnValue(media as MediaQueryList);
  const report = { checkedAt: now, engines: [sample] };
  rememberLimits(report);
  const read = vi.mocked(api).mockReset().mockResolvedValue(report);
  const host = document.createElement("div");
  const root = createRoot(host);
  const phone = async (matches: boolean) => {
    media.matches = matches;
    await act(async () => { media.dispatchEvent(new Event("change")); });
  };
  try {
    await act(async () => root.render(createElement(AccountQuota)));
    expect(host.querySelector("[data-account-quota]")).not.toBeNull();
    await phone(true);
    expect(host.childElementCount).toBe(0);
    read.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(125_000); });
    expect(read).not.toHaveBeenCalled();
    await phone(false);
    expect(host.querySelector("[data-account-quota]")).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    rememberLimits(null);
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("labels a temporary account hold separately from any measured plan windows", () => {
  const reading = quotaReading({...sample, held:true, blocked:true, usedPercent:100}, now, now);
  expect(reading?.label).toContain("Paused");
  expect(reading?.label).not.toContain("5-hour");
});

it("clears the old account immediately on a sign-in switch with the same instance ID", async () => {
  vi.useFakeTimers({now});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const original = state.instances[0]!;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function PersistentListener() {
    useEngineLimits();
    return null;
  }
  const render = (email: string) => act(async () => {
    state.instances[0] = {...original, snapshot: Object.assign({}, original.snapshot, {account: {email}})};
    root.render(createElement("div", null, createElement(AccountQuota), createElement(PersistentListener)));
  });
  let finish!: (report: unknown) => void;
  let late!: (report: unknown) => void;
  vi.mocked(api).mockReset().mockResolvedValueOnce({checkedAt:now, engines:[sample]})
    .mockImplementationOnce(() => new Promise(resolve => {late = resolve;}))
    .mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
  try {
    await render("first@example.invalid");
    expect(host.querySelector("button")?.textContent).toBe("30%");
    const pending = loadLimits();
    await render("second@example.invalid");
    await act(async () => {
      late({checkedAt:now, engines:[sample]});
      await pending;
    });
    expect(host.querySelector("button")?.textContent).toBe("–");
    await act(async () => finish({checkedAt:now, engines:[{...sample,usedPercent:80}]}));
    expect(host.querySelector("button")?.textContent).toBe("20%");
  } finally {
    state.instances[0] = original;
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("ignores a delayed release from the previous account while the new read is still pending", async () => {
  const read = vi.mocked(api);
  let release!: (value: unknown) => void, refresh!: (value: unknown) => void;
  rememberLimits(null);
  read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { refresh = resolve; }));
  const previous = releaseLimit(sample.engine);
  const current = loadLimits(true);
  release({checkedAt: now, engines: [sample]});
  await previous;
  const during = limitsCheckedAt();
  refresh({checkedAt: now + 1, engines: []});
  await current;
  expect([during, limitsCheckedAt()]).toEqual([0, now + 1]);
});
