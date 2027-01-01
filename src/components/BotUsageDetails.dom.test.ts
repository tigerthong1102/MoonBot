// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/state/api";
import { BotUsageDetails } from "./BotUsageDetails";
import { BrowserUsage } from "./BrowserSettings";

const state = {
  bots: [{ id: "a", name: "Research" }, { id: "b", name: "Writer" }, { id: "z", name: "Hidden", hidden: true }],
  instances: [], selectedId: null,
};
vi.mock("@/state/store-select", async (original) => ({
  ...(await original<typeof import("@/state/store-select")>()),
  useStoreSelector: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock("@/state/api", async (original) => ({ ...(await original<typeof import("@/state/api")>()), api: vi.fn() }));
const node = document.createElement("div");
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  act(() => root.unmount());
  vi.mocked(api).mockReset();
});

const group = (key: string, label: string, input = 10, output = 4) =>
  ({ key, label, turns: 1, input, output, cachedInput: 0, costUsd: null });

it("keeps duplicate names distinct across the web filter and desktop reports, even when the token order changes", async () => {
  root = createRoot(node);
  const original = state.bots;
  const sales = { id: "secret-z", name: "Research", section: "Sales" };
  state.bots = [sales, { id: "secret-a", name: "RESEARCH" }, { id: "solo", name: "Writer" },
    { id: "hidden", name: "Research", hidden: true }, { id: "cloud:remote", name: "Research" }];
  vi.mocked(api).mockResolvedValue({ rows: [] });
  try {
    await act(async () => root.render(createElement(BrowserUsage)));
    const filter = node.querySelector<HTMLSelectElement>("[data-usage-agent]")!;
    expect(Array.from(filter.options).slice(1).map(option => option.textContent)).toEqual(["Research · #2 · Sales", "RESEARCH · #1", "Writer"]);
    await act(async () => {
      filter.value = "secret-z";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(api).toHaveBeenLastCalledWith("/api/web/usage?bot=secret-z");
    state.bots = [...state.bots].reverse();
    const groups = [group("bot:secret-a", "Old", 1), group("bot:secret-z", "Former", 200), group("bot:private", "Never expose")];
    act(() => root.render(createElement(BotUsageDetails, { groups })));
    expect(node.textContent).toMatch(/Research · #2 · Sales.*Private bot.*RESEARCH · #1/);
    expect(node.textContent).not.toMatch(/Old|Former|Never expose|secret-/);
    act(() => root.render(createElement(BotUsageDetails, { groups: [groups[1]!] })));
    expect(node.textContent).toContain("Research · #2 · Sales");
  } finally {
    state.bots = original;
  }
});

it("keeps all agents and historical models, counts cache once and excludes private names", () => {
  root = createRoot(node);
  const groups = [
    { ...group("bot:a", "Former", 21, 6), turns: 2, cachedInput: 8,
      segments: [{ ...group("model:openai/astra", "astra"), cachedInput: 8 }, group("model:openai/mini", "mini", 11, 2)] },
    group("bot:private", "Never expose", 21, 6),
    ...Array.from({length: 6}, (_, i) => group("bot:gone" + i, "Archive " + i, 0, 0)),
  ];
  act(() => root.render(createElement(BotUsageDetails, { groups })));
  const all = node.querySelectorAll("details");
  expect(all.length).toBe(8);
  expect(node.textContent).not.toMatch(/Former|Never expose/);
  expect(all[0].querySelector("summary")?.textContent).toMatch(/Research.*50%.*27 tokens/);
  expect(all[0].textContent).toMatch(/astra.*14 tokens.*8 cached.*mini.*13 tokens/);
  expect(all[7].textContent).toContain("0 tokens");
});

it("uses per-turn cache clamping and keeps a measured zero in a partial tool loop", () => {
  root = createRoot(node);
  const groups = [
    { ...group("bot:a", "A", 600, 0), cachedInput: 250, barTokens: 400, turns: 2 },
    { ...group("bot:b", "B", 0, 0), unmeasuredTurns: 1, hasPartialTokens: true },
  ];
  act(() => root.render(createElement(BotUsageDetails, { groups })));
  expect(node.textContent).toContain("200 cached");
  expect(node.textContent).not.toContain("250 cached");
  expect(node.textContent).toContain("≥ 0 tokens");
});

it("withholds shares for incomplete reports", () => {
  root = createRoot(node);
  const groups = [
    { ...group("bot:a", "A"), turns: 2, unmeasuredTurns: 1 },
    { ...group("bot:b", "B", 0, 0), unmeasuredTurns: 1 },
    { ...group("bot:c", "C", 10, 2), turns: 1, unmeasuredTurns: 1 },
  ];
  act(() => root.render(createElement(BotUsageDetails, { groups })));
  expect(node.textContent).toContain("≥ 14 tokens");
  expect(node.textContent).toContain("1/2");
  expect(node.textContent).toContain("—");
  expect(node.textContent).toContain("≥ 12 tokens");
  expect(node.textContent).not.toMatch(/%|0 tokens/);
});

it("ignores a late reply from the previous agent and never reports missing measurements as zero", async () => {
  root = createRoot(node);
  const reply = (model: string, measured: number) => ({
    rows: [{ provider: "openai", model, messages: 2, measured, input: measured * 10, output: measured * 4 }],
  });
  let finish!: (r: ReturnType<typeof reply>) => void;
  vi.mocked(api).mockResolvedValueOnce(reply("before", 2))
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(reply("actual-writer", 1))
    .mockResolvedValueOnce(reply("unknown", 0));
  await act(async () => root.render(createElement(BrowserUsage)));
  const select = node.querySelector<HTMLSelectElement>("[data-usage-agent]")!;
  expect(select.textContent).not.toContain("Hidden");
  async function pick(value: string) {
    select.value = value;
    await act(async () => { select.dispatchEvent(new Event("change", { bubbles: true })); });
  }
  expect(node.textContent).toContain("before");
  await pick("a");
  expect(node.textContent).not.toContain("before");
  await pick("b");
  await act(async () => finish(reply("late-research", 2)));
  expect(api).toHaveBeenLastCalledWith("/api/web/usage?bot=b");
  expect(node.textContent).not.toContain("late-research");
  expect(node.textContent).toMatch(/actual-writer.*≥ 14 tok.*≥ 10.*≥ 4/);
  await pick("a");
  expect(node.textContent).toContain("0/2");
  expect(node.textContent).not.toContain("0 tok");
});

it("exports blank counts, measured zeros and partial lower bounds separately in web chat CSV", async () => {
  root = createRoot(node);
  const row = { provider: "openai", messages: 2, input: 0, output: 0 };
  vi.mocked(api).mockResolvedValueOnce({ rows: [
    { ...row, model: "unknown", measured: 0 },
    { ...row, model: "zero", measured: 2 },
    { ...row, model: "partial", measured: 1, input: 10, output: 4 },
    { ...row, model: "full", measured: 2, input: 20, output: 8 },
  ] });
  await act(async () => root.render(createElement(BrowserUsage)));
  vi.useFakeTimers();
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:usage");
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    act(() => node.querySelector<HTMLButtonElement>("[data-usage-export]")!.click());
    expect(download).toHaveBeenCalledOnce();
    const csv = await (create.mock.calls[0]![0] as Blob).text();
    expect(csv.split("\r\n").slice(1)).toEqual([
      '"openai","unknown",2,0,,,0,,',
      '"openai","zero",2,2,0,0,0,,',
      '"openai","partial",2,1,≥10,≥4,0,,',
      '"openai","full",2,2,20,8,0,,',
    ]);
  } finally {
    download.mockRestore();
    create.mockRestore();
    vi.useRealTimers();
  }
});
