import { afterEach, expect, it, vi } from "vitest";
import { blockedPeopleSync, inboxStatus, readInboxProfile } from "../cloudflare/control-plane/inbox/public/inbox-status.js";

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

it.each([new TypeError("offline"), { status: 502 }, { status: 503 }, { status: 504 }])(
  "recovers from one transient profile failure %j",
  async error => {
    vi.useFakeTimers();
    const read = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce({ id: "member" });
    const pending = readInboxProfile(read);
    await vi.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toEqual({ id: "member" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it.each([401, 403, 429])("does not retry a profile response with status %i", async status => {
  const read = vi.fn().mockRejectedValue({ status });
  await expect(readInboxProfile(read)).rejects.toEqual({ status });
  expect(read).toHaveBeenCalledTimes(1);
});

it("aborts stalled profile reads before the native readiness timeout and stops after one retry", async () => {
  vi.useFakeTimers();
  const read = vi.fn(signal => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const result = expect(readInboxProfile(read)).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(12000);
  await result;
  expect(read).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("waits out a dropped read and distinguishes reconnection from a failed action", () => {
  vi.useFakeTimers();
  const el = {textContent:""};
  const notices = inboxStatus(el);
  notices.reconnecting("Reconnecting…");
  vi.advanceTimersByTime(2500);
  notices.restored();
  vi.advanceTimersByTime(4000);
  expect(el.textContent).toBe("");
  notices.reconnecting("Reconnecting…");
  vi.advanceTimersByTime(2500);
  notices.reconnecting("Reconnecting…");
  vi.advanceTimersByTime(800);
  expect(el.textContent).toBe("Reconnecting…");
  notices.restored();
  expect(el.textContent).toBe("");
  notices.reconnecting("Reconnecting…");
  notices.show("Check your draft", true);
  vi.advanceTimersByTime(5000);
  notices.restored();
  expect(el.textContent).toBe("Check your draft");
});
