import { expect, it, vi } from "vitest";
import { cleanupWorkBotSetup, interruptedWorkBotRoot, hasUncertainWorkBotStop, releaseWorkBotTargetLock } from "./work-bot-host.ts";
import type { Message } from "../store.ts";

it("finishes all setup cleanup steps even when one fails", () => {
  const first = vi.fn(() => { throw new Error("synthetic failure"); });
  const second = vi.fn();
  expect(cleanupWorkBotSetup([first, second])).toBe(false);
  expect(second).toHaveBeenCalledOnce();
});

it("retains a target lock when its completion fence fails", () => {
  const locks = new Map([["target", { sourceThreadId: "source", messageId: "message", cleanupFailed: false }]]);
  expect(() => releaseWorkBotTargetLock(locks, "target", "message", () => { throw new Error("synthetic persistence failure"); })).toThrow();
  expect(locks.get("target")).toMatchObject({ messageId: "message", cleanupFailed: true });
  const settle = vi.fn();
  releaseWorkBotTargetLock(locks, "target", "other-message", settle);
  expect(settle).not.toHaveBeenCalled();
  expect(locks.has("target")).toBe(true);
});

it("fences retries of an uncertain stop even after later messages", () => {
  const rows = JSON.parse(JSON.stringify([
    { id: "source", role: "user", kind: "text", at: 1, workBotRouting: { state: "dispatched", stopPending: { sendId: "stop-1" } } },
    { id: "later", role: "user", kind: "text", at: 2, text: "other work" },
  ])) as Message[];
  expect(hasUncertainWorkBotStop(rows, "stop-1", true)).toBe(true);
  expect(hasUncertainWorkBotStop(rows, "stop-1", false)).toBe(true);
  expect(hasUncertainWorkBotStop(rows, "stop-2", true)).toBe(false);
  expect(hasUncertainWorkBotStop(rows, undefined, true)).toBe(true);
  rows[0]!.workBotRouting!.stopPending = {};
  expect(hasUncertainWorkBotStop(rows, "stop-2", true)).toBe(true);
});


it("binds recovered roots to their receipt and resolves legacy briefs across branches", () => {
  const cut: Message = { id: "a", at: 1, role: "user", kind: "text", text: "Read the list", workBotExecutionUncertain: true };
  const regular: Message = { ...cut, id: "b", workBotExecutionUncertain: undefined };
  const root = { createdAt: 2, brief: cut.text!, assignee: { botId: "worker", destination: { kind: "standing_thread" as const, threadId: "t" } } };
  const rows = [cut, regular];
  expect(interruptedWorkBotRoot({ ...root, workBotRequestId: cut.id }, () => rows)).toBe(true);
  expect(interruptedWorkBotRoot({ ...root, workBotRequestId: regular.id }, () => rows)).toBe(false);
  expect(interruptedWorkBotRoot({ ...root, workBotRequestId: null }, () => rows)).toBe(false);
  expect(interruptedWorkBotRoot({ ...root, workBotRequestId: "missing" }, () => rows)).toBe(true);
  expect(interruptedWorkBotRoot(root, () => rows)).toBe(true);
  expect(interruptedWorkBotRoot(root, () => [cut, { ...regular, at: 2 }])).toBe(false);
  expect(interruptedWorkBotRoot({ ...root, brief: "[Check back: read the list]" }, () => rows)).toBe(false);
  const media = { ...cut, text: '<attached-image path="/old/a.png"> Read the list' };
  expect(interruptedWorkBotRoot({ ...root, brief: '<attached-file path="/new/a.png"> Read the list' }, () => [media])).toBe(true);
  expect(interruptedWorkBotRoot({ ...root, brief: '<attached-file path="/new/b.png"> Read another list' }, () => [media])).toBe(false);
  const prefix = "x".repeat(11_968);
  expect(interruptedWorkBotRoot({ ...root, brief: (prefix + '<attached-file path="/tmp/one/a.png">').slice(0, 12_000) },
    () => [{ ...cut, text: prefix + '<attached-image path="/tmp/one/a.png">' }])).toBe(true);
  expect(interruptedWorkBotRoot({ ...root, brief: "x".repeat(12_000) }, () => [{ ...cut, text: "x".repeat(14_000) }])).toBe(true);
});
