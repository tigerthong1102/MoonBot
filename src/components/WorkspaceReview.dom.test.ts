// @vitest-environment happy-dom
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { emptyReview, changeReview, REVIEW_PATH, type WorkspaceReview } from "../../shared/workspace-review";
import { ReviewShelf } from "./WorkspaceReview";

const call = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api: call }));
vi.mock("@/lib/i18n", () => ({ t: (s: string) => s }));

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
    await click("burst.edit");
    remote = { ...remote, revision: crypto.randomUUID() };
    await click("common.save");
    expect(dom.querySelector('[role="alert"]')).toBeTruthy();
    expect(dom.querySelector("textarea")?.value).toBe(note.text);
    await click("activity.refresh");
    await click("common.cancel");
    await click("(1) →");
    expect(remote.pins).toEqual([pin]);
    await click("sidebar.section.pinned →");
    expect(apply).toHaveBeenCalledWith(remote);
    await click("app.done");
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
