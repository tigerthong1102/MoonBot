// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useComposerDraft, useDraftFileOffers, prependComposerDraft } from "@/lib/drafts";
import { acceptBrowserPicks, removeBrowserPick, browserPicksFor, takeAllPointed } from "@/lib/browser-picks";
import { useBrowserBatchSend } from "@/lib/browser-batch-send";
import type { Attachment, ImageAttachment } from "@/lib/composer-attachments";
import { ElementEvidencePicker, type PickerHandle } from "./ElementEvidencePicker";
import { annotationSnapshot, pickForNote, reviseNote, putCapture, stageBatch, type Capture, type Tray } from "./evidence-batch";

const upload = vi.hoisted(() => vi.fn<(file: File) => Promise<ImageAttachment | null>>());
const discard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/composer-attachments", async original => ({
  ...await original<typeof import("@/lib/composer-attachments")>(),
  imageAttachmentFromFile: upload, discardUnplacedAttachments: discard,
}));

function capture(id: string, image: string | null = null): Capture {
  return { text: "Site " + id, anchor: id, image, pick: { kind: "browser", what: "element",
    viewport: { width: 390, height: 800 }, pageUrl: "https://example.test", title: "",
    element: { selector: "#" + id, tag: "button", role: "button", text: id, html: "" },
    rect: { x: 0, y: 0, width: 80, height: 24 } } };
}
const image = (name: string): ImageAttachment => ({ kind: "image", path: "/" + name, id: name, name, size: 4, mime: "image/png" });
let root: Root, id: string, thread: string, text: string, attachments: Attachment[];
const send = vi.fn();
let index = 0;
function Composer() {
  const [value, , files] = useComposerDraft(id);
  text = value; attachments = files;
  useDraftFileOffers(id, async () => []);
  useBrowserBatchSend(id, thread, text, attachments, true, send);
  return null;
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  thread = "t" + ++index; id = "bot:b:" + thread;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  send.mockClear(); discard.mockClear(); upload.mockReset().mockImplementation(async file => image(file.name));
  await act(async () => root.render(createElement(Composer)));
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
const make = (...ids: string[]): Tray => ({ notes: ids.map(key => ({ key, before: capture(key, "QUJD"), comment: key })) });
const yes = () => true;

it("delivers three numbered picks once with their own images and restores the exact set on failed send", async () => {
  const tray = make("price", "vat", "pay");
  await act(async () => {
    const one = stageBatch(tray, id, thread, false, yes, true);
    expect(await stageBatch(tray, id, thread, false, yes, true)).toBe("busy");
    expect(await one).toBe("draft");
  });
  expect(text).toContain("#1, #2, #3");
  expect(send).toHaveBeenCalledTimes(1);
  expect(attachments).toHaveLength(3);
  const taken = takeAllPointed(thread, attachments)!;
  expect(taken.pointed.map(p => "note" in p && p.note)).toEqual(["price", "vat", "pay"]);
  expect(browserPicksFor(thread)).toHaveLength(0);
  taken.restore();
  expect(browserPicksFor(thread).map(p => p.picture)).toEqual(attachments.map(a => "name" in a && a.name));
  expect(await stageBatch(tray, id, thread, false, yes)).toBe("busy");
});

it("leaves the draft untouched on the second failure and discards unplaced uploads", async () => {
  const tray = make("a", "b", "c");
  upload.mockResolvedValueOnce(image("one")).mockRejectedValueOnce(new Error("offline"));
  expect(await stageBatch(tray, id, thread, false, yes)).toBe("failed");
  expect(discard).toHaveBeenCalledWith([image("one")]);
  expect(attachments).toEqual([]);
  expect(text).toBe("");
  expect(browserPicksFor(thread)).toEqual([]);
  expect(tray.notes.every(n => !n.staged)).toBe(true);
  await act(async () => { expect(await stageBatch(tray, id, thread, false, yes)).toBe("draft"); });
  expect(attachments).toHaveLength(3);
  expect(send).not.toHaveBeenCalled();
});

it("preserves an edit during upload and refuses delivery after a control change", async () => {
  const tray = make("a", "b");
  const invalid = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  expect(await stageBatch(tray, id, thread, false, invalid)).toBe("absent");
  expect(browserPicksFor(thread)).toHaveLength(0);
  await act(async () => {
    const pending = stageBatch(tray, id, thread, false, yes);
    tray.notes = [{ ...tray.notes[0]!, comment: "new" }, tray.notes[1]!];
    await pending;
  });
  expect(tray.notes.filter(n => !n.staged).map(n => n.comment)).toEqual(["new"]);
  expect(browserPicksFor(thread).map(n => n.note)).toEqual(["a","b"]);
});

it("never sends unrelated text typed while uploading", async () => {
  const tray = make("price");
  await act(async () => {
    const pending = stageBatch(tray, id, thread, false, yes, true);
    prependComposerDraft(id, "private");
    expect(await pending).toBe("busy");
  });
  expect(send).not.toHaveBeenCalled();
  expect(text).toBe("private");
  expect(attachments).toHaveLength(0);
});

it("places viewport hover bounds relative to a picker offset by the sidebar and toolbar", async () => {
  const hover = vi.fn(async () => ({ left: 245, top: 138, width: 80, height: 24 }));
  await act(async () => root.render(createElement(ElementEvidencePicker, {
    ref: createRef<PickerHandle>(), tray: make(), pick: vi.fn(() => true), hover,
    close: vi.fn(), draftId: id, threadId: thread, portable: false, recipient: "Planner",
  })));
  const surface = document.querySelector<HTMLButtonElement>("button[aria-keyshortcuts]")!;
  vi.spyOn(surface, "getBoundingClientRect").mockReturnValue(new DOMRect(200, 100, 390, 800));
  vi.useFakeTimers();
  try {
    await act(async () => {
      surface.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 250, clientY: 140 }));
      await vi.advanceTimersByTimeAsync(110);
    });
    expect(hover).toHaveBeenCalledWith(250, 140);
    const outline = surface.querySelector<HTMLElement>("span.border-accent")!;
    expect([outline.style.left, outline.style.top, outline.style.width, outline.style.height]).toEqual(["45px", "38px", "80px", "24px"]);
  } finally { vi.useRealTimers(); }
});

it("keeps comments for a repeated pick, ignores a stale reply and compares the specific element", async () => {
  const ref = createRef<PickerHandle>(), pick = vi.fn(() => true), tray: Tray = { notes: [] };
  await act(async () => root.render(createElement(ElementEvidencePicker, {
    ref, tray, pick, close: vi.fn(), draftId: id, threadId: thread, portable: false, recipient: "Planner",
  })));
  const click = async (selector: string) => act(async () => { document.querySelector<HTMLElement>(selector)!.click(); });
  await click("button[aria-keyshortcuts]");
  const answer = (requestId: string, evidence: Capture | null) => act(async () => ref.current!.receive({ requestId, evidence }));
  await answer("wrong", capture("x"));
  expect(tray.notes).toHaveLength(0);
  const calls = pick.mock.calls as unknown as [number, number, string, string?][];
  await answer(calls[0]![2], capture("vat"));
  const input = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, "VAT");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(putCapture(tray.notes, capture("vat"))[0]?.comment).toBe("VAT");
  await click("article button.text-accent-text");
  expect(calls.at(-1)![3]).toBe("vat");
  await answer(calls.at(-1)![2], { ...capture("vat"), text: "updated" });
  expect(document.body.textContent).toContain("updated");
  await click("article button.text-accent-text");
  await answer(calls.at(-1)![2], capture("wrong"));
  expect(tray.notes[0]!.after).toBeNull();
  await click("article button");
  expect(tray.notes).toHaveLength(0);
});

it("attaches pasted references to their own note and confirms only the accepted version", async () => {
  const tray = make("price","vat");
  tray.notes[0]!.images = [new File(["png"], "private.png", { type: "image/png" })];
  tray.notes[0]!.intent = "question";
  await act(async () => { expect(await stageBatch(tray,id,thread,false,yes)).toBe("draft"); });
  const batch = takeAllPointed(thread, attachments)!;
  expect(batch.pointed[0]).toMatchObject({ intent:"question", references: [expect.stringMatching(/^note-1-/)] });
  expect(batch.pointed[1]).not.toHaveProperty("references");
  expect(JSON.stringify(batch.pointed)).not.toContain("private.png");
  expect(tray.notes[0]?.accepted).toBeUndefined();
  tray.notes[1] = reviseNote(tray.notes[1]!, { comment:"later edit" });
  acceptBrowserPicks(batch.pointed);
  acceptBrowserPicks(batch.pointed);
  expect(tray.notes[0]).toMatchObject({ staged:true, accepted:true });
  expect(tray.notes[1]).toMatchObject({ comment:"later edit", staged:false, accepted:false });
  expect(tray.watching).toBe(true);
});

it("unlocks a removed draft chip, leaves surviving siblings alone and keeps a failed upload atomic", async () => {
  const tray = make("one","two");
  await act(async () => { await stageBatch(tray,id,thread,false,yes); });
  removeBrowserPick(thread,browserPicksFor(thread)[0]!.id);
  expect(tray.notes.map(n => n.staged)).toEqual([false,true]);
  tray.notes[0]!.images = [new File(["bad"],"x.svg",{type:"image/svg+xml"})];
  await act(async () => { expect(await stageBatch(tray,id,thread,false,yes)).toBe("failed"); });
  expect(discard).toHaveBeenCalled();
  expect(browserPicksFor(thread)).toHaveLength(1);
});

it("only hands off to a still eligible empty destination for review", async () => {
  const tray = make("a","b"), dest = "other-" + index, key = "bot:other:" + dest;
  expect(await stageBatch(tray,key,dest,false,vi.fn().mockReturnValueOnce(true).mockReturnValue(false),false,true)).toBe("absent");
  expect(browserPicksFor(dest)).toHaveLength(0);
  expect(await stageBatch(tray,key,dest,false,yes,false,true)).toBe("draft");
  expect(browserPicksFor(dest)).toHaveLength(2);
  expect(await stageBatch(make("x"),key,dest,false,yes,false,true)).toBe("absent");
  expect(send).not.toHaveBeenCalled();
});

it("keeps the compact view free of markup, even for a hostile element", () => {
  const n = make("line").notes[0]!;
  Object.assign(n.before.pick.element!, { html:"<script>alert(1)</script>", style:"color: red", path:"main > button.save", component:"Totals" });
  const compact = pickForNote(n,false);
  expect(compact.element?.html).toBe("");
  expect(compact.element?.style).toBeUndefined();
  expect(compact.element?.component).toBeUndefined();
  const rich = pickForNote(n,true);
  expect(rich.element?.html).toBe('<button class="save">');
  expect(rich.element?.component).toBe("Totals");
  expect(rich.element?.style).toBe("color: red");
});

it("rechecks a delivered batch serially and preserves new work when a target vanishes", async () => {
  const ref = createRef<PickerHandle>(), pick = vi.fn(() => true), tray = make("price","vat","new");
  tray.notes.slice(0,2).forEach(n => { n.accepted = n.staged = true; });
  tray.review = true;
  await act(async () => root.render(createElement(ElementEvidencePicker, {
    ref, tray, pick, close: vi.fn(), draftId:id, threadId:thread, portable:false, recipient:"Shop",
  })));
  const calls = pick.mock.calls as unknown as [number,number,string,string][];
  expect(calls.map(c => c[3])).toEqual(["price"]);
  await act(async () => ref.current!.receive({requestId:calls[0]![2],evidence:capture("price")}));
  expect(calls.map(c => c[3])).toEqual(["price","vat"]);
  await act(async () => ref.current!.receive({requestId:calls[1]![2],evidence:null}));
  expect(tray.notes[0]!.after?.anchor).toBe("price");
  expect(tray.notes[1]!.after).toBeNull();
  expect(tray.notes[2]!.after).toBeUndefined();
  expect(calls).toHaveLength(2);
});

it("exports only pending annotations and excludes images and private anchors even in detailed mode", () => {
  const tray = make("price", "vat");
  tray.notes[0]!.before.anchor = "private-handle";
  tray.notes[0]!.before.image = "private-crop";
  tray.notes[0]!.comment = "Review price";
  tray.notes[1]!.staged = true;
  const text = annotationSnapshot(tray.notes, true);
  expect(text).not.toMatch(/private|vat/);
  expect(JSON.parse(text)).toMatchObject({
    format: "startupbot.annotations.v1",
    notes: [{ comment: "Review price", untrustedPage: { element: { selector: "#price" } } }],
  });
  expect(annotationSnapshot([tray.notes[1]!], false)).toBe("");
});

it("lets the author cancel inline changes without discarding a later comparison", async () => {
  const tray = make("price");
  tray.notes[0]!.comment = "Original";
  await act(async () => root.render(createElement(ElementEvidencePicker, {
    ref: createRef<PickerHandle>(), tray, pick: vi.fn(), close: vi.fn(), draftId: id, threadId: thread, portable: false, recipient: "Shop",
  })));
  const click = async (selector: string) => act(async () => { document.querySelector<HTMLElement>(selector)!.click(); });
  await click("[data-note-edit]");
  await click("article [aria-pressed]");
  expect(tray.notes[0]?.intent).toBe("change");
  tray.notes[0]!.after = capture("after");
  await click("[data-note-cancel]");
  expect(tray.notes[0]?.comment).toBe("Original");
  expect(tray.notes[0]?.intent).toBeUndefined();
  expect(tray.notes[0]?.after?.anchor).toBe("after");
});
