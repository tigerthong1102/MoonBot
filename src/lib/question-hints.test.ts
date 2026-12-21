import { describe, expect, it } from "vitest";
import prompts from "../../shared/discovery/prompts.json";
import titles from "../../shared/discovery/titles.json";
import androidTitles from "../../android/app/src/main/assets/discovery/titles.json";
import publications from "../../shared/browser-whats-new.json";
import androidRules from "../../android/app/src/main/assets/discovery/prompts.json";
import androidExcluded from "../../android/app/src/main/assets/discovery/exclude.json";
import excluded from "../../shared/discovery/exclude.json";
import { questionCode } from "./question-hints";
import { whenQuestionAccepted, onQuestionHint } from "./update-events";

const acceptedQuestion = (text: string) => whenQuestionAccepted(text, () => {})();
describe("question recommendations", () => {
  it("shares each edition heading with the two native clients", () => {
    expect(androidTitles).toEqual(titles);
    expect(Object.keys(publications).length).toBe(69);
    for (const [id, labels] of Object.entries(publications)) expect(titles[id as keyof typeof titles]).toBe(labels.title);
  });
  it("ships identical local matching rules in Android assets", () => {
    expect(androidRules).toEqual(prompts.map(({ id, terms }) => ({ id, terms })));
    expect(androidExcluded).toEqual(excluded);
  });
  it("binds a question to the sending account and consumes the receipt once", () => {
    const sent: string[] = [];
    const late = whenQuestionAccepted("coupon", () => {});
    onQuestionHint((key) => sent.push("first." + key));
    late();
    const inFlight = whenQuestionAccepted("coupon", () => {});
    onQuestionHint((key) => sent.push("second." + key));
    inFlight();
    const current = whenQuestionAccepted("coupon", () => {});
    current();
    current();
    onQuestionHint();
    expect(sent).toEqual(["second.q.coupon"]);
  });
  it("covers every scenario with a distinctive cue", () => {
    expect(new Set(prompts.map((p) => p.id)).size).toEqual(prompts.length);
    for (const p of prompts) {
      expect(
        p.terms.some((term) => questionCode(term) === p.id),
        p.id,
      ).toBe(true);
    }
  });
  it.each([
    ["Tôi muốn săn mã giảm giá", "coupon"],
    ["Giảm giá bao nhiêu thì vẫn có lãi?", "margin"],
    ["Canh sale điện thoại hôm nay", "sale"],
    ["SHOP UY TÍN ở đâu?", "seller"],
    ["What’s the profit per order if I offer a coupon?", "margin"],
    ["Khách chê đắt, nên nói sao?", "closing"],
    ["Can you compare prices?", "compare"],
    ["帮我比价一下", "compare"],
    ["Cần xem tồn kho", "stock"],
  ])("classifies %s", (text, id) => expect(questionCode(text.normalize("NFD"))).toBe(id));
  it("publishes only the allowed code for an accepted non-sensitive question with a listener", () => {
    const observed: string[] = [];
    acceptedQuestion("săn sale");
    onQuestionHint((code) => observed.push(code));
    for (const message of [
      "my password coupon",
      "săn sale\nhi",
      "https://example.com coupon",
      "abc@abc.com coupon",
      "chẩn đoán bệnh, nên mua",
      "nên mua thuốc nào",
      "/coupon",
      "coupon 123456",
      "x".repeat(481) + " coupon",
      "đừng lưu mã giảm giá",
      "ecoupons",
    ])
      acceptedQuestion(message);
    acceptedQuestion("Có mã giảm giá cho bạn An không?");
    onQuestionHint();
    acceptedQuestion("so sánh giá");
    expect(observed).toEqual(["q.coupon"]);
  });
});
