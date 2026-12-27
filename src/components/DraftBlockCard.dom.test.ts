// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { setRelayLink } from "@/lib/relay-server";
import { createAppStore } from "@/state/app-store";
import { initialState, reducer, type Action, type AppState, type Bot, type Message } from "@/state/store";
import { StoreRefContext } from "@/state/store-ref-context";

const posted = vi.hoisted(() => [] as Array<{ path: string; body: unknown }>);
const tags = vi.hoisted(() => [] as Array<string | null>);
const receipt = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
const copied = vi.hoisted(() => vi.fn(async (_text: string) => "copied"));
const composed = vi.hoisted(() => [] as Array<{ id: string; text: string }>);
vi.mock("@/lib/clipboard-write", async original => ({
  ...await original<typeof import("@/lib/clipboard-write")>(), copyText: copied,
}));
vi.mock("@/state/store", async (original) => ({
  ...await original<typeof import("@/state/store")>(),
  api: async (path: string, init?: { body?: string; headers?: HeadersInit }) => {
    tags.push(new Headers(init?.headers).get("If-Match"));
    posted.push({ path, body: JSON.parse(init?.body ?? "null") });
    return receipt();
  },
}));
vi.mock("@/lib/drafts", async (original) => ({
  ...await original<typeof import("@/lib/drafts")>(),
  appendComposerDraft: (id: string, text: string) => { composed.push({ id, text }); },
}));

const block: Message = {
  id: "m1", role: "bot", kind: "text", at: 1, text: "LinkedIn post\n\nWe shipped it.",
  draftBlock: { botId: "b1", title: "LinkedIn post", text: "We shipped it." },
};

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  posted.length = tags.length = 0;
  receipt.mockReset().mockResolvedValue({ ok: true });
  copied.mockClear();
  composed.length = 0;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

async function shown(message: Message = block, viewOnly = false, threadId = "t1") {
  const { DraftBlockCard } = await import("./DraftBlockCard");
  await act(async () => { root.render(createElement(DraftBlockCard, { botId: "b1", message, threadId, viewOnly })); });
}

const saved = (text: string, editedAt: number) => ({ ...block.draftBlock!, text, editedAt });

function chatStore() {
  const bot = { id: "b1", threadId: "t1", messages: [block] } as Bot;
  const store = createAppStore<AppState, Action, Message>(reducer, { ...initialState, bots: [bot] }, () => () => {});
  const ref = { state: store.getState, dispatch: store.dispatch };
  store.handleFrames(message => store.dispatch({ type: "messagePatched", threadId: "t1", message }));
  const row = () => store.getState().bots[0]!.messages[0]!;
  async function show() {
    const { DraftBlockCard } = await import("./DraftBlockCard");
    await act(async () => root.render(createElement(StoreRefContext.Provider, { value: ref },
      createElement(DraftBlockCard, { botId: bot.id, threadId: bot.threadId, message: row() }))));
  }
  return { store, row, show };
}

const buttons = () => [...container.querySelectorAll("button")].map((one) => one.textContent);
const click = async (label: string) => { await act(async () => { [...container.querySelectorAll("button")].find((one) => one.textContent === label)!.click(); }); };

function type(field: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("the draft block", () => {
  it("shows the draft in an editable box with Copy and Use in message", async () => {
    await shown();
    expect(container.textContent).toContain("LinkedIn post");
    expect(container.querySelector("textarea")!.value).toBe("We shipped it.");
    expect(buttons()).toEqual(["Copy", "Use in message"]);
  });

  it("saves the person's edit", async () => {
    await shown();
    await act(async () => { type(container.querySelector("textarea")!, "We shipped it today."); });
    expect(buttons()).toEqual(["Save", "Cancel", "Copy", "Use in message"]);
    await click("Save");
    expect(tags).toEqual(['"draft-0"']);
    expect(posted).toEqual([{ path: "/api/draft-block", body: { threadId: "t1", messageId: "m1", text: "We shipped it today." } }]);
    await shown({ ...block, draftBlock: saved("We shipped it today.", 7) });
    expect(buttons()).toEqual(["Copy", "Use in message"]);
  });

  it("uses the redacted receipt immediately and saves again before the live update arrives", async () => {
    await shown();
    const field = container.querySelector("textarea")!;
    receipt.mockResolvedValueOnce({ ok: true, draftBlock: saved("Masked", 10) })
      .mockResolvedValueOnce({ ok: true, draftBlock: saved("Revised", 11) });
    await act(async () => type(field, "Before masking"));
    await click("Save");
    expect(field.value).toBe("Masked");
    expect(buttons()).toEqual(["Copy", "Use in message"]);
    await click("Copy");
    expect(copied).toHaveBeenCalledExactlyOnceWith("Masked");
    await click("Use in message");
    expect(composed).toEqual([{ id: "bot:b1:t1", text: "Masked" }]);
    await act(async () => type(field, "Revised"));
    await click("Save");
    expect(tags).toEqual(['"draft-0"', '"draft-10"']);
    await shown({ ...block, draftBlock: saved("Masked", 10) });
    expect(field.value).toBe("Revised");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("restores the saved revision after leaving and reopening chat before the live patch", async () => {
    const { show, row, store } = chatStore();
    await show();
    receipt.mockResolvedValueOnce({ ok: true, draftBlock: saved("Masked", 10) })
      .mockResolvedValueOnce({ ok: true, draftBlock: saved("Revised", 11) });
    await act(async () => type(container.querySelector("textarea")!, "Before masking"));
    await click("Save");
    await act(async () => root.render(null));
    await show();
    expect(container.querySelector("textarea")!.value).toBe("Masked");
    expect(row().text).toBe("LinkedIn post\n\nMasked");
    await act(async () => type(container.querySelector("textarea")!, "Revised"));
    await click("Save");
    expect(tags).toEqual(['"draft-0"', '"draft-10"']);
    store.dispatch({ type: "messagePatched", threadId: "t1", message: { ...block, draftBlock: saved("Masked", 10) } });
    expect(row().draftBlock).toEqual(saved("Revised", 11));
    expect(row().text).toBe("LinkedIn post\n\nRevised");
  });

  it.each([0, 12])("merges into the latest held message after flushing a queued revision %i", async revision => {
    const { show, row, store } = chatStore();
    const pending = Promise.withResolvers<unknown>();
    receipt.mockReturnValueOnce(pending.promise);
    await show();
    await act(async () => type(container.querySelector("textarea")!, "First"));
    await click("Save");
    await act(async () => root.render(null));
    const remote = revision ? saved("Newer", revision) : block.draftBlock!;
    store.enqueueFrame({ ...block, draftBlock: remote, text: "LinkedIn post\n\n" + remote.text, steered: true });
    await act(async () => pending.resolve({ ok: true, draftBlock: saved("Masked", 10) }));
    expect(row().steered).toBe(true);
    expect(row().draftBlock).toEqual(revision ? remote : saved("Masked", 10));
    await show();
    expect(container.querySelector("textarea")!.value).toBe(revision ? "Newer" : "Masked");
  });

  it("does not transfer a late receipt to a cleared transcript or a new store reusing the same IDs", async () => {
    const { show, row, store } = chatStore();
    const pending = Promise.withResolvers<unknown>();
    receipt.mockReturnValueOnce(pending.promise);
    await show();
    await act(async () => type(container.querySelector("textarea")!, "First"));
    await click("Save");
    await act(async () => root.render(null));
    store.dispatch({ type: "messagesCleared", threadId: "t1" });
    store.dispatch({ type: "messageAdded", threadId: "t1", message: block });
    const other = chatStore();
    await other.show();
    await act(async () => pending.resolve({ ok: true, draftBlock: saved("Masked", 10) }));
    expect(row().draftBlock).toEqual(block.draftBlock);
    expect(other.row().draftBlock).toEqual(block.draftBlock);
    expect(container.querySelector("textarea")!.value).toBe(block.draftBlock!.text);
  });

  it("keeps a saved draft and its revision when an older reconnect snapshot arrives before the live patch", async () => {
    const { store, row, show } = chatStore();
    const before = store.getState().bots[0]!;
    receipt.mockResolvedValueOnce({ ok: true, draftBlock: saved("Masked", 10) });
    await show();
    await act(async () => type(container.querySelector("textarea")!, "First"));
    await click("Save");
    await act(async () => root.render(null));
    expect(row().draftBlock).toEqual(saved("Masked", 10));
    const hydrate = (bot: Bot) => store.dispatch({ type: "hydrate", bots: [bot], groups: [], computerControl: {} });
    hydrate({ ...before, messages: [{ ...block, parentId: "parent" }] });
    await show();
    expect(row()).toMatchObject({ parentId: "parent", text: "LinkedIn post\n\nMasked" });
    expect(container.querySelector("textarea")!.value).toBe("Masked");
    await act(async () => type(container.querySelector("textarea")!, "Next"));
    await click("Save");
    expect(tags.at(-1)).toBe('"draft-10"');
    hydrate({ ...before, messages: [{ ...block, draftBlock: saved("Newer", 11) }] });
    expect(row().draftBlock).toEqual(saved("Newer", 11));
    hydrate({ ...before, threadId: "different" });
    expect(row().draftBlock).toEqual(block.draftBlock);
  });

  it("drops an in-flight save if the server connection is replaced", async () => {
    const { show, row } = chatStore();
    const pending = Promise.withResolvers<unknown>();
    receipt.mockReturnValueOnce(pending.promise);
    await show();
    await act(async () => type(container.querySelector("textarea")!, "First"));
    await click("Save");
    setRelayLink({ fetch: vi.fn(), close: vi.fn() });
    try {
      await act(async () => pending.resolve({ ok: true, draftBlock: saved("Masked", 10) }));
      expect(row().draftBlock).toEqual(block.draftBlock);
      expect(container.querySelector("textarea")!.value).toBe("First");
    } finally {
      setRelayLink(null);
    }
  });

  it("preserves only the matching bot, thread, message and author across held transcripts", () => {
    const { store } = chatStore();
    const state = store.getState();
    const action = { type: "draftBlockSaved", botId: "b1", threadId: "t1", messageId: "m1", at: 1,
      author: "b1", editedAt: 10, text: "Masked", clearRevision: 0, deletionRevision: 0 } as const;
    for (const change of [{ botId: "other" }, { threadId: "other" }, { messageId: "other" },
      { author: "other" }, { at: 2 }, { deletionRevision: 1 }]) {
      expect(reducer(state, { ...action, ...change })).toBe(state);
    }
    const held = reducer({ ...state, forkPanel: {
      kind: "bot", ownerId: "b1", threadId: "t1", messages: [block], activeLeafId: "m1",
      loading: false, loadId: "fork", loadFailed: false,
    } }, action);
    const stale = reducer(held, { type: "forkPanelMessage", threadId: "t1", patch: true, message: block });
    expect(stale.forkPanel?.messages[0]?.draftBlock).toEqual(saved("Masked", 10));
    const refresh = reducer(held, { type: "forkPanelRefresh", threadId: "t1", loadId: "fork", held: new Set(["m1"]),
      page: { activeLeafId: "m1", hasMore: false, messages: [block] } });
    expect(refresh.forkPanel?.messages[0]?.draftBlock).toEqual(saved("Masked", 10));
  });

  it.each([10, 11])("keeps a live revision %i that arrived before the receipt", async revision => {
    const pending = Promise.withResolvers<unknown>();
    receipt.mockReturnValueOnce(pending.promise);
    await shown();
    const field = container.querySelector("textarea")!;
    await act(async () => type(field, "Before masking"));
    await click("Save");
    const remote = saved(revision === 10 ? "Masked" : "Newer", revision);
    await shown({ ...block, draftBlock: remote });
    await act(async () => pending.resolve({ ok: true, draftBlock: saved("Masked", 10) }));
    expect(field.value).toBe(remote.text);
    expect(buttons()).toEqual(["Copy", "Use in message"]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => type(field, "Next"));
    await click("Save");
    expect(tags.at(-1)).toBe('"draft-' + revision + '"');
  });

  it("keeps an edit made after submission when the receipt arrives", async () => {
    const pending = Promise.withResolvers<unknown>();
    receipt.mockReturnValueOnce(pending.promise);
    await shown();
    const field = container.querySelector("textarea")!;
    await act(async () => type(field, "First"));
    await click("Save");
    await act(async () => type(field, "Next"));
    await act(async () => pending.resolve({ ok: true, draftBlock: saved("First", 9) }));
    expect(field.value).toBe("Next");
    await click("Save");
    expect(tags).toEqual(['"draft-0"', '"draft-9"']);
  });

  it("keeps both a later edit and a newer remote patch when the save reply arrives last", async () => {
    const pending = Promise.withResolvers<unknown>();
    receipt.mockReturnValueOnce(pending.promise);
    await shown();
    const field = container.querySelector("textarea")!;
    await act(async () => type(field, "First"));
    await click("Save");
    await act(async () => type(field, "Local edit"));
    await shown({ ...block, draftBlock: saved("Remote edit", 10) });
    await act(async () => pending.resolve({ ok: true, draftBlock: saved("First", 9) }));
    expect(field.value).toBe("Local edit");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Remote edit");
    await click("Save");
    expect(posted).toHaveLength(1);
    await click("Cancel");
    expect(field.value).toBe("Remote edit");
  });

  it("keeps a late receipt out of another thread reusing the message ID", async () => {
    const pending = Promise.withResolvers<unknown>();
    receipt.mockReturnValueOnce(pending.promise);
    await shown();
    await act(async () => type(container.querySelector("textarea")!, "First"));
    await click("Save");
    await shown({ ...block, draftBlock: saved("Other", 4) }, false, "t2");
    const field = container.querySelector("textarea")!;
    expect(field.value).toBe("Other");
    await act(async () => type(field, "Other edit"));
    await act(async () => pending.resolve({ ok: true, draftBlock: saved("First", 10) }));
    expect(field.value).toBe("Other edit");
    await click("Save");
    expect(tags).toEqual(['"draft-0"', '"draft-4"']);
  });

  it.each([null, saved("Old", 4), saved("Invalid", 5.5), { ...saved("Wrong bot", 5), botId: "b2" }])(
    "rejects an invalid receipt %j without losing the local edit", async draftBlock => {
      receipt.mockResolvedValueOnce({ ok: true, draftBlock });
      await shown({ ...block, draftBlock: saved("Original", 4) });
      const field = container.querySelector("textarea")!;
      await act(async () => type(field, "Local"));
      await click("Save");
      expect(field.value).toBe("Local");
      expect(container.querySelector('[role="alert"]')).not.toBeNull();
      await click("Save");
      expect(tags).toEqual(['"draft-4"', '"draft-4"']);
    },
  );

  it("retains the submitted text on a rejected stale write", async () => {
    receipt.mockRejectedValueOnce(new Error("Draft changed"));
    await shown();
    const field = container.querySelector("textarea")!;
    await act(async () => type(field, "Local"));
    await click("Save");
    expect(field.value).toBe("Local");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Draft changed");
  });

  it("preserves both versions and requires cancel or reconciliation after a remote save", async () => {
    await shown();
    const field = container.querySelector("textarea")!;
    await act(async () => { type(field, "Local"); });
    await shown({ ...block, draftBlock: { ...block.draftBlock!, text: "Phone", editedAt: 17 } });
    await click("Save");
    expect(posted).toEqual([]);
    expect(field.value).toBe("Local");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Phone");
    await click("Cancel");
    expect(field.value).toBe("Phone");
    await act(async () => { type(field, "Reconciled"); });
    await click("Save");
    expect(tags).toEqual(['"draft-17"']);
  });

  it("puts the edited text in the message box", async () => {
    await shown();
    await act(async () => { type(container.querySelector("textarea")!, "Shorter."); });
    await click("Use in message");
    expect(composed).toEqual([{ id: "bot:b1:t1", text: "Shorter." }]);
    expect(posted).toEqual([]);
  });

  it("is view-only in a room", async () => {
    await shown(block, true);
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.textContent).toContain("We shipped it.");
    expect(buttons()).toEqual(["Copy"]);
  });
});
