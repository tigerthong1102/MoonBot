// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeLocale, loadLocale, t } from "@/lib/i18n";
import { PaidPlanModelPicker, usePaidPlanChat } from "./PaidPlanChat";

type Frame = { streamId: string; threadId: string; accountId: string; seq: number; type: "delta" | "done" | "error"; delta?: string; model?: string; reason?: string };
let listener: ((frame: Frame) => void) | undefined;
const period = {sessionScope:"session-a", plan:"plus", ends:Date.now()+86400000};
const bridge = {
  status: vi.fn(async () => ({ ...period, ready: true, accountId: "user-a", models: ["anthropic/fixture"] })),
  start: vi.fn(async (input: { streamId: string; accountId: string }) => ({ streamId: input.streamId, accountId: input.accountId })),
  prepare: vi.fn(async () => ({ ready: true })),
  cancel: vi.fn(async () => true),
  onStream: vi.fn((callback: (frame: Frame) => void) => { listener = callback; return () => { listener = undefined; }; }),
};
let root: Root;
let host: HTMLDivElement;
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

beforeEach(() => {
  vi.clearAllMocks();
  listener = undefined;
  Object.defineProperty(window, "ogb", { configurable: true, value: { paidPlanChat: bridge } });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { flushSync(() => root.unmount()); host.remove(); });

describe("paid plan chat composer", () => {
  it("shows Auto only when the backend catalog includes it, with the provider attribution", () => {
    const onChoose = vi.fn();
    flushSync(() => root.render(createElement(PaidPlanModelPicker, { available: true, models: ["anthropic/fixture"], model: "", enabled: false, busy: false,
      onDisable: vi.fn(), onChoose })));
    flushSync(() => host.querySelector("button")!.click());
    expect(host.textContent).not.toContain("Smart Auto");
    flushSync(() => host.querySelector("button")!.click());
    flushSync(() => root.render(createElement(PaidPlanModelPicker, { available: true, models: ["openrouter/auto", "anthropic/fixture"], model: "", enabled: false, busy: false,
      onDisable: vi.fn(), onChoose })));
    flushSync(() => host.querySelector("button")!.click());
    expect(host.textContent).toContain("Smart Auto");
    expect(host.textContent).toContain("OpenRouter Auto Router");
  });

  it("describes the model picker and progress in the selected language",async()=>{
    const previous=activeLocale();
    try {
      await loadLocale("vi");
      flushSync(()=>root.render(createElement(PaidPlanModelPicker,{available:true,models:["example/demo"],model:"example/demo",
        enabled:true,busy:true,onDisable:vi.fn(),onChoose:vi.fn()})));
      const name=host.querySelector("button")?.getAttribute("aria-label");
      expect(name).toContain(t("paidChat.chooseModel"));
      expect(name).toContain("example/demo");
      expect(host.querySelector('[role="status"]')?.textContent).toContain(t("paidChat.working"));
    } finally { await loadLocale(previous); }
  });

  it("passes incremental fragments to the existing transcript callback and ignores frames for another owner", async () => {
    const deltas: string[] = [], done = vi.fn(), failed = vi.fn();
    function Harness() {
      const paid = usePaidPlanChat("thread-a");
      return createElement("div", null,
        createElement("button", { onClick: () => paid.chooseModel("anthropic/fixture") }, "choose"),
        createElement("button", { onClick: () => void paid.start({ id: "9cfa2e4c-e929-4b6e-83ba-a95d3f7b6dd4", streamId: "3cd28945-386c-4b09-b5ed-3c394d08d772", accountId: "user-a", text: "Hi" }, {
          delta: (text) => deltas.push(text), done, error: failed,
        }) }, "send"),
      );
    }
    flushSync(() => root.render(createElement(Harness)));
    await settle();
    flushSync(() => host.querySelectorAll("button")[0]!.click());
    expect(bridge.prepare).toHaveBeenCalledWith("anthropic/fixture");
    expect(bridge.start).not.toHaveBeenCalled();
    flushSync(() => host.querySelectorAll("button")[1]!.click());
    await settle();
    expect(bridge.start).toHaveBeenCalledTimes(1);
    listener!({ streamId: "3cd28945-386c-4b09-b5ed-3c394d08d772", threadId: "thread-a", accountId: "other-user", seq: 1, type: "delta", delta: "wrong" });
    expect(deltas).toEqual([]);
    listener!({ streamId: "3cd28945-386c-4b09-b5ed-3c394d08d772", threadId: "thread-a", accountId: "user-a", seq: 1, type: "delta", delta: "first " });
    expect(deltas).toEqual(["first "]);
    listener!({ streamId: "3cd28945-386c-4b09-b5ed-3c394d08d772", threadId: "thread-a", accountId: "user-a", seq: 2, type: "delta", delta: "answer" });
    expect(deltas).toEqual(["first ", "answer"]);
    listener!({ streamId: "3cd28945-386c-4b09-b5ed-3c394d08d772", threadId: "thread-a", accountId: "user-a", seq: 3, type: "done", model: "anthropic/fixture" });
    expect(done).toHaveBeenCalledWith("anthropic/fixture");
    expect(failed).not.toHaveBeenCalled();
  });
});
it("uses the monthly model without sending speculative preparation requests", async () => {
  const monthly = { ...period, ready: true, canPrepare: false, accountId: "user-a", models: ["openrouter/auto"] };
  bridge.status.mockResolvedValueOnce(monthly);
  function Harness() {
    const plan = usePaidPlanChat("monthly-no-preparation");
    return createElement("button", { onClick: () => plan.chooseModel("openrouter/auto") }, plan.model);
  }
  flushSync(() => root.render(createElement(Harness)));
  await settle();
  await vi.waitFor(() => expect(host.textContent).toBe("openrouter/auto"));
  host.querySelector("button")!.click();
  await settle();
  expect(bridge.prepare).not.toHaveBeenCalled();
});

it("asks for a new selection if the active router disappears, without silently sending on another provider", async () => {
  bridge.status.mockResolvedValueOnce({...period,ready:true,accountId:"user-a",models:["openrouter/auto"]});
  function Harness() {
    const plan = usePaidPlanChat("thread-r");
    return createElement("button",{onClick:()=>plan.chooseModel("openrouter/auto")},plan.unavailable ? "select again" : plan.model);
  }
  flushSync(()=>root.render(createElement(Harness)));
  await settle();
  await vi.waitFor(()=>expect(host.textContent).toBe("openrouter/auto"));
  expect(bridge.prepare).toHaveBeenCalledWith("openrouter/auto");
  window.dispatchEvent(new Event("focus"));
  await settle();
  expect(host.textContent).toBe("select again");
  expect(bridge.start).not.toHaveBeenCalled();
});

it("keeps paid mode locked on network loss, exhaustion and account changes until explicitly reselected", async () => {
  function Harness() {
    const plan = usePaidPlanChat("thread-paid");
    return createElement("button",{onClick:()=>plan.chooseModel("anthropic/fixture")},
      !plan.enabled ? "default" : plan.unavailable ? "locked" : plan.model);
  }
  flushSync(()=>root.render(createElement(Harness))); await settle();
  flushSync(()=>host.querySelector("button")!.click());
  expect(host.textContent).toBe("anthropic/fixture");
  const focus = async () => { window.dispatchEvent(new Event("focus")); await settle(); };
  bridge.status.mockRejectedValueOnce(new Error("offline")); await focus();
  expect(host.textContent).toBe("locked"); await focus();
  expect(host.textContent).toBe("anthropic/fixture");
  for (const extra of [{remaining:0}, {settling:true}, {accountId:"user-b"}]) {
    bridge.status.mockResolvedValueOnce({...period,ready:true,accountId:"user-a",models:["anthropic/fixture"],...extra}); await focus();
    expect(host.textContent).toBe("locked");
  }
  expect(bridge.start).not.toHaveBeenCalled();
});

it.each([false, true])("honors a personal source selected before account verification (remount=%s)", async (remount) => {
  const account = { ...period, ready: true, accountId: "user-a", models: ["openrouter/auto"] };
  let plan!: ReturnType<typeof usePaidPlanChat>;
  function Harness({ ordinary = false }: { ordinary?: boolean }) {
    const scope = "pending-personal-" + remount;
    plan = usePaidPlanChat(scope, true, scope, ordinary);
    return createElement(PaidPlanModelPicker, { ...plan, onDisable: () => plan.setEnabled(false), onChoose: plan.chooseModel });
  }
  const mount = (ordinary = false) => flushSync(() => root.render(createElement(Harness, { ordinary })));
  bridge.status.mockResolvedValueOnce(account);
  mount();
  await settle();
  flushSync(() => plan.draft.setText("paid draft A"));
  expect(plan.draft.text).toBe("paid draft A");
  flushSync(() => root.render(null));
  const pending = Promise.withResolvers<typeof account>();
  bridge.status.mockReturnValueOnce(pending.promise);
  bridge.prepare.mockClear();
  mount();
  flushSync(() => host.querySelector<HTMLButtonElement>("[data-paid-plan-picker] button")!.click());
  flushSync(() => host.querySelector<HTMLButtonElement>("[data-paid-use-own]")!.click());
  expect(plan.enabled).toBe(false);
  if (remount) {
    flushSync(() => root.render(null));
    bridge.status.mockReturnValueOnce(pending.promise);
  }
  mount(true);
  expect(plan.enabled).toBe(false);
  pending.resolve(account);
  await settle();
  expect(plan.accountId).toBe(account.accountId);
  expect(plan.enabled).toBe(false);
  expect(plan.draft.text).toBe("");
  expect(bridge.prepare).not.toHaveBeenCalled();
  flushSync(() => root.render(null));
  bridge.status.mockResolvedValueOnce(account);
  mount(true);
  await settle();
  expect(plan.enabled).toBe(false);
  flushSync(() => { plan.chooseModel("openrouter/auto"); });
  expect(plan.draft.text).toBe("paid draft A");
  expect(bridge.start).not.toHaveBeenCalled();
});

it("discards an unverified source preference on a change of account", async () => {
  const first = { ...period, ready: true, accountId: "user-a", models: ["openrouter/auto"] };
  const second = { ...first, accountId: "user-b", sessionScope: "session-b" };
  let plan!: ReturnType<typeof usePaidPlanChat>;
  let accountChanged!: () => void;
  const personalAccount = { onChange(fn: () => void) { accountChanged = fn; return () => {}; } };
  Object.defineProperty(window, "ogb", { configurable: true, value: { paidPlanChat: bridge, personalAccount } });
  function Harness() { plan = usePaidPlanChat("pending-switch"); return null; }
  const mount = () => flushSync(() => root.render(createElement(Harness)));
  bridge.status.mockResolvedValueOnce(first);
  mount();
  await settle();
  flushSync(() => plan.draft.setText("private to A"));
  flushSync(() => root.render(null));
  const delayed = Promise.withResolvers<typeof first>();
  bridge.status.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(second);
  mount();
  expect(plan.enabled).toBe(true);
  flushSync(() => plan.setEnabled(false));
  flushSync(() => accountChanged());
  await settle();
  delayed.resolve(first);
  await settle();
  expect(plan.accountId).toBe("user-b");
  expect(plan.enabled).toBe(true);
  expect(plan.draft.text).toBe("");
  expect(bridge.start).not.toHaveBeenCalled();
});

it("keeps the paid route available on verified extra credit after the weekly limit", async () => {
  const grant = {...period, ready:true, accountId:"user-a", models:["openrouter/auto"], remaining:0, creditAvailable:true};
  let plan!: ReturnType<typeof usePaidPlanChat>;
  function Harness() { plan = usePaidPlanChat("credit-balance"); return null; }
  const held = {...grant, settling:true, receiptReview:true};
  bridge.status.mockResolvedValueOnce(grant).mockResolvedValueOnce(held);
  flushSync(() => root.render(createElement(Harness)));
  await settle();
  expect(plan.enabled).toBe(true);
  expect(plan.exhausted).toBe(false);
  expect(plan.unavailable).toBe(false);
  plan.refresh();
  await settle();
  expect(plan.unavailable).toBe(true);
  expect(bridge.start).not.toHaveBeenCalled();
});

it("does not label a reserved zero as exhausted, and unlocks only after a fresh allowance", async () => {
  const grant = {...period, ready:true, accountId:"user-a", models:["openrouter/auto"], reconciling:true};
  let plan!: ReturnType<typeof usePaidPlanChat>;
  function Harness() { plan = usePaidPlanChat("reserved-balance"); return null; }
  const held = {...grant, remaining:0, settling:true};
  const available = {...grant, remaining:91};
  bridge.status.mockResolvedValueOnce(held).mockResolvedValueOnce(available);
  flushSync(() => root.render(createElement(Harness)));
  await settle();
  expect(plan.enabled).toBe(true);
  expect(plan.unavailable).toBe(true);
  expect(plan.exhausted).toBe(false);
  expect(plan.settling).toBe(true);
  plan.refresh();
  await settle();
  expect(plan.unavailable).toBe(false);
  expect(plan.model).toBe("openrouter/auto");
  expect(bridge.start).not.toHaveBeenCalled();
});

it("keeps the same draft through receipt review without sending or selecting another source", async () => {
  const grant = {...period, ready:true, accountId:"user-a", models:["openrouter/auto"], remaining:85};
  let plan!: ReturnType<typeof usePaidPlanChat>;
  function Harness() { plan = usePaidPlanChat("receipt-review"); return null; }
  const held = {...grant, receiptReview:true, settling:true, reconciling:true};
  bridge.status.mockResolvedValueOnce(grant).mockResolvedValueOnce(held).mockResolvedValueOnce(grant);
  flushSync(() => root.render(createElement(Harness)));
  await settle();
  flushSync(() => plan.draft.setText("Keep draft"));
  plan.refresh();
  await settle();
  expect(plan.receiptReview).toBe(true);
  expect(plan.unavailable).toBe(true);
  expect(plan.draft.text).toBe("Keep draft");
  expect(plan.exhausted).toBe(false);
  plan.refresh();
  await settle();
  expect(plan.receiptReview).toBeUndefined();
  expect(plan.unavailable).toBe(false);
  expect(plan.draft.text).toBe("Keep draft");
  expect(plan.model).toBe("openrouter/auto");
  expect(bridge.start).not.toHaveBeenCalled();
});

it("cycles focus inside the paid picker and gives Escape back to its trigger", () => {
  const onChoose = vi.fn();
  flushSync(() => root.render(createElement(PaidPlanModelPicker, {
    available:true, enabled:true, busy:false, model:"openrouter/auto",
    models:["openrouter/auto","a/b"], onChoose, onDisable:vi.fn(),
  })));
  const trigger = host.querySelector("button")!;
  trigger.focus();
  flushSync(() => trigger.click());
  const key = (key:string, shiftKey=false) => {
    const event = new KeyboardEvent("keydown",{key,shiftKey,bubbles:true,cancelable:true});
    flushSync(() => { document.activeElement!.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
  };
  const search = host.querySelector("input")!;
  expect(document.activeElement).toBe(search);
  key("Tab",true);
  expect(document.activeElement).toBe(host.querySelector("[data-paid-use-own]"));
  key("Tab");
  expect(document.activeElement).toBe(search);
  key("Tab");
  expect(document.activeElement).toBe(host.querySelector('[aria-pressed="true"]'));
  key("Escape");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(onChoose).not.toHaveBeenCalled();
});

it("keeps the model count and selection visible while settlement prevents a second send", () => {
  const onChoose = vi.fn(), onDisable = vi.fn();
  flushSync(() => root.render(createElement(PaidPlanModelPicker, {
    available:true, enabled:true, busy:false, locked:true, model:"openrouter/auto",
    models:["openrouter/auto","a/b","a/b","c/d"], onChoose, onDisable,
  })));
  flushSync(() => host.querySelector("button")!.click());
  const input = host.querySelector("input")!;
  expect(input.placeholder).toContain("2");
  const current = host.querySelector<HTMLButtonElement>('button[aria-pressed=true]')!;
  expect(current.textContent).toContain("Smart Auto");
  expect(current.disabled).toBe(true);
  input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
  expect(onChoose).not.toHaveBeenCalled();
  expect(onDisable).not.toHaveBeenCalled();
});

it("stops a gapped stream once, ignores stale frames and unlocks without resending", async () => {
  let plan!: ReturnType<typeof usePaidPlanChat>;
  function Harness() { plan = usePaidPlanChat("thread-gap"); return null; }
  flushSync(() => root.render(createElement(Harness)));
  await settle();
  flushSync(() => { plan.chooseModel("anthropic/fixture"); });
  const input = { id:"question", streamId:"stream", accountId:"user-a", text:"test" };
  const handlers = { delta:vi.fn(), done:vi.fn(), error:vi.fn() };
  await plan.start(input, handlers);
  await settle();
  const frame = { streamId:input.streamId, threadId:"thread-gap", accountId:input.accountId, type:"delta" as const, seq:1, delta:"first" };
  flushSync(() => {
    listener!(frame);
    listener!(frame);
    listener!({...frame, accountId:"other", seq:8});
  });
  expect(plan.busy).toBe(true);
  expect(bridge.cancel).not.toHaveBeenCalled();
  flushSync(() => {
    listener!({...frame, seq:3});
    listener!({...frame, type:"done", seq:4});
  });
  expect(handlers.delta).toHaveBeenCalledExactlyOnceWith("first");
  expect(handlers.error).toHaveBeenCalledExactlyOnceWith("missing_frame");
  expect(handlers.done).not.toHaveBeenCalled();
  expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith(input.streamId);
  expect(bridge.start).toHaveBeenCalledTimes(1);
  expect(plan.busy).toBe(false);
  expect(plan.isBusy()).toBe(false);
});

it("resets a manual model after a new period or a new sign-in with the same account ID",async()=>{
  const account = {...period, ready:true, accountId:"same", models:["openrouter/auto","anthropic/fixture"]};
  let plan!:ReturnType<typeof usePaidPlanChat>;
  function Harness(){plan=usePaidPlanChat("subscription-change");return null}
  bridge.status.mockResolvedValueOnce(account);
  flushSync(()=>root.render(createElement(Harness)));
  await vi.waitFor(()=>expect(plan.model).toBe("openrouter/auto"));
  for (const fields of [{ends:period.ends+1000},{ends:period.ends+1000,sessionScope:"new-session"}]) {
    flushSync(()=>{plan.chooseModel("anthropic/fixture")});
    expect(plan.model).toBe("anthropic/fixture");
    bridge.status.mockResolvedValueOnce({...account,...fields});
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(()=>expect(plan.model).toBe("openrouter/auto"));
  }
  expect(bridge.start).not.toHaveBeenCalled();
});
