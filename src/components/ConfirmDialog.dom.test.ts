// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

it("keeps Cancel focused without scrolling past a long deletion warning", async () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const root = createRoot(document.createElement("div"));
  const onConfirm = vi.fn();
  const render = (pending: boolean) => act(async () => {
    root.render(createElement(ConfirmDialog, {
      open: true, title: "Delete thread?", body: "Long title ".repeat(100), confirmLabel: "Delete",
      cancelLabel: "Cancel", pending, onConfirm, onCancel: vi.fn(),
    }));
  });
  const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(920);
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  try {
    await render(false);
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    const cancel = dialog.querySelector("button")!;
    expect(cancel.textContent).toBe("Cancel");
    expect(document.activeElement).toBe(cancel);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    await render(true);
    expect(document.activeElement).toBe(dialog);
    await render(false);
    expect(document.activeElement).toBe(cancel);
    expect(onConfirm).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    height.mockRestore();
    focus.mockRestore();
    opener.remove();
  }
});
