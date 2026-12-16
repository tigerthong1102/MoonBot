import { afterEach, expect, it, vi } from "vitest";
import { inboxStatus } from "../cloudflare/control-plane/inbox/public/inbox-status.js";

afterEach(() => vi.useRealTimers());

it("clears an interrupted poll on recovery without clearing a newer message", () => {
  const element = { textContent: "" };
  const notices = inboxStatus(element);
  notices.interrupted("Retry");
  expect(element.textContent).toBe("Retry");
  notices.restored();
  expect(element.textContent).toBe("");
  notices.interrupted("Retry");
  notices.show("Retry", true);
  notices.restored();
  expect(element.textContent).toBe("Retry");
});

it("keeps a pending foreground notice and its expiry through a failed background read", () => {
  vi.useFakeTimers();
  const element = { textContent: "" };
  const notices = inboxStatus(element);
  notices.show("Invited");
  notices.interrupted("Retry");
  notices.restored();
  expect(element.textContent).toBe("Invited");
  vi.advanceTimersByTime(4500);
  expect(element.textContent).toBe("");
});
