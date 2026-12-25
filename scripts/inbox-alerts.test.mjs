// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { messageAlerts } from "../cloudflare/control-plane/inbox/public/inbox-alerts.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture() {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const banner = document.createElement("button");
  const open = vi.fn();
  const alerts = messageAlerts({
    el: id => id === "message-alert" ? banner : document.createElement("input"),
    name: room => room.id, open, t: key => key,
  });
  alerts.identify("test-owner");
  const update = (here, other) => alerts.update([
    { id: "current", lastSeq: here, lastMine: 0 },
    { id: "other", lastSeq: other, lastMine: 0 },
  ], "current");
  update(1, 1);
  return { alerts, banner, open, update };
}

it("keeps the active conversation clear when a visible webview lacks focus", () => {
  const { banner, update } = fixture();
  update(2, 1);
  expect(banner.hidden).toBe(true);
  expect(banner.textContent).toBe("");
});

it("still opens another conversation if both received messages", () => {
  const { banner, update, open } = fixture();
  vi.spyOn(window, "focus").mockImplementation(() => {});
  update(2, 2);
  expect(banner.hidden).toBe(false);
  expect(banner.textContent).toContain("other");
  update(3, 2);
  expect(banner.hidden).toBe(false);
  banner.click();
  expect(open).toHaveBeenCalledWith("other");
  expect(banner.hidden).toBe(true);
});

it("keeps the system notification for an unfocused window without covering the chat", () => {
  const notification = vi.fn(function () { this.close = vi.fn(); });
  notification.permission = "granted";
  vi.stubGlobal("Notification", notification);
  const { banner, update } = fixture();
  update(2, 1);
  expect(notification).toHaveBeenCalledOnce();
  expect(banner.hidden).toBe(true);
});
