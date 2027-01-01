// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "@/state/api";
import { ApiQuota } from "./ApiQuota";
import { apiWindow } from "./api-window";
import { BrowserChatMeter, type Model } from "./BrowserChatMeter";
import { quotaText, quotaUsedText } from "./QuotaControl";
import { DesktopTokens } from "./DesktopTokens";

vi.mock("@/state/api", () => ({api: vi.fn()}));
vi.mock("@/state/store", () => ({api: (...args: Parameters<typeof api>) => api(...args)}));
it("keeps remaining and used percentages complementary through half-points and partial edges", () => {
  for (const left of [0, 1, 12.5, 47.5, 87.5, 99, 100]) {
    expect(Number(quotaText(left)) + Number(quotaUsedText(left))).toBe(100);
  }
  expect([quotaUsedText(.2), quotaUsedText(99.8)]).toEqual([">99", "<1"]);
});

const now = 1800000000000;
const model: Model = {
  at: now, model: "current", input: 100, output: 200, measured: 1, cached: 80, calls: 1,
  nanos: 0, searches: 0, priced: 0, reasoning: 0, limits: [
    {unit: "requests", cap: 100, left: 1, until: now+5000},
    {unit: "tokens", cap: 1000, left: 320, until: now+1000},
  ],
};

it("prioritizes token headroom and expires each observation independently", () => {
  const half = apiWindow({ ...model, limits: [{ unit: "tokens", cap: 200, left: 29, until: null }] }, now);
  expect(half?.left).toBe(14.5);
  expect(apiWindow(model, now)).toMatchObject({left:32, unit:"tokens", expires:now+1000});
  expect(apiWindow(model, now+1000)).toMatchObject({left:1, unit:"requests"});
  expect(apiWindow(model, now+5000)).toBeUndefined();
  for (const left of [-1, NaN, 50.5, 1001]) {
    expect(apiWindow({...model, limits:[{...model.limits[1], left}]}, now)).toBeUndefined();
  }
  expect(apiWindow({...model, limits:[{...model.limits[1], until:null}]}, now+360000)).toBeUndefined();
});

it("scopes web limits to the active model and shows exact counts without billing or inference", async () => {
  vi.useFakeTimers({now});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  vi.mocked(api).mockResolvedValue({id:"ledger", since:now-60_000, models:[{...model, model:"other", limits:[]}, {...model, calls:2}]});
  try {
    await act(async () => root.render(createElement(ApiQuota, {advanced:true, onUsage:vi.fn(), provider:"openai", name:"OpenAI", model:"current"})));
    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("32%");
    const percent = button.querySelector("span")!;
    await act(async () => percent.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const close = host.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    expect(close.title).toBe(close.getAttribute("aria-label"));
    close.focus();
    const beforeClose = vi.mocked(api).mock.calls.length;
    await act(async () => {
      percent.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      button.focus();
      percent.click();
    });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.hasAttribute("aria-controls")).toBe(false);
    expect(host.querySelector("[data-quota-panel]")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(vi.mocked(api).mock.calls).toHaveLength(beforeClose);
    await act(async () => button.click());
    expect(host.textContent).toContain("320 / 1,000");
    expect(host.textContent).toContain("300");
    const details = host.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toContain("300 tok");
    expect(details.querySelector("summary")?.textContent).toContain("Key tracked since");
    expect(details.querySelector("summary")?.textContent).toContain("API key · Model");
    expect(details.textContent).not.toContain("StartupBot · Model");
    expect(details.compareDocumentPosition(host.querySelector('strong[role="status"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(details.textContent).toContain("API responses");
    expect(details.textContent).toContain("Responses without prices");
    expect(details.textContent).not.toContain("Responses without token counts");
    expect(host.textContent).toContain("Responses without token counts · 1");
    const reads = vi.mocked(api).mock.calls.length;
    details.querySelector("summary")!.click();
    expect(details.open).toBe(true);
    expect(vi.mocked(api).mock.calls).toHaveLength(reads);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(button.textContent).toBe("1%");
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(button.textContent).toBe("–");
    expect(host.textContent).not.toContain("320 /");
    expect(vi.mocked(api).mock.calls.every(([url]) => url === "/api/web/meter?provider=openai")).toBe(true);
    vi.mocked(api).mockResolvedValue({total: {input:120, output:90, turns:1}, caps: {stops:"unattended", caps:[
      {id:"daily", scope:"server", period:"day", unit:"tokens", used:210, limit:500, resetsAt:now+10000},
      {id:"other", scope:"bot", period:"day", unit:"tokens", used:20, limit:333, resetsAt:now+10000},
    ]}});
    await act(async () => root.render(createElement(DesktopTokens, {refresh:false})));
    const daily = host.querySelector("details")!;
    expect(daily.open).toBe(false);
    expect(daily.querySelector("summary")?.textContent).toContain("210 tok");
    expect(daily.textContent).toContain("120 input");
    expect(daily.textContent).not.toContain("290 / 500");
    expect(host.textContent).toContain("290 / 500");
    const limits = host.querySelector("[data-startupbot-limits]")!;
    expect(limits.textContent).toContain("StartupBot");
    expect(limits.textContent).toContain("58% left");
    expect(limits.compareDocumentPosition(daily) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.textContent).toContain("Unattended work only");
    expect(host.querySelector("time")?.dateTime).toBe(new Date(now + 10_000).toISOString());
    expect(host.textContent).not.toContain("333");
    await act(async () => root.render(createElement(DesktopTokens, {refresh:true})));
    expect(host.textContent).not.toContain("290 / 500");
    const read = vi.mocked(api);
    read.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
      total: { input:0, output:0, turns:1, unmeasuredTurns:1 }
    }).mockResolvedValue({total: { input:90, output:20, turns:2, unmeasuredTurns:1 }, caps: {
      stops:"everything", caps:[{id:"daily",scope:"server",period:"day",unit:"tokens",used:90,limit:100,resetsAt:now+500_000}]
    }});
    await act(async () => root.render(createElement(DesktopTokens, {refresh:false})));
    expect(host.textContent).toBe("");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.textContent).toBe("");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.textContent).toContain("≥ 110 tok");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Everything, including your own messages");
    const toggle = host.querySelector("summary")!;
    await act(async () => toggle.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.querySelector("summary")).toBe(toggle);
    expect(host.querySelector("details")?.open).toBe(true);
    read.mockResolvedValueOnce({total:{input:90,output:20,turns:2}});
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.textContent).toContain("≥ 110 tok");
    read.mockResolvedValueOnce({total:{input:90,output:20,turns:2,unmeasuredTurns:0}});
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.textContent).not.toContain("≥");
    expect(host.textContent).toContain("110 tok");
    read.mockResolvedValueOnce({total:{input:0,output:0,turns:1,unmeasuredTurns:0}});
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.textContent).toContain("0 tok");
    await act(async () => root.render(createElement(DesktopTokens, {refresh:false, compact:true})));
    expect(host.textContent).toContain("StartupBot");
    expect(host.textContent).toContain("0 tok");
    expect(host.querySelector("details")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("does not reveal previous counters or read the balance while revalidating an opened panel", async () => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const read = vi.mocked(api);
  read.mockReset();
  let finish!: (value: unknown) => void;
  read.mockResolvedValueOnce({ id: "first", models: [model] });
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  read.mockResolvedValue({ ledger:"second", amounts: [{currency: "USD", kind: "credit", value: 12}] });
  try {
    await act(async () => root.render(createElement(ApiQuota, {advanced:true, onUsage:vi.fn(), provider: "openrouter", name: "OpenRouter", model: "current" })));
    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("32%");
    await act(async () => button.click());
    expect(host.textContent).not.toContain("320 / 1,000");
    expect([...host.querySelectorAll("h2 bdi")].map(part => part.textContent)).toEqual(["OpenRouter", "current"]);
    expect(host.querySelector('[role="status"]')?.getAttribute("aria-busy")).toBe("true");
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Checking…");
    expect(host.textContent).not.toContain("Checking plan usage");
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { finish({ id: "second", models: [] }); });
    expect(button.textContent).toBe("–");
    expect(host.querySelector("time")?.dateTime).toBe(new Date(now).toISOString());
    expect(read.mock.calls.map(([path]) => path)).toEqual([
      "/api/web/meter?provider=openrouter", "/api/web/meter?provider=openrouter", "/api/web/balance?provider=openrouter",
    ]);
    read.mockResolvedValueOnce({});
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(button.textContent).toBe("–");
    expect(read).toHaveBeenCalledTimes(4);
    expect(host.querySelector("time")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("shows the current model in Settings without a ring or a second request and expires stale windows", async () => {
  vi.useFakeTimers({now});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const media = Object.assign(new EventTarget(), { matches: true });
  vi.spyOn(window, "matchMedia").mockReturnValue(media as MediaQueryList);
  const other = {...model, model:"other", input:800, limits:[]};
  vi.mocked(api).mockClear().mockResolvedValue({id:"ledger", since:now-60_000, all:{...model, input:900, output:400, measured:2, calls:3}, models:[other, {...model, calls:2}]});
  const render = (name: string) => root.render(createElement(BrowserChatMeter, {id:"openai", model:name, settings:true}));
  const usage = () => host.querySelector("[data-settings-usage]")?.textContent;
  try {
    await act(async () => root.render(createElement(BrowserChatMeter, {id:"openai", model:"current"})));
    expect(host.childElementCount).toBe(0);
    expect(api).not.toHaveBeenCalled();
    await act(async () => render("current"));
    expect(host.querySelector("[data-account-quota]")).toBeNull();
    expect(usage()).toContain("32%");
    expect(usage()).toContain("Reset");
    expect(usage()).toContain("≥ 300");
    const detailsLabel = () => host.querySelector("[data-chat-meter-toggle]")?.getAttribute("aria-label");
    expect(detailsLabel()).toBe("Details · current");
    await act(async () => render("other"));
    expect(detailsLabel()).toBe("Details · other");
    expect(usage()).toContain("1,000");
    expect(usage()).not.toContain("%");
    await act(async () => render("unseen"));
    expect(usage()).toContain("unseen");
    expect(usage()).toContain("No token count");
    expect(host.querySelector("[data-key-tokens]")?.textContent).toContain("All models on this key · ≥ 1,300 tokens");
    expect(usage()).not.toContain("%");
    await act(async () => render("current"));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(usage()).toContain("1%");
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(usage()).not.toContain("%");
    expect(usage()).not.toContain("Reset");
    expect(usage()).toContain("≥ 300");
    expect(api).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it.each([
  { settings: false, measured: 2, priced: 2 },
  { settings: false, measured: 1, priced: 1 },
  { settings: false, measured: 2, priced: 0 },
  { settings: true, measured: 2, priced: 2 },
  { settings: true, measured: 0, priced: 2 },
])("shows key-wide totals with one model selected (%o)", async ({ settings, measured, priced }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const media = Object.assign(new EventTarget(), { matches: false });
  const screen = vi.spyOn(window, "matchMedia").mockReturnValue(media as MediaQueryList);
  const host = document.createElement("div");
  const root = createRoot(host);
  const models = ["alpha", "beta"].map((name, i) => ({
    ...model, model: name, limits: [], measured: Number(i < measured),
    priced: Number(i < priced), nanos: i < priced ? (i ? 9 : 1) * 1e9 : 0,
  }));
  vi.mocked(api).mockReset().mockResolvedValue({ id: "shared", models, all: {
    ...model, input: 100 * measured, output: 200 * measured, calls: 2, measured, cached: 80 * measured,
    priced, nanos: models.reduce((sum, m) => sum + m.nanos, 0),
  } });
  try {
    await act(async () => root.render(createElement(BrowserChatMeter, { id: "openai", model: "alpha", settings })));
    const toggle = host.querySelector("[data-chat-meter-toggle]")!;
    expect(toggle.textContent).toContain(priced === 2 ? "10.00" : priced ? "1.00" : "600");
    expect(toggle.getAttribute("aria-label")).toMatch(/ · All models on this key$/);
    expect(host.textContent?.match(/All models on this key/g)).toHaveLength(1);
    if (!settings || !measured) expect(toggle.textContent).toContain("All models on this key");
  } finally {
    await act(async () => root.unmount());
    screen.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("refreshes Settings after switching tabs and ignores a superseded key balance", async () => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const switchTab = (state: DocumentVisibilityState) => act(async () => {
    visibility.mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const read = vi.mocked(api);
  read.mockReset();
  let finish!: (value: unknown) => void;
  const ledger = (id: string, output: number) => {
    const row = {...model, output};
    return {id, since: now, models: [row], all: row};
  };
  read.mockResolvedValueOnce(ledger("before", 200))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(ledger("new", 900))
    .mockResolvedValueOnce({ledger:"new",amounts:[{kind:"credit", currency:"USD", value:7}]})
    .mockResolvedValueOnce(ledger("new", 900))
    .mockRejectedValueOnce(new Error("offline"));
  try {
    await act(async () => root.render(createElement(BrowserChatMeter, {settings:true, id:"openrouter", model:"current"})));
    expect(host.textContent).toContain("300 tokens");
    await switchTab("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(read).toHaveBeenCalledTimes(2);
    await switchTab("visible");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(read).toHaveBeenCalledTimes(4);
    await act(async () => finish({ledger:"before",amounts:[{kind:"credit", currency:"USD", value:42}]}));
    expect(host.textContent).toContain("1,000 tokens");
    expect(host.textContent).toContain("7.00");
    expect(host.textContent).not.toContain("42.00");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(read).toHaveBeenCalledTimes(5); // unchanged usage must not poll the provider
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.textContent).not.toContain("1,000 tokens");
    expect(host.textContent).not.toContain("7.00");
    expect(read).toHaveBeenCalledTimes(6);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("preserves an estimate draft only when the active ledger still matches on return", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const read = vi.mocked(api);
  const first = {id:"A", since:now, all:model, models:[model]};
  read.mockReset().mockResolvedValueOnce(first).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(first).mockResolvedValue({...first, id:"B"});
  const switchTab = (state: DocumentVisibilityState) => act(async () => {
    visibility.mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  try {
    await act(async () => root.render(createElement(BrowserChatMeter, {settings:true, id:"openai", model:"current"})));
    await act(async () => host.querySelector<HTMLButtonElement>("[data-chat-meter-toggle]")!.click());
    const edit = [...host.querySelectorAll("button")].find(b => b.textContent === "Estimate remaining balance");
    await act(async () => edit!.click());
    const input = host.querySelector("input")!;
    input.value = "123";
    await act(async () => { input.dispatchEvent(new Event("input", {bubbles:true})); });
    await switchTab("hidden");
    await switchTab("visible");
    expect(host.querySelector("input")).toBeNull();
    expect(host.textContent).not.toContain("300 tokens");
    await switchTab("hidden");
    expect(host.querySelector("[data-chat-meter]")?.hasAttribute("inert")).toBe(true);
    await switchTab("visible");
    expect(host.querySelector("input")?.value).toBe("123");
    await switchTab("hidden");
    await switchTab("visible");
    expect(host.querySelector("input")).toBeNull();
    expect(host.querySelector("[data-chat-meter]")?.hasAttribute("inert")).toBe(false);
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("hides the old key during focus-only revalidation of a visible window", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const read = vi.mocked(api);
  let finish!: (value: unknown) => void;
  read.mockReset().mockResolvedValueOnce({id:"A", since:now, all:model, models:[model]})
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  try {
    await act(async () => root.render(createElement(BrowserChatMeter, {settings:true, id:"openai", model:"current"})));
    expect(host.textContent).toContain("300 tokens");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(host.querySelector("[data-chat-meter]")?.hasAttribute("inert")).toBe(true);
    const updated = {...model, input:800};
    await act(async () => finish({id:"B", since:now, all:updated, models:[updated]}));
    expect(host.querySelector("[data-chat-meter]")?.hasAttribute("inert")).toBe(false);
    expect(host.textContent).toContain("1,000 tokens");
    expect(host.textContent).not.toContain("300 tokens");
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("revalidates the sidebar and the model picker when a visible window regains focus", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const read = vi.mocked(api);
  const first = {id:"A", since:now, all:model, models:[model]};
  const other = {...model, input:800, limits:[]};
  const next = {id:"B", since:now, all:other, models:[other]};
  try {
    for (const picker of [false, true]) {
      let finish!: (data: unknown) => void;
      read.mockReset().mockResolvedValueOnce(first);
      if (!picker) {
        read.mockResolvedValueOnce(first).mockResolvedValueOnce({ledger:"A",amounts:[{kind:"credit",currency:"USD",value:12}]});
      }
      read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({ amounts: [] });
      await act(async () => root.render(picker
        ? createElement(BrowserChatMeter, {id:"openai", model:"current"})
        : createElement(ApiQuota, {advanced:true, onUsage:vi.fn(), provider:"openrouter", name:"OpenRouter", model:"current"})));
      await act(async () => host.querySelector("button")!.click());
      expect(host.textContent).toContain("320 / 1,000");
      if (!picker) expect(host.textContent).toContain("12.00");
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      if (picker) expect(host.querySelector("[data-chat-meter]")?.hasAttribute("inert")).toBe(true);
      else {
        expect(host.textContent).not.toContain("320 / 1,000");
        expect(host.textContent).not.toContain("12.00");
      }
      await act(async () => finish(next));
      expect(host.textContent).toContain("1,000");
      expect(host.textContent).not.toContain("320 / 1,000");
      expect(host.textContent).not.toContain("12.00");
      await act(async () => root.render(null));
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("suspends daily token reads while hidden and aborts the background read on close", async () => {
  vi.useFakeTimers({now});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const host = document.createElement("div");
  const root = createRoot(host);
  const read = vi.mocked(api);
  read.mockReset().mockResolvedValue({total:{input:10, output:20, turns:1}});
  try {
    await act(async () => root.render(createElement(DesktopTokens, {refresh:false})));
    expect(host.textContent).toContain("30 tok");
    await act(async () => {
      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(read).toHaveBeenCalledTimes(1);
    read.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => {
      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]?.[1]).toMatchObject({background:true, timeoutMs:15_000});
    const signal = read.mock.calls[1]?.[1]?.signal;
    await act(async () => root.render(null));
    expect(signal?.aborted).toBe(true);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("never pairs usage with a provider balance from another ledger", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const meter = {id:"A", since:now, models:[model], all:model};
  const read = vi.mocked(api).mockReset().mockImplementation(async path =>
    String(path).includes("/balance") ? {ledger:"B", amounts:[{currency:"USD", kind:"credit", value:98.72}]} : meter);
  try {
    await act(async () => root.render(createElement(ApiQuota, {advanced:true, onUsage:vi.fn(), provider:"openrouter", name:"OpenRouter", model:"current"})));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).not.toContain("98.72");
    expect(host.textContent).not.toContain("300 tok");
    await act(async () => root.render(createElement(BrowserChatMeter, {settings:true, id:"openrouter", model:"current"})));
    await act(async () => host.querySelector<HTMLButtonElement>("[data-chat-meter-toggle]")!.click());
    expect(read.mock.calls.filter(([path]) => String(path).includes("/balance"))).toHaveLength(4);
    expect(host.textContent).not.toContain("98.72");
    expect(host.textContent).not.toContain("300 tok");
    expect(host.textContent).not.toContain("320 / 1,000");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("recovers one consistent pair after an API key changes between reads", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const before = {id:"A", since:now, models:[model], all:model};
  const row = {...model, input:800, calls:2};
  const after = {id:"B", since:now, models:[row], all:row};
  const amounts = [{currency:"USD", kind:"credit", value:21.75}];
  const read = vi.mocked(api).mockReset().mockResolvedValueOnce(before)
    .mockResolvedValueOnce({ledger:"B", amounts}).mockResolvedValueOnce(after).mockResolvedValueOnce({ledger:"B", amounts});
  try {
    await act(async () => root.render(createElement(BrowserChatMeter, {settings:true, id:"openrouter", model:"current"})));
    await act(async () => host.querySelector<HTMLButtonElement>("[data-chat-meter-toggle]")!.click());
    expect(read).toHaveBeenCalledTimes(4);
    expect(host.textContent).toContain("21.75");
    expect(host.textContent).toContain("≥ 1,000 tokens");
    expect(host.textContent).toContain("≥ 800");
    expect(host.textContent).toContain("≥ 200");
    expect(host.textContent).not.toContain("300 tokens");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("shows exhausted calls and their own reset in Simple mode until the request window expires", async () => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const row: Model = { ...model, limits: [
    { unit: "requests", cap: 100, left: 0, until: now + 1_000 },
    { unit: "tokens", cap: 1_000, left: 900, until: now + 5_000 },
  ] };
  vi.mocked(api).mockReset().mockResolvedValue({ id: "A", since: now, models: [row], all: row });
  try {
    await act(async () => root.render(createElement(ApiQuota, { advanced: false, onUsage: vi.fn(), provider: "openai", name: "OpenAI", model: "current" })));
    const ring = host.querySelector("button")!;
    expect(ring.dataset.accountQuota).toBe("out");
    expect(ring.textContent).toBe("0%");
    await act(async () => ring.click());
    expect(host.querySelector('[role="status"]')?.textContent).toContain("calls · 0% left");
    expect(apiWindow(row, now)?.reset).toBe(now + 1_000);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(ring.textContent).toBe("90%");
    expect(ring.dataset.accountQuota).toBe("fine");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("offers a compact allowance and a route to usage in Simple mode", async () => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const onUsage = vi.fn();
  vi.mocked(api).mockReset().mockResolvedValue({id:"A", since:now, models:[model], all:model});
  try {
    await act(async () => root.render(createElement(ApiQuota, {advanced:false, onUsage, provider:"openai", name:"OpenAI", model:"current"})));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain("32%");
    expect(host.textContent).toContain("Reset");
    expect(host.querySelector("details")).toBeNull();
    expect(host.textContent).not.toContain("320 / 1,000");
    expect(host.textContent).toContain("API key · Model");
    expect(host.textContent).not.toContain("StartupBot · Model");
    expect(host.textContent).toContain("300 tok");
    expect(host.textContent).not.toContain("API responses");
    const usage = [...host.querySelectorAll("button")].find(b => b.textContent === "Usage")!;
    await act(async () => usage.click());
    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(host.querySelector("[data-quota-panel]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([401, 403, 404, 428, 503])("discards disconnected usage in both views but keeps measured counts during a provider outage (%i)", async status => {
  vi.useFakeTimers({now});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const meter = {id:"A", since:now, models:[model], all:model};
  const read = vi.mocked(api).mockReset().mockImplementation(async path => {
    if (String(path).includes("/balance")) throw Object.assign(new Error("unavailable"), {status});
    return meter;
  });
  try {
    await act(async () => root.render(createElement(ApiQuota, {advanced:true, onUsage:vi.fn(), provider:"openrouter", name:"OpenRouter", model:"current"})));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent?.includes("320 / 1,000")).toBe(status === 503);
    expect(host.textContent?.includes("300 tok")).toBe(status === 503);
    await act(async () => root.render(createElement(BrowserChatMeter, {settings:true, id:"openrouter", model:"current"})));
    await act(async () => host.querySelector<HTMLButtonElement>("[data-chat-meter-toggle]")!.click());
    expect(read.mock.calls.filter(([path]) => String(path).includes("/balance"))).toHaveLength(2);
    expect(host.textContent?.includes("320 / 1,000")).toBe(status === 503);
    expect(host.textContent?.includes("300 tok")).toBe(status === 503);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([
  {changed:false, status:404}, {changed:true, status:404},
  {changed:false, status:200}, {changed:true, status:200},
])("honors a late key change after closing unless superseded (changed=$changed, status=$status)", async ({changed, status}) => {
  vi.useFakeTimers({now});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const first = {id:"A", since:now, models:[model], all:model};
  const next = {...first, id:"B", models:[{...model, limits:[{unit:"tokens", cap:100, left:55, until:now+5000}]}]};
  let finish!: () => void;
  const apiRead = vi.mocked(api).mockReset().mockResolvedValueOnce(first).mockResolvedValueOnce(first)
    .mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => status === 404 ? reject(Object.assign(new Error("Disconnected"), {status}))
        : resolve({ledger: "B", amounts: []});
    }));
  try {
    const show = (activity:string) => createElement(ApiQuota, {advanced:true, onUsage:vi.fn(), provider:"openrouter", name:"OpenRouter", model:"current", activity});
    await act(async () => root.render(show("first")));
    const ring = host.querySelector("button")!;
    await act(async () => ring.click());
    await act(async () => ring.click());
    expect(ring.getAttribute("aria-expanded")).toBe("false");
    expect(ring.textContent).toBe("32%");
    if (changed) {
      apiRead.mockResolvedValueOnce(next);
      await act(async () => root.render(show("second")));
      expect(ring.textContent).toBe("55%");
    }
    await act(async () => finish());
    expect(ring.textContent).toBe(changed ? "55%" : "–");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
