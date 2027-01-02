// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { annotationKeys, setAnnotationKey } from "@/lib/annotation-shortcuts";
import { ElementEvidencePicker, type PickerHandle } from "./ElementEvidencePicker";
import { KeyboardShortcutsModal } from "../KeyboardShortcutsModal";

const storageKey = "startupbot.annotation-keys.v1";
const mount = () => createRoot(document.body.appendChild(document.createElement("div")));
let root: ReturnType<typeof mount>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = mount();
  setAnnotationKey();
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  setAnnotationKey();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("rejects corrupt settings and duplicate choices, allows disabling multiple keys and restores defaults", () => {
  for (const bad of ["AAD", "GD", " A ", "123", "aGd"]) {
    localStorage.setItem(storageKey, bad);
    expect(annotationKeys()).toBe("AGD");
  }
  setAnnotationKey("pick", "D");
  expect(annotationKeys()).toBe("AGD");
  setAnnotationKey("pick", "-");
  setAnnotationKey("element", "-");
  expect(annotationKeys()).toBe("--D");
  setAnnotationKey("pen", "A");
  expect(localStorage.getItem(storageKey)).toBe("--A");
  setAnnotationKey();
  expect(localStorage.getItem(storageKey)).toBeNull();
});

it("keeps shortcuts usable for the session with device storage disabled", () => {
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("private window"); });
  setAnnotationKey("pen", "Q");
  expect(annotationKeys()).toBe("AGQ");
});

it("rebinds the open picker without eating composed, repeated or modified keys", async () => {
  const switchTool = vi.fn();
  await act(async () => root.render(createElement(ElementEvidencePicker, {
    ref: createRef<PickerHandle>(), tray: { notes: [] }, pick: () => true, close: vi.fn(),
    draftId: "demo", portable: false, recipient: "Test", switchTool,
  })));
  const target = document.querySelector<HTMLButtonElement>("button[aria-keyshortcuts]")!;
  const key = (letter: string, extra?: KeyboardEventInit) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: letter, ...extra }));
  await act(async () => { setAnnotationKey("pen", "P"); });
  expect(document.querySelector('button[aria-keyshortcuts="P"]')).toBeTruthy();
  for (const extra of [{ ctrlKey: true }, { repeat: true }, { shiftKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) key("p", extra);
  key("d");
  expect(switchTool).not.toHaveBeenCalled();
  expect(key("p")).toBe(false);
  expect(switchTool).toHaveBeenCalledWith("pen");
  await act(async () => {
    localStorage.setItem(storageKey, "A-J");
    window.dispatchEvent(new StorageEvent("storage", {key: storageKey}));
  });
  key("g"); key("p");
  expect(switchTool).toHaveBeenCalledTimes(1);
  key("j");
  expect(switchTool).toHaveBeenCalledTimes(2);
});

it("lists configured keys in keyboard shortcuts and resets them", async () => {
  setAnnotationKey("pick", "V");
  await act(async () => root.render(createElement(KeyboardShortcutsModal, { open: true, onClose: vi.fn() })));
  const panel = document.querySelector("dialog section")!;
  expect(panel.textContent).toContain("Select a web element");
  expect(panel.textContent).toContain("V");
  await act(async () => { panel.querySelector("button")!.click(); });
  expect(annotationKeys()).toBe("AGD");
});
