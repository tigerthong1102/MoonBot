// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { keepGuestDraft, takeGuestDraft } from "./browser-guest";

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});
it("restores the pending text once in this tab for the bound session", () => {
  localStorage.setItem("startupbot.web.session", "A");
  keepGuestDraft("A", "My private draft");
  expect(takeGuestDraft()).toBe("My private draft");
  expect(takeGuestDraft()).toBeUndefined();
});
it("discards pending text on another account or an expired handoff", () => {
  vi.useFakeTimers();
  keepGuestDraft("A", "discard this");
  localStorage.setItem("startupbot.web.session", "B");
  expect(takeGuestDraft()).toBeUndefined();
  localStorage.setItem("startupbot.web.session", "A");
  expect(takeGuestDraft()).toBeUndefined();
  keepGuestDraft("A", "discard this too");
  vi.advanceTimersByTime(300001);
  expect(takeGuestDraft()).toBeUndefined();
});

it("requires the verified account even when the storage marker is stale", () => {
  localStorage.setItem("startupbot.web.session", "A");
  keepGuestDraft("A", "Not for B");
  expect(takeGuestDraft("B")).toBeUndefined();
  expect(takeGuestDraft("A")).toBeUndefined();
});
