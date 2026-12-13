// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { goalView, goalText, setGoalLabels } from "./opc-goal-view.js";
import en from "../src/locales/en.json" with {type:"json"};
import viLabels from "../src/locales/vi.json" with {type:"json"};

setGoalLabels({en,vi:viLabels});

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

it("keeps Stop focused, sends the latest revision and ignores polls after completion", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers();
  const late = Promise.withResolvers();
  const notice = node("div");
  const objective = { id: "goal", attempt: 2, status: "proposed", roles: [], calls: [], answers: [], limit: 3 };
  const read = (revision, calls) => ({ json: async () => ({
    revision, objective: { ...objective, status: "running", calls },
  }) });
  const api = vi.fn()
    .mockResolvedValueOnce(read(5, []))
    .mockResolvedValueOnce(read(6, [{ role: "sales" }]))
    .mockResolvedValueOnce({})
    .mockReturnValueOnce(late.promise);
  const view = goalView({ id: "co", objective }, {
    node, notice, api, request: () => pending.promise, locale: "vi", t: (key) => key,
  });
  document.body.append(view, notice);
  try {
    view.querySelector("button").click();
    await vi.advanceTimersByTimeAsync(1000);
    const stop = notice.querySelector("button");
    stop.focus();
    await vi.advanceTimersByTimeAsync(1000);
    expect(document.activeElement === stop).toBe(true);
    expect(notice.querySelector('[role="status"]').textContent).toContain("1/3");
    stop.click();
    expect(api).toHaveBeenLastCalledWith("opc", {
      action: "kenStop", confirm: "co", id: "co", objective: "goal", attempt: 2, revision: 6,
    });
    await vi.advanceTimersByTimeAsync(1000);
    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    notice.textContent = "Done";
    late.resolve(read(7, []));
    await vi.advanceTimersByTimeAsync(0);
    expect(notice.textContent).toBe("Done");
  } finally {
    pending.resolve();
    view.remove();
    notice.remove();
    vi.useRealTimers();
  }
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

function render({locale="vi",exact="120.000 VND / studio",quote=exact,stale=false,role="sales"}={}) {
  const node=(tag,label="")=>{
    const element=document.createElement(tag);
    element.textContent=label;
    return element;
  };
  const view=goalView({
    stale,profile:{updatedAt:8,quote},objective:{
      source:8,goal:"Pilot",status:"review",model:"selected",roles:[role],limit:3,calls:[],
      answers:[{key:role,exact,source:"Phiếu sản phẩm <test>",deliverable:"Draft"}],
      summary:{decision:"Check scope",risks:"Review",next:"Verify"},
    },
  },{node,t:k=>k,locale});
  for (const section of view.querySelectorAll("details")) section.remove();
  return view;
}

it("shows the source and exact approved quote outside the collapsed sales draft",()=>{
  const view=render();
  expect(view.textContent).toContain("Báo giá đã duyệt120.000 VND / studio");
  expect(view.textContent).toContain("Nguồn báo giáPhiếu sản phẩm <test>");
  expect(view.querySelector("test")).toBeNull();
  expect(render({locale:"en"}).textContent).toContain("Approved quote");
});
it("distinguishes missing, stale, changed and unrelated terms",()=>{
  expect(render({exact:""}).textContent).toContain("chưa có báo giá đã duyệt");
  for (const options of [{stale:true},{quote:"different"}]) {
    const view=render(options);
    expect(view.textContent).toContain("Báo giá cũ");
    expect(view.textContent).not.toContain("Báo giá đã duyệt");
  }
  expect(render({role:"finance"}).textContent).not.toContain("120.000");
});
