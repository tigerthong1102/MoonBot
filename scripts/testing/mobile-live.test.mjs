import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeLive } from "../../apps/ai-pilot/native-live.mjs";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function subscribe(authorize, preview = false) {
  const live = nativeLive(() => 0);
  const res = Object.assign(new EventEmitter(), { writeHead: vi.fn(), write: vi.fn(), end: vi.fn() });
  const result = live.events("alice", res, authorize, preview);
  return { live, res, result, frames: () => res.write.mock.calls.map(([chunk]) => chunk) };
}

it("keeps idle desktop and mobile readers current without repeated snapshots", async () => {
  const authorize = vi.fn(async () => true);
  const { live, res, result, frames } = subscribe(authorize);
  await vi.advanceTimersByTimeAsync(150_000);
  expect(authorize).toHaveBeenCalledTimes(4);
  expect(frames().filter(s => s.startsWith(":"))).toHaveLength(10);
  expect(frames().filter(s => s.includes('"hello"'))).toHaveLength(1);
  expect(res.end).not.toHaveBeenCalled();
  live.changed("alice");
  await vi.advanceTimersByTimeAsync(750);
  expect(frames().filter(s => s.includes('"hello"'))).toHaveLength(2);
  res.emit("close");
  await result;
  expect(vi.getTimerCount()).toBe(0);
});

it("closes a revoked reader before the old lease expires", async () => {
  const { res, result } = subscribe(async () => false, true);
  await vi.advanceTimersByTimeAsync(35_000);
  await result;
  expect(res.end).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not allow a stalled renewal to keep an expired stream open", async () => {
  const gate = Promise.withResolvers();
  const { res, result } = subscribe(() => gate.promise, true);
  await vi.advanceTimersByTimeAsync(45_000);
  await result;
  gate.resolve(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(res.end).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps incremental model text opt-in when renewing a desktop reader", async () => {
  const { live, res, result, frames } = subscribe(async () => true);
  const turn = live.startTurn("alice", "thread", "id", new AbortController(), "instance", 0);
  turn.append("fixture");
  await vi.advanceTimersByTimeAsync(50_000);
  expect(frames().some(s => s.includes("fixture"))).toBe(false);
  res.emit("close");
  await result;
});
