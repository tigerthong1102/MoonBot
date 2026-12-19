// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "@/state/api";
import type { AiTwinView } from "../../shared/ai-twin";
import { AiTwinControls } from "./AiTwinControls";

vi.mock("@/state/api", async (load) => ({ ...await load<object>(), api: vi.fn() }));

it("isolates the exact group mention from right-to-left instructions and keeps it on one line", async () => {
  const host = document.createElement("div");
  host.dir = "rtl";
  document.body.append(host);
  const root = createRoot(host);
  const view: AiTwinView = { twin: { id: "twin", name: "Twin", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 },
    creationEpoch: "initial", controls: { sourceIds: [], delegations: [], phone: false }, lessons: [] };
  vi.mocked(api).mockResolvedValueOnce({ conversations: [], rooms: [], examples: [] });
  try {
    await act(async () => root.render(createElement(AiTwinControls, { view, changed: vi.fn(), refresh: vi.fn(), reviewExample: vi.fn() })));
    await act(async () => [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === "Sources and access")!.click());
    const mentions = [...host.querySelectorAll('bdi[dir="ltr"]')].filter(node => node.textContent === "@AI Twin");
    expect(mentions).toHaveLength(1);
    expect(mentions[0].classList.contains("whitespace-nowrap")).toBe(true);
    expect(mentions[0].closest("p")?.textContent?.split("@AI Twin")).toHaveLength(2);
  } finally { await act(async () => root.unmount()); host.remove(); vi.mocked(api).mockReset(); }
});

it("identifies a source whose evidence could not be checked", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const view: AiTwinView = { twin: { id: "twin", name: "Twin", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 },
    creationEpoch: "initial", controls: { sourceIds: ["one"], delegations: [], phone: false }, lessons: [] };
  vi.mocked(api).mockResolvedValueOnce({ conversations: [{ id: "one", label: "Private chat" }], rooms: [], examples: [], incompleteSources: ["one"] });
  try {
    await act(async () => root.render(createElement(AiTwinControls, { view, changed: vi.fn(), refresh: vi.fn(), reviewExample: vi.fn() })));
    await act(async () => [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === "Sources and access")!.click());
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Private chat");
    expect(host.textContent).toContain("Suggestions are paused");
  } finally { await act(async () => root.unmount()); host.remove(); vi.mocked(api).mockReset(); }
});

it("shows source questions that have conflicting answers without offering an answer to teach", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const view: AiTwinView = { twin: { id: "twin", name: "Twin", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 },
    creationEpoch: "initial", controls: { sourceIds: [], delegations: [], phone: false }, lessons: [] };
  vi.mocked(api).mockResolvedValueOnce({ conversations: [], rooms: [], examples: [], conflictingQuestions: ["Hạn thanh toán?"] });
  try {
    await act(async () => root.render(createElement(AiTwinControls, { view, changed: vi.fn(), refresh: vi.fn(), reviewExample: vi.fn() })));
    const button = [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === "Sources and access");
    expect(button).toBeTruthy();
    await act(async () => button!.click());
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Hạn thanh toán?");
    expect([...host.querySelectorAll("button")].some(node => node.textContent?.trim() === "Review as a lesson")).toBe(false);
  } finally { await act(async () => root.unmount()); host.remove(); vi.mocked(api).mockReset(); }
});

it("reloads the open learning panel when a lesson review is rejected", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const view: AiTwinView = { twin: { id: "twin", name: "Twin", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 },
    creationEpoch: "initial", controls: { sourceIds: [], delegations: [], phone: false }, lessons: [] };
  const props = { view, changed: vi.fn(), refresh: vi.fn(), reviewExample: vi.fn() };
  vi.mocked(api).mockResolvedValueOnce({ conversations: [], rooms: [], examples: [{ thread: "personal", message: "one", text: "Approved fixture answer." }] })
    .mockResolvedValueOnce({ conversations: [], rooms: [], examples: [], conflictingQuestions: ["Hạn thanh toán?"] });
  try {
    await act(async () => root.render(createElement(AiTwinControls, { ...props, learningRefresh: 0 })));
    const button = [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === "Sources and access")!;
    await act(async () => button.click());
    expect(host.textContent).toContain("Approved fixture answer.");
    await act(async () => root.render(createElement(AiTwinControls, { ...props, learningRefresh: 1 })));
    expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Hạn thanh toán?");
    expect(host.textContent).not.toContain("Approved fixture answer.");
  } finally { await act(async () => root.unmount()); host.remove(); vi.mocked(api).mockReset(); }
});

it("keeps sources identifiable and removable while source labels are unavailable", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const view: AiTwinView = { twin: { id: "twin", name: "Twin", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 },
    creationEpoch: "initial", controls: { sourceIds: ["one", "two"], delegations: [], phone: false }, lessons: [] };
  vi.mocked(api).mockImplementationOnce(() => new Promise(() => {}));
  try {
    await act(async () => root.render(createElement(AiTwinControls, { view, changed: vi.fn(), refresh: vi.fn(), reviewExample: vi.fn() })));
    await act(async () => [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === "Sources and access")!.click());
    const removals = [...host.querySelectorAll("button")].filter(node => node.textContent?.trim() === "Stop learning");
    expect(removals).toHaveLength(2);
    expect(removals.every(button => !button.disabled)).toBe(true);
    expect(host.textContent).toContain("(one)");
    expect(host.textContent).toContain("(two)");
  } finally { await act(async () => root.unmount()); host.remove(); vi.mocked(api).mockReset(); }
});

it("keeps known source names while refreshing but removes stale suggestions", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const view: AiTwinView = { twin: { id: "twin", name: "Twin", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 },
    creationEpoch: "initial", controls: { sourceIds: ["one"], delegations: [], phone: false }, lessons: [] };
  const props = { view, changed: vi.fn(), refresh: vi.fn(), reviewExample: vi.fn() };
  vi.mocked(api).mockResolvedValueOnce({ conversations: [{ id: "one", label: "Named source" }], rooms: [], examples: [{ thread: "one", message: "m", text: "Stale fixture answer." }] })
    .mockImplementationOnce(() => new Promise(() => {}));
  try {
    await act(async () => root.render(createElement(AiTwinControls, { ...props, learningRefresh: 0 })));
    await act(async () => [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === "Sources and access")!.click());
    expect(host.textContent).toContain("Stale fixture answer.");
    await act(async () => root.render(createElement(AiTwinControls, { ...props, learningRefresh: 1 })));
    expect(host.textContent).toContain("Named source");
    expect(host.textContent).not.toContain("Stale fixture answer.");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Refreshing learning suggestions");
  } finally { await act(async () => root.unmount()); host.remove(); vi.mocked(api).mockReset(); }
});

it("clears learned style after a failed refresh while keeping source labels", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const view: AiTwinView = { twin: { id: "twin", name: "Twin", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 },
    creationEpoch: "initial", controls: { sourceIds: ["one"], delegations: [], phone: false }, lessons: [] };
  const props = { view, changed: vi.fn(), refresh: vi.fn(), reviewExample: vi.fn() };
  vi.mocked(api).mockResolvedValueOnce({ conversations: [{ id: "one", label: "Named source" }], rooms: [], examples: [], style: { samples: 37, typicalWords: 19, frequentlyUsesLists: false, frequentlyAsksQuestions: false } })
    .mockRejectedValueOnce(new Error("offline"));
  try {
    await act(async () => root.render(createElement(AiTwinControls, { ...props, learningRefresh: 0 })));
    await act(async () => [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === "Sources and access")!.click());
    expect(host.textContent).toContain("37");
    await act(async () => root.render(createElement(AiTwinControls, { ...props, learningRefresh: 1 })));
    expect(host.textContent).toContain("Named source");
    expect(host.textContent).not.toContain("37");
  } finally { await act(async () => root.unmount()); host.remove(); vi.mocked(api).mockReset(); }
});
