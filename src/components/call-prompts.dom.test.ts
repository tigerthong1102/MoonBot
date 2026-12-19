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
const { callApprovalPrompt, callDecisionFailed, callQuestion } = await import("./call-prompts");
const { pendingApprovals } = await import("./PendingApproval");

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

async function spoken(expected: string) {
  await vi.waitFor(() => {
    expect(speak.mock.calls.at(-1)?.[0]).toBe(expected);
    expect(host.querySelector("[data-turns-call-bar]")?.getAttribute("data-turns-call-bar")).toBe("listening");
  });
}

beforeEach(() => {
  dispatch.mockReset();
  speak = vi.spyOn(speaker, "speak").mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setLocale("vi");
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

  it.each([false, true])("requires review in chat for skill changes, batch %s", async (batch) => {
    const request = batch ? { skillBatch: { items: [{ decision: "allow" }, {}] } } : { skillRequest: { action: "update" } };
    render(room, [card(request)]);
    const name = "Ada";
    await spoken(t(batch
      ? room ? "call.approval.groupSkillBatch" : "call.approval.skillBatch"
      : room ? "call.approval.groupSkillUpdate" : "call.approval.skillUpdate", { name }));
    expect(speak.mock.calls[0]?.[1]).toMatchObject({ botId: "ada", voiceId: "voice-1" });
    const review = t(batch
      ? room ? "call.approval.groupBatchReview" : "call.approval.batchReview"
      : room ? "call.approval.groupSkillReview" : "call.approval.skillReview");
    hear("yes");
    await spoken(review);
    hear("maybe");
    await vi.waitFor(() => expect(speak).toHaveBeenCalledTimes(3));
    await spoken(review);
    hear("no", true);
    expect(dispatch).not.toHaveBeenCalled();
    hear("no");
    hear("no");
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: "decideRequest", requestId: "r1", threadId: room ? "shared" : "direct", behavior: "deny",
    }));
    const failure = dispatch.mock.calls[0]![0].onError;
    flushSync(() => failure("  Offline  "));
    await spoken(t("call.approval.saveFailedDetail", { detail: "Offline" }));
    hear("no");
    expect(dispatch).toHaveBeenCalledTimes(2);
    render(room, []);
    flushSync(() => dispatch.mock.calls[1]![0].onError("stale"));
    expect(speak).toHaveBeenCalledTimes(4);
  });

  it("asks again for ordinary decisions and sends only a clear answer", async () => {
    render(room, [card({ tool: "Bash", subtitle: "example" })]);
    await vi.waitFor(() => expect(speak).toHaveBeenCalledTimes(1));
    await spoken(speak.mock.calls[0]![0]);
    hear("maybe");
    await spoken(t("call.approval.retry"));
    expect(dispatch).not.toHaveBeenCalled();
    hear("同意");
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "decideRequest", behavior: "allow" }));
  });

  it("reads a question without requesting approval and accepts free text", async () => {
    render(room, [card({ tool: undefined, options: ["One", "Two"] }, false)]);
    await spoken(callQuestion(room ? t("call.approval.member") : "Ada", "Choose?", ["One", "Two"]));
    hear("Another choice");
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(room ? { behavior: "answer", message: "Another choice" } : { type: "answerCard", answer: "Another choice" }));
  });
});

it("distinguishes an update, a rename and a new skill", () => {
  for (const [action, key] of [["update", "call.approval.skillUpdate"], ["rename", "call.approval.skillRename"], ["create", "call.approval.skillEnable"]] as const) {
    const pending = pendingApprovals([card({ skillRequest: { action } })])[0]!;
    expect(callApprovalPrompt(pending, "Ada", false)).toBe(t(key, { name: "Ada" }));
  }
});

it("keeps the detail limit and separates routine errors from other decisions", () => {
  expect(callDecisionFailed(true, " ")).toBe(t("call.approval.routineSaveFailed"));
  expect(callDecisionFailed(false, "")).toBe(t("call.approval.saveFailed"));
  expect(callDecisionFailed(true, "x".repeat(300))).toBe(t("call.approval.routineSaveFailedDetail", { detail: "x".repeat(240) }));
});

it("respects sentence endings and locale list formatting", () => {
  setLocale("en");
  expect(callQuestion("Ada", "Pick", ["One", "Two?"])).toBe("Ada asks: Pick. You can choose One or Two?");
  expect(callQuestion("Ada", "“Pick?”", [])).toBe("Ada asks: “Pick?”");
  setLocale("zh");
  expect(callQuestion("Ada", "选一个", ["甲", "乙？"])).toContain("选一个。");
  expect(callQuestion("Ada", "选一个", ["甲", "乙？"])).not.toContain("？。");
});
