// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api, ApiError } from "@/state/api";
import type { AiTwinLesson, AiTwinProfile } from "../../shared/ai-twin";
import { AiTwinLessons } from "./AiTwinLessons";

vi.mock("@/state/api", async (load) => ({ ...await load<object>(), api: vi.fn() }));

it("shows approved aliases when editing and sends them only on save", async () => {
  const twin: AiTwinProfile = { id: "twin", name: "Twin", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 };
  const lesson: AiTwinLesson = { id: "lesson", question: "When?", aliases: ["What\ntime?"], answer: "Tomorrow.", source: "owner", updatedAt: 0 };
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const button = (text: string) => [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === text)!;
  try {
    await act(async () => root.render(createElement(AiTwinLessons, { twin, lessons: [lesson], changed: vi.fn(), refresh: vi.fn() })));
    await act(async () => button("Private lessons").click());
    await act(async () => button("Edit lesson").click());
    const disclosure = button("Advanced");
    const panel = document.getElementById(disclosure.getAttribute("aria-controls")!)!;
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hasAttribute("hidden")).toBe(true);
    await act(async () => disclosure.click());
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hasAttribute("hidden")).toBe(false);
    expect([...host.querySelectorAll("textarea")].some(node => node.value === "What time?")).toBe(true);
    expect(api).not.toHaveBeenCalled();
    vi.mocked(api).mockRejectedValueOnce(new ApiError("twin_lesson_empty", 400, { error: "twin_lesson_empty" }));
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Each question needs at least one letter or number.");
    vi.mocked(api).mockRejectedValueOnce(new ApiError("twin_alias_migration_required", 409, { error: "twin_alias_migration_required" }));
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Your existing Twin data needs an update");
    vi.mocked(api).mockResolvedValueOnce({ twin, creationEpoch: "initial", lessons: [lesson] });
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(JSON.parse(String(vi.mocked(api).mock.calls[2]![1]?.body)).aliases).toEqual(["What time?"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.mocked(api).mockReset();
  }
});
