// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Group, Message } from "@/state/store";

const speechStart = vi.fn(async () => {});
const transcripts = new Set<(line: { text: string; partial: boolean }) => void>();
window.ogb = {
  platform: "darwin", speechStart, speechStop: async () => {}, speechFinish: async () => {},
  onSpeechTranscript: (cb: (line: { text: string; partial: boolean }) => void) => {
    transcripts.add(cb);
    return () => { transcripts.delete(cb); };
  },
  onSpeechEnd: () => () => {},
} as unknown as typeof window.ogb;

const { CallOverlay } = await import("./CallView");
const { default: GroupCall } = await import("./GroupCallBody");
const { BotEditorStore, initialState } = await import("@/state/store");
const { endCall, startCall } = await import("@/lib/call");
const { speaker } = await import("@/lib/tts");
const { setLocale, t } = await import("@/lib/i18n");
const dispatch = vi.fn();
let root: Root;
let host: HTMLElement;
let speak: ReturnType<typeof vi.spyOn>;

function card(detail: object, sender = true): Message {
  return {
    kind: "options", at: 1, role: "bot", id: "req",
    ...(sender && { from: { botId: "ada", name: "Ada" } }),
    card: { requestId: "r1", title: "Review", subtitle: "Choose?", options: [], tool: "Skill", ...detail },
  } as unknown as Message;
}

function render(room: boolean, messages: Message[]) {
  const bot = {
    id: "ada", name: "Ada", threadId: "direct", messages, color: "green", voice: "voice-1",
    modelSelection: { instanceId: "claude", model: "m" },
  } as Bot;
  const group = { id: "room", name: "Group", defaultResponder: { kind: "mentions" }, threadId: "shared", messages } as Group;
  const value = { state: { ...initialState, bots: [bot], groups: [group] }, dispatch,
    flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} };
  const children = room ? createElement(GroupCall, { group, members: [bot] }) : createElement(CallOverlay, { bot });
  flushSync(() => root.render(createElement(BotEditorStore, { value, children })));
}

function hear(text: string, partial = false) {
  flushSync(() => transcripts.forEach((cb) => cb({ text, partial })));
}

beforeEach(() => {
  speechStart.mockClear();
  dispatch.mockReset();
  speak = vi.spyOn(speaker, "speak").mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setLocale("en");
});

afterEach(() => {
  flushSync(() => root.unmount());
  endCall();
  speak.mockRestore();
  host.remove();
  setLocale("en");
});

describe.each([false, true])("Take turns, group %s", (room) => {
  beforeEach(() => { startCall(room ? "room" : "ada"); });

  it.each(["create", "update", "marked"])("keeps a scripted routine in chat for confirmation (%s)", async (action) => {
    const script = { code: "return;", sha256: "a".repeat(64), uses: ["fetch"] };
    const operation = action === "create"
      ? { action, routine: { script } }
      : { action: "update", changes: action === "marked" ? { name: "Daily" } : { script } };
    render(room, [card({
      tool: action === "create" ? "schedule_routine" : "manage_routine",
      title: "Daily", subtitle: "Weekdays at 09:00", options: ["Confirm", "Cancel"],
      routineRequest: { operation, scriptApprovalRequired: action === "marked" },
    })]);
    // Startup can open the mic before the card is read. Answer only after the prompt finishes.
    await vi.waitFor(() => {
      expect(speak).toHaveBeenCalled();
      expect(speechStart.mock.invocationCallOrder.at(-1)).toBeGreaterThan(speak.mock.invocationCallOrder.at(-1)!);
    });
    const first = speak.mock.calls.at(-1)?.[0];
    for (const said of ["yes", "同意", "maybe"]) {
      speechStart.mockClear();
      hear(said);
      expect(dispatch).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(speechStart).toHaveBeenCalled());
      expect(speak.mock.calls.at(-1)?.[0]).toBe(t("approval.voice.routineReview"));
    }
    expect(first).toContain("Ada");
    expect(first).toContain("Daily");
    expect(first).toContain(t("approval.voice.routineReview"));
    hear("no", true);
    expect(dispatch).not.toHaveBeenCalled();
    hear("no");
    hear("no");
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: "decideRequest", requestId: "r1", threadId: room ? "shared" : "direct", behavior: "deny",
    }));
  });
});
