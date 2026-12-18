// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { CouncilPicker } from "./CouncilPicker";

it("keeps the board off by default, shows the cost before selection and preserves the question", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const question = "Kiểm tra đề xuất\nGiữ quỹ dự phòng.";
  let text = question;
  const render = (board = true) => flushSync(() => root.render(createElement(CouncilPicker, { text, board, edit: next => { text = next; } })));
  const inputs = () => [...container.querySelectorAll("input")];
  try {
    render();
    expect(inputs()).toHaveLength(1);
    expect(inputs()[0]?.checked).toBe(false);
    inputs()[0]!.click();
    render(false);
    expect(inputs()).toHaveLength(2);
    render();
    expect(container.textContent).toContain("5–7");
    expect(inputs()[2]?.checked).toBe(false);
    inputs()[2]!.click();
    render();
    expect(text).toBe("/council --board " + question);
    expect(inputs()[1]?.disabled).toBe(true);
    inputs()[0]!.click();
    render();
    expect(text).toBe(question);
  } finally {
    root.unmount();
    container.remove();
  }
});
