// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { goalView, goalText } from "./opc-goal-view.js";

it("explains a blocked pricing lookup in the selected language", () => {
  for (const [locale, message] of [["en", "approved pricing source"], ["vi", "trang giá đã chọn"]]) {
    const objective = { status: "blocked", reason: "opc_research_failed", calls: [], answers: [] };
    const view = goalView({ objective }, { node, locale, t: (key) => key });
    expect(view.textContent).toContain(message);
  }
});

it("uses desktop catalog labels for local cash imports and defers shared copy", () => {
  expect(goalText("vi", "kenGoal.importCash")).toBe("Nhập bảng CSV hoặc TSV trên máy");
  expect(goalText("en", "kenGoal.importCash")).toBe("Import a local CSV or TSV");
  expect(goalText("vi", "goalField")).toBeUndefined();
});

function node(tag, text = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

it.each([
  ["vi", ["Góp ý cho Bán hàng", "Góp ý cho Tiếp thị"]],
  ["en", ["Feedback for Sales", "Feedback for Marketing"]],
])("keeps each specialist's label visible while editing in %s", (locale, expected) => {
  const roles = ["sales", "marketing"];
  const objective = {
    status: "review", calls: [], limit: 4, roles,
    answers: roles.map((key) => ({ key, source: "local" })),
  };
  const view = goalView({ objective, profile: { question: "How much does delivery cost?" } }, { node, locale, t: (key) => key });
  const fields = [...view.querySelectorAll("textarea")];
  expect(fields).toHaveLength(2);
  fields.forEach((field, index) => {
    const submit = field.closest("details").querySelector("button");
    expect(submit.disabled).toBe(true);
    field.value = "Check the numbers";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(field.closest("label")?.textContent).toBe(expected[index]);
    expect(submit.disabled).toBe(false);
  });
});
