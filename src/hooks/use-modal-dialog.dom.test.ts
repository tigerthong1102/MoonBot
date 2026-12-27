// @vitest-environment happy-dom
import { createElement, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { useModalDialog } from "./use-modal-dialog";

function Dialog() {
  const ref = useRef<HTMLDivElement>(null);
  useModalDialog(ref, () => {});
  return createElement("div", { ref, role: "dialog", tabIndex: -1 },
    createElement("button", { type: "button" }, "Close"),
    createElement("a", { href: "https://example.com/source" }, "Source"),
    createElement("a", null, "Not a link"),
    createElement("button", { type: "button", hidden: true }, "Hidden"),
    createElement("div", { inert: true }, createElement("button", { type: "button" }, "Inert")),
    createElement("button", { type: "button", tabIndex: -1 }, "Skipped"),
  );
}

let root: Root | null = null;
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const tab = (shiftKey = false) => {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(event);
  return event;
};
const named = (text: string) => [...document.querySelectorAll<HTMLElement>("button, a")].find((element) => element.textContent === text)!;

describe("modal dialog focus trap", () => {
  it("reaches transcript links and skips hidden, inert and untabbable controls", () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => root!.render(createElement(Dialog)));

    named("Close").focus();
    expect(tab().defaultPrevented).toBe(false);
    named("Source").focus();
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(named("Close"));
    expect(tab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(named("Source"));
  });
});

function Disclosures() {
  const ref = useRef<HTMLDivElement>(null);
  useModalDialog(ref, () => {}, { cycleTab: true });
  return createElement("div", { ref, role: "dialog", tabIndex: -1 },
    createElement("button", { type: "button" }, "Start"),
    createElement("details", null,
      createElement("summary", null, "Reprint"),
      createElement("button", { type: "button" }, "Replace"),
      createElement("details", null,
        createElement("summary", null, "Pair cashier"),
        createElement("button", { type: "button" }, "Pair")),
    ),
    createElement("button", { type: "button" }, "Finish"),
  );
}

it("cycles through visible disclosures and enters their controls only after expansion", () => {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root!.render(createElement(Disclosures)));
  const [outer, inner] = document.querySelectorAll("details");
  const [first, second] = document.querySelectorAll("summary");
  named("Start").focus();
  tab(); expect(document.activeElement).toBe(first);
  tab(); expect(document.activeElement).toBe(named("Finish"));
  tab(true); expect(document.activeElement).toBe(first);
  outer!.open = true;
  tab(); expect(document.activeElement).toBe(named("Replace"));
  tab(); expect(document.activeElement).toBe(second);
  tab(); expect(document.activeElement).toBe(named("Finish"));
  inner!.open = true;
  tab(true); expect(document.activeElement).toBe(named("Pair"));
  outer!.open = false;
  named("Finish").focus();
  tab(true); expect(document.activeElement).toBe(first);
});

describe("modal dialog Escape", () => {
  it("leaves Escape to a control whose menu is open, and closes the dialog otherwise", () => {
    let closed = 0;
    function WithMenu() {
      const ref = useRef<HTMLDivElement>(null);
      useModalDialog(ref, () => { closed += 1; });
      return createElement("div", { ref, role: "dialog", tabIndex: -1 },
        createElement("button", { type: "button", "aria-haspopup": "menu", "aria-expanded": true }, "Open menu"),
        createElement("button", { type: "button", "aria-expanded": true }, "Disclosure"),
      );
    }
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => root!.render(createElement(WithMenu)));
    const escape = (text: string) => {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      named(text).dispatchEvent(event);
      return event;
    };
    expect(escape("Open menu").defaultPrevented).toBe(false);
    expect(closed).toBe(0);
    escape("Disclosure");
    expect(closed, "an open disclosure is no popup").toBe(1);
  });
});

describe("modal dialog nested Escape", () => {
  it.each([
    ["role=dialog", { role: "dialog" }],
    ["role=alertdialog", { role: "alertdialog" }],
  ])("leaves Escape inside a nested %s to that dialog", (_name, attrs) => {
    let closed = 0;
    function Nested() {
      const ref = useRef<HTMLDivElement>(null);
      useModalDialog(ref, () => { closed += 1; });
      return createElement("div", { ref, role: "dialog", tabIndex: -1 },
        createElement("button", { type: "button" }, "Outer"),
        createElement("div", attrs, createElement("button", { type: "button" }, "Inner")),
      );
    }
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => root!.render(createElement(Nested)));
    const escape = (text: string) => {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      named(text).dispatchEvent(event);
      return event;
    };
    expect(escape("Inner").defaultPrevented).toBe(false);
    expect(closed).toBe(0);
    escape("Outer");
    expect(closed).toBe(1);
  });
});
