// @vitest-environment happy-dom
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { emptyReview, changeReview, REVIEW_PATH, type WorkspaceReview } from "../../shared/workspace-review";
import { ReviewShelf } from "./WorkspaceReview";

const call = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api: call }));
vi.mock("@/lib/i18n", () => ({ t: (s: string) => s }));

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.unstubAllGlobals(); });

it("uses roster qualifiers for duplicate pin names without saving them into shared labels", async () => {
  const dom = document.createElement("div");
  const root = createRoot(dom);
  const pins = ["a", "b"].map(id => ({ key: "bot:" + id, label: "Lin" }));
  const board = { ...emptyReview(), pins };
  const open = vi.fn();
  call.mockReset().mockResolvedValue(board);
  try {
    await act(async () => { root.render(createElement(ReviewShelf, {
      choices: pins, local: [], folded: false, open, apply: () => true,
      botNames: new Map([["a", "Lin · #1"], ["b", "Lin · #2"]]),
    })); });
    await act(async () => { dom.querySelector("button")!.click(); });
    const target = dom.querySelector<HTMLButtonElement>('[data-review-pin="bot:b"] button')!;
    expect(target.textContent).toBe("Lin · #2");
    expect(dom.querySelector('[aria-label="sidebar.bot.unpin · Lin · #2"]')).toBeTruthy();
    await act(async () => { target.click(); });
    expect(open).toHaveBeenCalledWith("bot:b");
    expect(call).toHaveBeenCalledTimes(1);
    expect(board.pins[1]?.label).toBe("Lin");
  } finally {
    await act(async () => { root.unmount(); });
    call.mockReset();
  }
});

it("never uploads a local pin or a draft on open, keeps failed edits and applies explicit pin order", async () => {
  const dom = document.createElement("div");
  document.body.appendChild(dom);
  const root = createRoot(dom);
  const note = { id: crypto.randomUUID(), text: "<script>unsafe</script>", done: false };
  const pin = { key: "folder:f", label: "Folder" };
  let remote: WorkspaceReview = { ...emptyReview(), notes: [note] };
  const apply = vi.fn(() => true);
  let loseReply = false;
  call.mockImplementation(async (path, init) => {
    expect(path).toBe(REVIEW_PATH);
    if (!init.body) return remote;
    const result = changeReview(remote, JSON.parse(init.body));
    if (result.status !== 200) throw Error("review_changed");
    remote = result.review;
    if (loseReply) throw Error("network");
    return remote;
  });
  function click(label: string) {
    const button = Array.from(dom.querySelectorAll("button")).find(b =>
      (b.getAttribute("aria-label") ?? b.textContent)?.includes(label));
    expect(button).toBeDefined();
    return act(async () => { button!.click(); });
  }
  try {
    await act(async () => { root.render(createElement(ReviewShelf, {
      choices: [pin], local: [pin], apply, open: vi.fn(), folded: false,
    })); });
    expect(call).not.toHaveBeenCalled();
    await click("room.kenNotes");
    expect(dom.querySelector("script")).toBeNull();
    expect(dom.textContent).toContain(note.text);
    expect(remote.pins).toEqual([]);
    remote = { ...remote, pins: Array.from({length:64}, (_, i) => ({key: "folder:" + i, label: "F" + i})) };
    await click("activity.refresh");
    const full = Array.from(dom.querySelectorAll("button")).find(b => b.textContent?.includes("65 / 64"));
    expect(full?.disabled).toBe(true);
    const before = call.mock.calls.length;
    await click("65 / 64");
    expect(call.mock.calls).toHaveLength(before);
    remote = { ...remote, pins: [] };
    await click("activity.refresh");
    await click("burst.edit");
    expect(dom.querySelector<HTMLButtonElement>('[aria-label="common.done"]')?.disabled).toBe(true);
    remote = { ...remote, revision: crypto.randomUUID() };
    await click("common.save");
    expect(dom.querySelector('[role="alert"]')).toBeTruthy();
    expect(dom.querySelector("textarea")?.value).toBe(note.text);
    await click("activity.refresh");
    await click("common.cancel");
    await click("(1) →");
    expect(remote.pins).toEqual([pin]);
    const unpin = dom.querySelector<HTMLButtonElement>('[aria-label^="sidebar.bot.unpin"]')!;
    expect(unpin.querySelector("svg.lucide-pin-off")).toBeTruthy();
    expect(dom.querySelector('[aria-label="common.delete"] svg.lucide-trash-2')).toBeTruthy();
    for (const control of dom.querySelectorAll<HTMLButtonElement>("button[aria-label]")) {
      expect(control.title).toBe(control.getAttribute("aria-label"));
    }
    await click("sidebar.section.pinned →");
    expect(apply).toHaveBeenCalledWith(remote);
    await click("common.done");
    expect(remote.notes[0]?.done).toBe(true);

    const input = dom.querySelector("textarea")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(input, "Keep this exactly once");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    loseReply = true;
    await click("common.save");
    expect(remote.notes).toHaveLength(2);
    expect(input.value).toBe("Keep this exactly once");
    expect(dom.querySelector('[role="alert"]')).toBeTruthy();
    loseReply = false;
    await click("activity.refresh");
    expect(input.value).toBe("");
    expect(dom.querySelector('[role="alert"]')).toBeNull();
    await click("common.save");
    expect(remote.notes).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    dom.remove();
  }
});

it.each([
  ["edit", "unchanged"],
  ["insert", "unchanged"],
  ["edit", "changed"],
  ["insert", "changed"],
  ["edit", "completed"],
  ["insert", "completed"],
  ["edit", "removed"],
] as const)("keeps a continued %s bound to the saved ID after a lost reply and a refresh (%s)", async (kind, remoteAction) => {
  const dom = document.body.appendChild(document.createElement("div"));
  const root = createRoot(dom);
  const original = { id: crypto.randomUUID(), text: "First draft", done: false };
  let remote: WorkspaceReview = { ...emptyReview(), notes: kind === "edit" ? [original] : [] };
  let writes = 0;
  call.mockReset().mockImplementation(async (path, init) => {
    expect(path).toBe(REVIEW_PATH);
    if (!init.body) return remote;
    const result = changeReview(remote, JSON.parse(init.body));
    if (result.status !== 200) throw Error("review_changed");
    remote = result.review;
    if (++writes === 1) throw Error("lost reply");
    return remote;
  });
  const button = (label: string) => Array.from(dom.querySelectorAll("button")).find(b =>
    (b.getAttribute("aria-label") ?? b.textContent)?.includes(label))!;
  const click = (label: string) => act(async () => { button(label).click(); });
  const type = (text: string) => act(async () => {
    const editor = dom.querySelector("textarea")!;
    expect(editor.disabled).toBe(false);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, text);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  try {
    await act(async () => root.render(createElement(ReviewShelf, {
      choices: [], local: [], apply: vi.fn(), open: vi.fn(), folded: false,
    })));
    await click("room.kenNotes");
    if (kind === "edit") await click("burst.edit");
    await type("Saved once");
    await click("common.save");
    expect(dom.querySelector('[role="alert"]')).toBeTruthy();
    const saved = remote.notes[0]!;
    expect(saved.text).toBe("Saved once");
    if (kind === "edit") expect(saved.id).toBe(original.id);
    await type("Saved once and continued");
    if (remoteAction !== "unchanged") {
      remote = { ...remote, revision: crypto.randomUUID(), notes: remoteAction === "removed" ? []
        : [remoteAction === "completed" ? { ...saved, done: true } : { ...saved, text: "From another device" }] };
    }
    const before = remote;
    if (kind === "edit") await click("activity.refresh");
    else await act(async () => { window.dispatchEvent(new Event("startupbot-workspace-review-changed")); });
    expect(dom.querySelector("textarea")?.value).toBe("Saved once and continued");
    expect(button("common.save").disabled).toBe(remoteAction !== "unchanged");
    if (remoteAction !== "removed") expect(button("common.done").disabled).toBe(true);
    await click("common.save");
    if (remoteAction === "unchanged") {
      expect(remote.notes).toEqual([{ ...saved, text: "Saved once and continued" }]);
      expect(writes).toBe(2);
      expect(dom.querySelector("textarea")?.value).toBe("");
    } else {
      expect(remote).toBe(before);
      expect(writes).toBe(1);
      expect(dom.querySelector('[role="alert"]')).toBeTruthy();
      await click("common.cancel");
      expect(dom.querySelector("textarea")?.value).toBe("");
    }
  } finally {
    await act(async () => root.unmount());
    dom.remove();
  }
});

it("coalesces an update during a read and hides notes after the session ends", async () => {
  const dom = document.body.appendChild(document.createElement("div"));
  const root = createRoot(dom);
  const note = { id: crypto.randomUUID(), text: "Sensitive draft", done: false };
  const first = { ...emptyReview(), notes: [note] };
  const second = { ...emptyReview(), notes: [{ ...note, text: "Updated remotely" }] };
  let resolve!: (value: WorkspaceReview) => void;
  const delayed = new Promise<WorkspaceReview>(accept => { resolve = accept; });
  call.mockReset().mockResolvedValueOnce(first).mockReturnValueOnce(delayed).mockResolvedValueOnce(second);
  const notify = () => window.dispatchEvent(new Event("startupbot-workspace-review-changed"));
  try {
    await act(async () => root.render(createElement(ReviewShelf, {
      choices: [], local: [], apply: vi.fn(), open: vi.fn(), folded: false,
    })));
    await act(async () => { dom.querySelector("button")!.click(); });
    expect(dom.textContent).toContain(note.text);
    const editor = dom.querySelector("textarea")!;
    editor.focus();
    await act(async () => { notify(); notify(); notify(); });
    expect(editor.disabled).toBe(false);
    expect(document.activeElement).toBe(editor);
    expect(call).toHaveBeenCalledTimes(2);
    await act(async () => { resolve(first); });
    expect(call).toHaveBeenCalledTimes(3);
    expect(dom.textContent).toContain("Updated remotely");
    await act(async () => { dom.querySelector<HTMLButtonElement>('button[aria-label="burst.edit"]')!.click(); });
    expect(dom.querySelector("textarea")?.value).toBe("Updated remotely");
    call.mockRejectedValueOnce(Object.assign(new Error("Expired"), { status: 401 }));
    await act(async () => { notify(); });
    expect(dom.textContent).not.toContain("Updated remotely");
    expect(dom.querySelector("textarea")).toBeNull();
    call.mockResolvedValueOnce(emptyReview());
    await act(async () => { notify(); });
    expect(dom.querySelector("textarea")?.value).toBe("");
    expect(call.mock.calls.every(([,init]) => !init.body)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    dom.remove();
  }
});
