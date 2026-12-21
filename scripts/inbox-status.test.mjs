import { afterEach, expect, it, vi } from "vitest";
import { blockedPeopleSync, inboxStatus } from "../cloudflare/control-plane/inbox/public/inbox-status.js";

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

it("refreshes an open blocked list across devices without replacing identical rows or showing late results", async () => {
  let user = {id: "a"}, open = false;
  const people = [{id: "b", email: "sample@example.test"}];
  const read = vi.fn().mockResolvedValue({people}), render = vi.fn();
  const sync = blockedPeopleSync({current: () => user, open: () => open, read, render});
  await sync();
  expect(read).not.toHaveBeenCalled();
  open = true;
  await sync();
  await sync();
  expect(render).toHaveBeenCalledTimes(1);
  let release;
  read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const pending = sync();
  read.mockResolvedValueOnce({people: []});
  await sync();
  release({people});
  await pending;
  expect(render).toHaveBeenLastCalledWith([]);
  const previous = sync();
  user = {id: "c"};
  await previous;
  expect(render).toHaveBeenCalledTimes(2);
  const closing = sync();
  open = false;
  await closing;
  expect(render).toHaveBeenCalledTimes(2);
});
