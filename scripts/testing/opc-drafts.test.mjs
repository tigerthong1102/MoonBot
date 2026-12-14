import { describe, expect, it } from "vitest";
import { Fault } from "../../apps/ai-pilot/ledger.mjs";
import { draft } from "../../apps/ai-pilot/opc-drafts.mjs";

const now = Date.UTC(2026, 11, 12, 10);
const dayMs = 24 * 60 * 60 * 1000;
const en = Object.freeze({
  name: "Parcel Studio",
  stage: "new",
  template: "saas",
  locale: "en",
  goal: "Validate onboarding with independent retailers",
  source: "Founder notes, revision 4",
  product: "A dashboard for reviewing shipments from multiple carriers.",
  audience: "Independent retailers",
  brand: "Practical language and no superlatives",
  priority: "Review shipment import errors",
  deadline: "2026-12-14",
  blocker: "Waiting for sample shipment records",
  customer: "Harper",
  question: "Can I check Royal Mail and DPD shipments together?",
  consent: true,
  quote: "£15 per month, billed monthly.",
  performance: "3 replies from 21 invitations in the past week.",
  updatedAt: now - 60 * 60 * 1000,
});
const vi = Object.freeze({
  ...en,
  name: "Gửi Hàng Gọn",
  locale: "vi",
  goal: "Kiểm chứng quy trình hướng dẫn cửa hàng mới",
  source: "Ghi chú đã duyệt ngày 11 tháng 12",
  product: "Công cụ theo dõi kiện hàng từ nhiều đơn vị vận chuyển.",
  audience: "Chủ cửa hàng bán lẻ",
  brand: "Dùng từ dễ hiểu, tránh từ tuyệt đối",
  priority: "Rà soát lỗi nhập dữ liệu vận đơn",
  blocker: "Đang chờ dữ liệu vận đơn mẫu",
  customer: "chị Mai",
  question: "Tôi có xem được kiện hàng nội thành và liên tỉnh cùng lúc không?",
  quote: "150.000 đồng mỗi tháng.",
  performance: "Tuần qua có 3 phản hồi từ 21 lời mời.",
});

describe.each([
  { company: en, headings: ["Daily Founder Brief", "Sales follow-up draft", "Campaign proposal", "First-week plan"] },
  { company: vi, headings: ["Bản tin điều hành hằng ngày", "Bản nháp phản hồi bán hàng", "Đề xuất chiến dịch", "Kế hoạch tuần đầu"] },
])("drafts in $company.locale", ({ company, headings }) => {
  it.each([
    ["brief", 0, ["goal", "priority", "deadline", "blocker", "customer", "question"]],
    ["sales", 1, ["question", "customer", "product", "quote"]],
    ["marketing", 2, ["audience", "goal", "brand", "product", "performance"]],
    ["week", 3, ["goal", "audience", "product", "priority", "blocker"]],
  ])("grounds the %s in the approved fields", (kind, titleIndex, fields) => {
    const input = Object.freeze({ ...company, privateNote: "Unapproved private note" });
    const result = draft(kind, input, now);
    expect(result).toContain(headings[titleIndex]);
    expect(result).toContain(company.name);
    expect(result).toContain(company.source);
    for (const field of fields) expect(result).toContain(company[field]);
    expect(result).not.toContain(input.privateNote);
    expect(draft(kind, input, now)).toBe(result);
  });
});

it("distinguishes recent, stale and unavailable company records", () => {
  const recent = draft("brief", en, now);
  expect(recent).toContain("updated within the past 24 hours");
  expect(recent).toContain("decide how to address the blocker");
  const stale = draft("brief", { ...en, updatedAt: now - dayMs }, now);
  expect(stale).toContain("at least 24 hours old");
  expect(stale).toContain(en.source);
  const missing = draft("brief", {
    ...vi, updatedAt: undefined, priority: "", deadline: "", customer: "", question: "", blocker: "",
  }, now);
  expect(missing).toContain("Chưa xác định được thời điểm cập nhật");
  expect(missing).toContain("Chưa cung cấp — Việc ưu tiên, Hạn chót, Vướng mắc, Khách hàng trong hồ sơ, Câu hỏi trong hồ sơ");
  expect(missing.match(/Chưa cung cấp/g)).toHaveLength(1);
  expect(missing).toContain("Chọn một vấn đề của khách");
  expect(missing).not.toContain("xác nhận việc ưu tiên");
});

it.each([
  { consent: false },
  { consent: "true" },
  { customer: "" },
  { customer: "  " },
  { question: "" },
  { question: "\n" },
])("requires positive consent and a named inquiry when given %o", (changes) => {
  const render = () => draft("sales", { ...vi, ...changes }, now);
  expect(render).toThrow(Fault);
  expect(render).toThrow(expect.objectContaining({ status: 409, message: "opc_input_required" }));
});

it("offers a follow-up without supplying an unapproved quote", () => {
  const result = draft("sales", { ...en, quote: "" }, now);
  expect(result).toContain("inbound inquiry");
  expect(result).toContain("check for replies or opt-outs");
  expect(result).toContain("what matters most for your decision");
  expect(result).not.toContain("Approved quotation");
  expect(result).not.toContain(en.quote);
});

it("asks for a baseline when campaign performance is unavailable", () => {
  const result = draft("marketing", { ...en, performance: "" }, now);
  expect(result).toContain("Owner-reported performance — Not provided");
  expect(result).toContain("Record a baseline and measure replies");
  expect(result).not.toContain(en.performance);
});

it.each([
  ["saas", "core product flow", "onboarding or support task"],
  ["agency", "one-page service offer", "client handoff or deliverable"],
  ["shop", "product listing", "order or return process"],
])("adapts the %s first-week plan to the stage of the business", (template, offerPlan, processPlan) => {
  const starting = draft("week", { ...en, template }, now);
  expect(starting).toContain("Hypothesis to test");
  expect(starting).toContain("Ask three people");
  expect(starting).toContain(offerPlan);
  const established = draft("week", { ...en, stage: "existing", template }, now);
  expect(established).toContain("Hypothesis to test");
  expect(established).toContain("one recurring task");
  expect(established).toContain(processPlan);
  expect(established).toContain("record the time and corrections");
});

it("directs the owner to a blocker, recorded question or first task if no priority is set",()=>{
  const company = {...en,stage:"existing",priority:""};
  expect(draft("brief",company,now)).toContain("Decide who can remove");
  const clear = {...company,blocker:""};
  expect(draft("brief",clear,now)).toContain("Review the customer question first");
  const empty = draft("brief",{...clear,question:"",customer:""},now);
  expect(empty).toContain("Choose a task for today");
  expect(empty).toContain("Not provided — Priority, Blocker, Customer activity on file, Customer question on file");
  expect(empty).not.toContain("Confirm the priority");
});

it.each([
  [en, "£15 per month, printing excluded.", "part of the quote", "what matters most"],
  [vi, "6 triệu đồng, chưa bao gồm in ấn.", "phần nào trong báo giá", "điều quan trọng nhất"],
])("keeps the approved terms intact and follows up on the quote in case %#", (company, quote, clarify, generic) => {
  const result = draft("sales", { ...company, quote }, now);
  expect(result.split(quote)).toHaveLength(2);
  expect(result.indexOf(clarify)).toBeGreaterThan(result.indexOf(quote));
  expect(result).not.toContain(generic);
  expect(draft("sales", { ...company, quote: "" }, now)).not.toContain(clarify);
});

it.each([[en, "on the web"], [vi, "trên web"]])("directs a mobile founder to the web editor in case %#", (profile, where) => {
  const setup = { ...profile, stage: "existing", priority: "", blocker: "", question: "", deadline: "" };
  expect(draft("brief", setup, now)).toContain(where);
});

it.each([
  [en, "Sales reply", "permission", "approved terms"],
  [vi, "Phản hồi khách hàng", "đồng ý", "điều khoản đã duyệt"],
])("guides a founder from a fresh inquiry to a separate sales review in case %#", (profile, action, permission, terms) => {
  const clear = { ...profile, blocker: "" };
  const brief = draft("brief", clear, now);
  expect(brief).toContain(clear.priority);
  expect(brief).toContain(action);
  expect(brief.indexOf(permission)).toBeGreaterThan(-1);
  expect(brief.indexOf(permission)).toBeLessThan(brief.indexOf(action));
  expect(brief).toContain(terms);
  expect(brief).not.toContain(clear.quote);
  expect(brief).toBe(draft("brief", { ...clear, quote: "Private", consent: false }, now));
  expect(() => draft("sales", { ...clear, consent: false }, now)).toThrow(Fault);
  expect(draft("sales", clear, now)).toContain(clear.quote);
  expect(draft("brief", { ...clear, priority: "" }, now)).toContain(action);
  for (const change of [{ blocker: "Waiting" }, { customer: "" }, { question: "" },
    { updatedAt: now - dayMs }, { updatedAt: now + 1 }, { updatedAt: undefined }]) {
    expect(draft("brief", { ...clear, ...change }, now)).not.toContain(action);
  }
});
