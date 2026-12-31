// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, Bot, InstanceInfo, Message } from "@/state/store";
import { newChatBot } from "@/state/new-chat";
import type { RuntimeEvent } from "../../shared/runtime-events";
import type { ApprovalModeSelector } from "./ApprovalModeSelector";
import type { ModelPicker } from "./ModelPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dispatch = vi.hoisted(() => vi.fn());
let blankState: AppState | undefined;
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...(blankState ?? original.initialState), config: null, instances: [{ instanceId: "test", driverKind: "claudeAgent", displayName: "Test" } as InstanceInfo] },
    dispatch,
  }) };
});
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({ capabilities: { dictation: { available: false }, host: { packaged: true, platform: "other" }, localComputer: { available: false, reasonCode: "x", message: "" } }, ready: true }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/thread-preferences", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/thread-preferences")>(),
  useShowThreads: () => true,
}));
const mode = vi.hoisted(() => ({ advanced: true }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => mode.advanced, setAdvancedMode: vi.fn() }));
vi.mock("./SidebarPopoverMenu", async (importOriginal) => ({
  ...await importOriginal<typeof import("./SidebarPopoverMenu")>(),
  SidebarPopoverMenu: (props: { renderTrigger: (state: { open: boolean }) => unknown }) => props.renderTrigger({ open: false }),
}));
vi.mock("@/lib/cloud-guest", () => ({ useCanWriteIn: () => null, useReactor: () => "user", useSpeakerViewer: () => null }));
vi.mock("./CitationUI", async (importOriginal) => ({
  ...await importOriginal<typeof import("./CitationUI")>(),
  CitationSelectionToolbar: () => createElement("span"),
}));
vi.mock("./ModelPicker", () => ({ ModelPicker: (_props: ComponentProps<typeof ModelPicker>) => createElement("span") }));
vi.mock("./ApprovalModeSelector", () => ({ ApprovalModeSelector: (_props: ComponentProps<typeof ApprovalModeSelector>) => createElement("span") }));

const { ChatView } = await import("./ChatView");
const { t } = await import("@/lib/i18n");
const { liveReplies, noteLiveReplyEvent, noteLiveReplyMessage, resetLiveReplies } = await import("@/state/live-reply");
const { resetTurnLive } = await import("@/state/turn-status");

const THREAD = "selected";
const started = Date.UTC(2026, 10, 11, 12, 0, 0);
const bot = (messages: Message[], busy = true): Bot => ({
  id: "bot", threadId: THREAD, name: "Pepper", title: "", description: "", color: "green",
  notifications: true, unread: false, busy, activity: busy ? "working" : "idle", turnStartedAt: busy ? started : undefined, messages,
  modelSelection: { instanceId: "test", model: "m" },
});
const ask: Message = { id: "ask", role: "user", kind: "text", at: started, text: "Plan my week" };

let seq = 0;
const frame = (event: Partial<RuntimeEvent>) => ({
  eventId: `e${++seq}`, provider: "claudeAgent", threadId: THREAD, createdAt: new Date().toISOString(), turnId: "t1", ...event,
} as RuntimeEvent);
const engine = (event: Partial<RuntimeEvent>) => act(() => noteLiveReplyEvent(frame(event)));
const sayIn = (delta: string, itemId: string) => engine({ type: "content.delta", streamKind: "assistant_text", delta, itemId } as Partial<RuntimeEvent>);
const say = (delta: string) => engine({ type: "content.delta", streamKind: "assistant_text", delta } as Partial<RuntimeEvent>);

let host: HTMLDivElement;
let root: Root;
const render = (shown: Bot) => act(() => root.render(createElement(ChatView, { bot: shown })));
const log = () => host.querySelector('[role="log"]')!;
const liveRows = () => [...log().querySelectorAll('[data-mid^="live:"]')];
const rowOf = (id: string) => log().querySelector(`[data-mid="${id}"]`);
const occurrences = (text: string) => (log().textContent ?? "").split(text).length - 1;
/** A row's markup with the ids that name it taken out: what the eye sees. */
// The streaming mark only gates the fade-in, so it is left out with the ids.
const looks = (row: Element) => row.outerHTML.replace(/live:[^"]+|data-mid="[^"]+"|data-citation-source="[^"]+"| data-streaming=""/g, "");

beforeEach(() => {
  vi.useFakeTimers({ now: started + 5_000 });
  resetTurnLive();
  resetLiveReplies();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  mode.advanced = true;
  act(() => root.unmount());
  blankState = undefined;
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each([["Advanced", true], ["Simple", false]])("a streaming reply in %s mode", (_name, advanced) => {
  it("grows in place and is replaced by the saved message in the same frame, never shown twice", () => {
    mode.advanced = advanced;
    engine({ type: "turn.started" });
    render(bot([ask]));
    expect(liveRows()).toHaveLength(0);

    say("Monday: gym. ");
    expect(liveRows()).toHaveLength(1);
    expect(liveRows()[0]!.textContent).toContain("Monday: gym.");
    say("Tuesday: **review** the bud");
    expect(liveRows()).toHaveLength(1);
    expect(liveRows()[0]!.querySelector("strong")?.textContent, "drawn as Markdown while it streams").toBe("review");
    expect(liveRows()[0]!.textContent, "a word still being written waits").not.toContain("bud");
    say("get.");
    const text = "Monday: gym. Tuesday: **review** the budget.";
    engine({ type: "item.completed", itemType: "assistant_text", text } as Partial<RuntimeEvent>);
    expect(liveRows()[0]!.textContent).toContain("the budget.");
    expect(liveRows()[0]!.querySelector('[data-testid="message-actions"]')?.hasAttribute("inert"), "no actions on words still arriving").toBe(true);
    const live = looks(liveRows()[0]!);

    const saved: Message = { id: "m-saved", role: "bot", kind: "text", at: started + 5_000, text, turnId: "t1", parentId: "ask" };
    act(() => noteLiveReplyMessage(THREAD, saved));
    expect(liveRows(), "the frame is in but the transcript has not drawn it: the streamed bubble stays").toHaveLength(1);
    expect(occurrences("the budget.")).toBe(1);

    render(bot([ask, saved]));
    expect(liveRows()).toHaveLength(0);
    expect(rowOf("m-saved")).not.toBeNull();
    expect(occurrences("the budget."), "one reply, not two").toBe(1);
    expect(looks(rowOf("m-saved")!).replace(/ inert=""/g, ""), "the saved bubble looks like the streamed one").toBe(live.replace(/ inert=""/g, ""));
    expect(rowOf("m-saved")!.querySelector(".turn-answer"), "it does not play in again").toBeNull();
  });
});

describe("a streaming reply's end", () => {
  it("is gone when the turn fails or stops before the reply was saved", () => {
    engine({ type: "turn.started" });
    render(bot([ask]));
    say("Half an answer ");
    expect(liveRows()).toHaveLength(1);
    engine({ type: "turn.completed", ok: false } as Partial<RuntimeEvent>);
    expect(liveRows()).toHaveLength(0);
  });

  it("belongs to its own conversation: another one opened shows none of it", () => {
    engine({ type: "turn.started" });
    render(bot([ask]));
    say("Private words ");
    render({ ...bot([], false), threadId: "other" });
    expect(liveRows()).toHaveLength(0);
    expect(occurrences("Private words")).toBe(0);
    render(bot([ask]));
    expect(liveRows()[0]!.textContent, "coming back shows it again, still growing").toContain("Private words");
  });
});

describe("a turn of several messages, each streamed under its own id", () => {
  it("streams each message after the last, swaps each for its saved one, and leaves nothing behind", () => {
    engine({ type: "turn.started" });
    render(bot([ask]));
    sayIn("Checking your calendar ", "x1");
    sayIn("first. ", "x1");
    engine({ type: "item.completed", itemType: "assistant_text", text: "Checking your calendar first.", itemId: "x1" } as Partial<RuntimeEvent>);
    const first = { id: "m1", role: "bot", kind: "text", at: started + 5_000, text: "Checking your calendar first.", turnId: "t1", parentId: "ask", itemId: "x1" } as Message;
    act(() => noteLiveReplyMessage(THREAD, first));
    engine({ type: "item.started", itemType: "tool", itemId: "c1", title: "ls -la" } as Partial<RuntimeEvent>);
    const step: Message = { id: "s1", role: "bot", kind: "activity", at: started + 5_000, tool: { name: "ls -la", itemId: "c1" }, turnId: "t1", parentId: "m1" };
    sayIn("Monday is ", "x2");
    expect(occurrences("Checking your calendar first."), "the first message stays drawn until the transcript has it").toBe(1);
    render(bot([ask, first, step]));
    expect(occurrences("Checking your calendar first.")).toBe(1);
    expect(liveRows()).toHaveLength(1);
    expect(liveRows()[0]!.textContent, "the second message stands alone").not.toContain("Checking");
    sayIn("free. ", "x2");
    engine({ type: "item.completed", itemType: "assistant_text", text: "Monday is free.", itemId: "x2" } as Partial<RuntimeEvent>);
    const second = { id: "m2", role: "bot", kind: "text", at: started + 5_000, text: "Monday is free.", turnId: "t1", parentId: "s1", itemId: "x2" } as Message;
    act(() => noteLiveReplyMessage(THREAD, second));
    engine({ type: "turn.completed", ok: true } as Partial<RuntimeEvent>);
    expect(occurrences("Monday is free.")).toBe(1);
    render(bot([ask, first, step, second], false));
    expect(liveRows()).toHaveLength(0);
    expect(occurrences("Checking your calendar first.")).toBe(1);
    expect(occurrences("Monday is free.")).toBe(1);
    const order = [...log().querySelectorAll("[data-mid]")].map((row) => row.getAttribute("data-mid"));
    expect(order.indexOf("m1")).toBeLessThan(order.indexOf("m2"));
  });

  it("swaps a streamed message for the saved one with its id even if the message frame was missed", () => {
    engine({ type: "turn.started" });
    render(bot([ask]));
    sayIn("Reloaded mid reply. ", "y1");
    engine({ type: "item.completed", itemType: "assistant_text", text: "Reloaded mid reply.", itemId: "y1" } as Partial<RuntimeEvent>);
    expect(liveRows()).toHaveLength(1);
    const live = liveRows()[0]!;
    const paragraph = live.querySelector("p");
    const word = document.createTreeWalker(paragraph!, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(word, 0);
    range.setEnd(word, "Reloaded".length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    render(bot([ask, { id: "m5", role: "bot", kind: "text", at: started + 5_000, text: "Reloaded mid reply.", turnId: "t1", parentId: "ask", itemId: "y1" } as Message]));
    expect(liveRows()).toHaveLength(0);
    expect(rowOf("m5")).toBe(live);
    expect(paragraph).not.toBeNull();
    expect(rowOf("m5")?.querySelector("p")).toBe(paragraph);
    expect(word.isConnected).toBe(true);
    expect(document.getSelection()?.toString()).toBe("Reloaded");
    expect(occurrences("Reloaded mid reply.")).toBe(1);
  });
});


describe("a conversation that streamed while nobody had it open", () => {
  it("opens with none of its old replies drawn again after the newest message", () => {
    const rows: Message[] = [];
    for (let turn = 1; turn <= 30; turn++) {
      const turnId = `bg${turn}`, itemId = `${turnId}:x`, text = `Background reply ${turn}.`;
      engine({ type: "turn.started", turnId });
      engine({ type: "content.delta", streamKind: "assistant_text", delta: "Background reply ", turnId, itemId } as Partial<RuntimeEvent>);
      engine({ type: "item.completed", itemType: "assistant_text", text, turnId, itemId } as Partial<RuntimeEvent>);
      const saved = { id: `r${turn}`, role: "bot", kind: "text", at: started + turn, text, turnId, itemId } as Message;
      act(() => noteLiveReplyMessage(THREAD, saved));
      engine({ type: "turn.completed", ok: true, turnId } as Partial<RuntimeEvent>);
      rows.push({ id: `q${turn}`, role: "user", kind: "text", at: started + turn, text: `Question ${turn}` }, saved);
    }
    for (let n = 0; n < 200; n++) rows.push({ id: `n${n}`, role: n % 2 ? "bot" : "user", kind: "text", at: started + 100 + n, text: `Later ${n}` } as Message);
    render(bot(rows, false));
    expect(rowOf("r30"), "the window holds only the newest rows").toBeNull();
    expect(liveRows()).toHaveLength(0);
    expect(occurrences("Background reply")).toBe(0);
  });
});

it("starts fresh paid history on New Chat for the same bot and project while keeping the draft", async () => {
  const { initialState, reducer } = await import("@/state/store");
  const profile = bot([], false);
  const open = async (blankChat: number) => {
    blankState = reducer(blankState ?? initialState, { type:"newTask", botId:profile.id, projectId:"project", blankChat });
    const shown = newChatBot(profile, blankState.newChat);
    await act(async () => root.render(createElement(ChatView, {bot:shown})));
  };
  type Request = { streamId:string; threadId:string; accountId:string; text:string; history?:unknown[] };
  let deliver!: (frame: Request & {seq:number; type:string; delta?:string}) => void;
  const start = vi.fn(async (request:Request) => request);
  const cancel = vi.fn(async () => true);
  vi.stubGlobal("ogb", {paidPlanChat:{
    status:async () => ({ready:true, accountId:"buyer-blank", sessionScope:"local", plan:"plus", ends:Date.now()+86400000,
      remaining:80, models:["openrouter/auto"]}),
    onStream:(callback:typeof deliver) => {deliver = callback; return () => {};},
    start, cancel, prepare:async () => ({prepared:true}),
  }});
  const input = () => host.querySelector("textarea")!;
  const type = async (text:string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", {bubbles:true}));
  });
  const send = async () => act(async () => { host.querySelector<HTMLButtonElement>("[data-composer-send]")!.click(); });
  await open(1);
  const ordinary = blankState?.newChat;
  await type("First private question");
  await send();
  const first = start.mock.calls[0]![0];
  await act(async () => {
    deliver({...first, type:"delta", seq:1, delta:"Private answer"});
    deliver({...first, type:"done", seq:2});
  });
  expect(log().textContent).toContain("Private answer");
  await type("Unsent draft");
  await open(2);
  expect(blankState?.newChat).toBe(ordinary);
  expect(input().value).toBe("Unsent draft");
  expect(start).toHaveBeenCalledOnce();
  const visible = log().textContent;
  await send();
  expect(start).toHaveBeenCalledTimes(2);
  const second = start.mock.calls[1]![0];
  expect(second.text).toBe("Unsent draft");
  expect(second.history).toBeUndefined();
  expect(visible).not.toMatch(/First private question|Private answer/);
  expect(cancel).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({type:"send"}));
});

it("hides completed and pending paid replies whenever their account is unverified", async () => {
  type Frame = { streamId:string; threadId:string; accountId:string; seq:number; type:string; delta?:string };
  let deliver!: (frame: Frame) => void;
  let changed!: () => void;
  let owner = "buyer-A";
  const original = {plan:"plus", ends:Date.now()+86400000, sessionScope:"session-A"};
  let period = original;
  const member = () => ({ready:true, accountId:owner, ...period, remaining:80, models:["openrouter/auto"]});
  const status = vi.fn(async () => member());
  const start = vi.fn(async (input: {streamId:string; accountId:string; threadId:string; history?:unknown[]}) => input);
  const cancel = vi.fn(async () => true);
  vi.stubGlobal("ogb", {
    personalAccount:{onChange:(callback:()=>void) => {changed = callback; return ()=>{};}},
    paidPlanChat:{status, start, cancel, prepare:async()=>({prepared:true}), onStream:(f:typeof deliver) => {deliver = f; return ()=>{};}},
  });
  const shown = bot([],false);
  await act(async () => root.render(createElement(ChatView, {bot:shown})));
  expect(status).toHaveBeenCalledTimes(1);
  const type = async (question:string) => {
    const field = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field, question);
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    return field;
  };
  const send = async (question:string) => {
    const field = await type(question);
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})); });
    return start.mock.calls.at(-1)![0];
  };
  const first = await send("private question A");
  await act(async () => { deliver({...first,type:"delta",seq:1,delta:"private answer A "}); });
  expect(liveReplies(THREAD)).toHaveLength(0);
  expect(occurrences("private answer A")).toBe(1);
  expect(log().querySelector(`button[aria-label="${t("chat.replyToMessage")}"]`)).toBeNull();
  const done = {...first,type:"done",seq:2,model:"test/answer-model"};
  await act(async () => { deliver(done); });
  expect(occurrences("private answer A")).toBe(1);
  expect(log().textContent).not.toContain("answer-model");
  expect(log().querySelector(`button[aria-label="${t("chat.replyToMessage")}"]`)).toBeNull();
  engine({ type:"turn.started" });
  say("ordinary stream ");
  expect(occurrences("ordinary stream")).toBe(0);
  const toggle = async () => { await act(async () => { host.querySelector<HTMLButtonElement>("[data-paid-plan-picker] button")!.click(); }); };
  await toggle();
  await act(async () => { host.querySelector<HTMLButtonElement>("[data-paid-use-own]")!.click(); });
  expect(occurrences("private answer A")).toBe(0);
  expect(occurrences("ordinary stream")).toBe(1);
  await toggle();
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-paid-plan-picker] [aria-pressed="false"]')!.click(); });
  expect(occurrences("ordinary stream")).toBe(0);
  expect(occurrences("private answer A")).toBe(1);
  engine({ type:"turn.completed", ok:false } as Partial<RuntimeEvent>);
  await act(async () => root.render(createElement(ChatView, {bot:{...shown,threadId:"unrelated"}})));
  expect(occurrences("private answer A")).toBe(0);
  await act(async () => root.render(createElement(ChatView, {bot:shown})));
  expect(occurrences("private answer A")).toBe(1);
  await type("draft A");
  const focus = async () => { await act(async () => { window.dispatchEvent(new Event("focus")); }); };
  for (const difference of [{plan:"max"}, {ends:original.ends + 86400000}, {sessionScope:"new-session"}]) {
    period = {...original, ...difference};
    await focus();
    expect(log().textContent).not.toContain("private");
    expect(host.querySelector("textarea")!.value).toBe("");
    period = original;
    await focus();
    expect(occurrences("private answer A")).toBe(1);
    expect(host.querySelector("textarea")!.value).toBe("draft A");
  }
  const next = await send("private follow-up");
  expect(next.history).toHaveLength(1);
  await act(async () => { deliver({...next,type:"delta",seq:1,delta:"live secret "}); });
  expect(occurrences("live secret")).toBe(1);
  let complete!: () => void;
  const wait = new Promise<void>(resolve => { complete = resolve; });
  status.mockImplementationOnce(async () => { await wait; throw Error("offline"); });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(log().textContent).not.toMatch(/private|secret/);
  await act(async () => { complete(); });
  expect(log().textContent).not.toMatch(/private|secret/);
  await act(async () => { deliver({...next,type:"delta",seq:2,delta:"another token "}); });
  expect(log().textContent).not.toMatch(/private|secret|another token/);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(occurrences("private answer A")).toBe(1);
  expect(occurrences("live secret another token")).toBe(1);
  expect(cancel).not.toHaveBeenCalled();
  owner = "buyer-B";
  status.mockRejectedValueOnce(new Error("no connection"));
  await act(async () => { changed(); });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(next.streamId);
  await act(async () => { deliver({...next,type:"done",seq:3}); });
  expect(log().textContent).not.toMatch(/private|secret|another token/);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(log().textContent).not.toMatch(/private|secret|another token/);
  await act(async () => { host.querySelector<HTMLButtonElement>("[data-paid-plan-picker] button")!.click(); });
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-paid-plan-picker] [aria-pressed="false"]')!.click(); });
  const replacement = await send("question B");
  expect(replacement.accountId).toBe("buyer-B");
  expect(replacement.history).toBeUndefined();
  await act(async () => { deliver({...replacement,type:"delta",seq:1,delta:"private B "}); });
  expect(occurrences("private B")).toBe(1);
  owner = "buyer-A";
  period = {...original, plan:"max", ends:original.ends + 86400000};
  await focus();
  expect(cancel).toHaveBeenCalledWith(replacement.streamId);
  expect(log().textContent).not.toMatch(/private|secret|another token/);
  await act(async () => { host.querySelector<HTMLButtonElement>("[data-paid-plan-picker] button")!.click(); });
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-paid-plan-picker] [aria-pressed="false"]')!.click(); });
  const renewed = await send("new period A");
  expect(renewed).toMatchObject({...period,accountId:owner});
  expect(renewed.history).toBeUndefined();
  await act(async () => { deliver({...renewed,type:"delta",seq:1,delta:"private renewed A "}); });
  expect(occurrences("private renewed A")).toBe(1);
  status.mockRejectedValueOnce(new Error("not verified"));
  await act(async () => root.render(createElement(ChatView, {key:"new", bot:shown})));
  expect(log().textContent).not.toMatch(/private|secret|another token/);
  expect(liveReplies(THREAD)).toHaveLength(0);
});
