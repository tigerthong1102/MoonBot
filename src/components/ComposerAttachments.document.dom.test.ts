// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ComposerAttachments } from "./ComposerAttachments";

it.each(["button", "Escape"])("returns focus to the document after closing with %s", async (method) => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ComposerAttachments, {
      items: [{ id: "doc", kind: "paste", text: "preview", lines: 1, size: 7, webFileName: "doc.odt" }],
      notice: null, onNotice: vi.fn(), onRemove: vi.fn(), onAdd: vi.fn(),
      onChangeCitation: vi.fn(), onDisplayInChatBox: vi.fn(), uploadImage: vi.fn(),
    })));
    const trigger = host.querySelector("bdi")!.closest("button")!;
    trigger.focus();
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
