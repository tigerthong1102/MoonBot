// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserBusinessReports } from "./BrowserBusinessReports";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api }));
vi.mock("@/state/store-select", () => ({
  useStoreSelector: (select: (state: unknown) => unknown) => select({
    selectedId: "a", bots: [{ id: "a", name: "Alice" }, { id: "b", name: "Bob" }],
  }),
}));
vi.mock("../Select", () => ({ Select: (props: ComponentProps<"select">) => createElement("select", props) }));
vi.mock("../routines/CronScheduleFields", () => ({ CronSchedulePreview: () => null }));
vi.mock("./BusinessBlueprintForm", () => ({ BusinessBlueprintForm: () => null }));
vi.mock("./BusinessOffers", () => ({ BusinessOffers: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const paused = { botId: "a", enabled: false, businessReport: { template: "invoices" }, schedule: { type: "cron" } };
beforeEach(async () => {
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  api.mockReset().mockResolvedValueOnce({ routines: [
    { ...paused, id: "first", name: "First" }, { ...paused, id: "second", name: "Second" },
    { ...paused, id: "active", enabled: true }, { ...paused, id: "different", botId: "b" },
  ] }).mockResolvedValue({ deleted: true });
  await act(async () => { root.render(createElement(BrowserBusinessReports)); });
  expect(host.querySelectorAll("details")).toHaveLength(2);
  api.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function discard(index = 0) {
  const row = host.querySelectorAll("details")[index]!;
  row.open = true;
  act(() => row.querySelector("button")!.click());
  expect(row.hidden).toBe(true);
  return row;
}

it("allows undo without a confirmation or a network mutation and restores keyboard focus", async () => {
  const row = discard();
  const undo = host.querySelector<HTMLButtonElement>('[role="status"] button')!;
  expect(undo.textContent).toBe("Undo");
  expect(document.activeElement).toBe(undo);
  await act(async () => { await vi.advanceTimersByTimeAsync(5_999); });
  act(() => undo.click());
  expect(row.hidden).toBe(false);
  expect(row.open).toBe(true);
  expect(document.activeElement).toBe(row.querySelector("summary"));
  await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
  expect(api).not.toHaveBeenCalled();
});

it("settles each draft independently and deletes only the one left removed", async () => {
  const first = discard();
  discard(1);
  act(() => host.querySelector<HTMLButtonElement>('[role="status"] button')!.click());
  expect(api).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
  expect(api).toHaveBeenCalledExactlyOnceWith("/api/routines/second", { method: "DELETE" });
  expect(host.querySelectorAll("details")).toHaveLength(1);
  expect(first.hidden).toBe(false);
});

it("restores the saved row and shows an error if deletion fails", async () => {
  api.mockRejectedValueOnce(new Error("offline"));
  const row = discard();
  await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
  expect(row.hidden).toBe(false);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("First");
  expect(api).toHaveBeenCalledTimes(1);
});

it("commits a pending removal once on leaving the list", async () => {
  discard();
  act(() => root.render(null));
  await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
  expect(api).toHaveBeenCalledExactlyOnceWith("/api/routines/first", { method: "DELETE" });
});
