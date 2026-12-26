// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommandAllowlistDialog } from "./CommandAllowlistDialog";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { instances: [] } }), api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("checks an exact command and folder in the current bot without posting it, and stops duplicate saves", async () => {
  const root = createRoot(document.createElement("div"));
  const context = { cwd: "/reports", providerInstanceId: "local" };
  api.mockResolvedValue({ context, supported: true, rules: [{ id: "one", command: "git status", ...context }] });
  const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const shown = () => document.querySelector("output")?.dataset.commandScope;
  try {
    await act(async () => { root.render(createElement(CommandAllowlistDialog, { botId: "reports", botName: "Reports", onClose: vi.fn() })); });
    const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    type(document.querySelector("textarea")!, "git status");
    expect(shown()).toBe("saved");
    expect(submit.disabled).toBe(true);
    act(() => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    type(document.querySelector("input")!, "/reports ");
    expect(shown()).toBe("folder");
    expect(submit.disabled).toBe(false);
    type(document.querySelector("textarea")!, "git status --short");
    expect(shown()).toBe("command");
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0][1].method).toBeUndefined();
  } finally { act(() => root.unmount()); }
});
