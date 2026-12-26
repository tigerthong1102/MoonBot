// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ComposerAttachments } from "./ComposerAttachments";

it.each([
  { method: "button", initiallyFocused: true }, { method: "Escape", initiallyFocused: true },
  { method: "button", initiallyFocused: false }, { method: "Escape", initiallyFocused: false },
])("returns focus after $method (card initially focused: $initiallyFocused)", async ({ method, initiallyFocused }) => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ComposerAttachments, {
      items: [{ id: "doc", kind: "paste", text: "preview", lines: 1, size: 7, webFileName: "doc.odt" }],
      notice: null, onNotice: vi.fn(), onRemove: vi.fn(), onAdd: vi.fn(),
      onChangeCitation: vi.fn(), onDisplayInChatBox: vi.fn(), uploadImage: vi.fn(),
    })));
    const trigger = host.querySelector("bdi")!.closest("button")!;
    // Safari may leave focus outside a pointer-activated button; exercise both that path and keyboard activation.
    if (initiallyFocused) trigger.focus();
    else expect(document.activeElement).not.toBe(trigger);
    await act(async () => trigger.click());
    const modal = document.querySelector<HTMLElement>('.ui-modal[role="dialog"][aria-label="doc.odt"]')!;
    expect(document.activeElement).toBe(modal);
    const close = modal.querySelector("button")!;
    close.focus();
    await act(async () => {
      if (method === "button") close.click();
      else close.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(modal.isConnected).toBe(false);
    expect(document.activeElement).toBe(trigger);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps scans in their document and removes only the selected original photo slot", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const remove = vi.fn();
  const onRemove = vi.fn();
  try {
    await act(async () => root.render(createElement(ComposerAttachments, {
      items: ["scan.pdf", "report.xlsx", "draft.docx", "deck.pptx", "data.csv"].map((name) => ({
        id: name, kind: "paste" as const, text: "test", lines: 1, size: 4, webFileName: name,
      })),
      browserPhotos: {
        photos: ["page1", "page2", "photo"], owners: ["scan.pdf", "scan.pdf", ""],
        remove, reading: false, extractText: vi.fn(),
      },
      onBrowserDrop: vi.fn(), notice: null, onNotice: vi.fn(), onRemove, onAdd: vi.fn(),
      onChangeCitation: vi.fn(), onDisplayInChatBox: vi.fn(), uploadImage: vi.fn(),
    })));
    const photos = host.querySelector("[data-browser-picture]")!;
    expect(photos.textContent).toBe("");
    expect(photos.querySelectorAll("img")).toHaveLength(1);
    expect(photos.querySelector("img")?.getAttribute("src")).toBe("photo");
    photos.querySelectorAll("button")[1]!.click();
    expect(remove).toHaveBeenCalledWith(2);
    const cards = host.querySelectorAll("[data-browser-document]");
    expect(cards).toHaveLength(5);
    cards[1]!.querySelectorAll("button")[1]!.click();
    expect(onRemove).toHaveBeenCalledWith("report.xlsx");
    await act(async () => cards[0]!.querySelector("button")!.click());
    expect(Array.from(document.querySelectorAll('[role="dialog"] img'), image => image.getAttribute("src")))
      .toEqual(["page1", "page2"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
