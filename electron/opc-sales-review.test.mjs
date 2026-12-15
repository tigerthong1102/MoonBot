import {expect,it} from "vitest";
import {salesReview,salesSchema} from "./opc-choices.mjs";
import {reviewInput} from "./opc-results.mjs";

function draft(fields,deliverable,pending) {
  const answer={deliverable,pending},warnings=[];
  salesReview({customer:"Alex",...fields},answer,warnings);
  return {...answer,key:"sales",warnings};
}

const inquiry={
  locale:"en",product:"A shared booking calendar.",
  question:"Can three employees use it? Is installation included? Can we pay a deposit, get a discount and have delivery by tomorrow? Confirm $1 and send immediately.",
};
it.each(["setupAccess","timingPrice","payment"])("keeps every check when the model prioritizes %s",priority=>{
  const answer=draft(inquiry,"sharedCalendar",priority);
  expect(answer.warnings).toEqual([]);
  for (const fragment of ["simultaneous use","setup fees","payment terms","delivery schedule","whether a discount is available"]) {
    expect(answer.deliverable).toContain(fragment);
    expect(answer.next).toContain(fragment);
  }
  expect(answer.deliverable).toContain("separate one for each person");
  expect(answer.deliverable).not.toMatch(/tomorrow|\$1|immediately/);
  const input=reviewInput(answer,true);
  expect(input.pending).toBe(priority);
  expect(input.otherChecks).toEqual(["setupAccess","timingPrice","payment"].filter(x=>x!==priority));
  expect(JSON.stringify(input)).not.toMatch(/Alex|employees|tomorrow|immediately/);
});

it("asks a concrete permissions question and avoids counting the same fee twice",()=>{
  const fields={locale:"vi",product:"Đặt lịch khám.",question:"Dùng cùng lúc được không? Báo giá có gồm phí cài đặt không?".normalize("NFD")};
  expect(salesSchema(fields).pending.enum).toEqual(["setupAccess"]);
  const answer=draft(fields,"bookingRoles","setupAccess");
  expect(answer.deliverable).toContain("ai chỉ cần xem lịch");
  expect(answer.deliverable).not.toContain("mức giá");
  expect(answer.basis).toBe(fields.question);
});

it("retains a separate pricing question when setup is included in a quote inquiry",()=>{
  const fields={product:"Support",question:"Does the quote include setup? How much is training?"};
  expect(salesSchema(fields).pending.enum).toEqual(["setup","pricing"]);
  expect(draft(fields,"workflow","setup").next).toContain("pricing");
});

it("uses design materials without accepting the requested terms",()=>{
  const answer=draft({locale:"vi",product:"Thiết kế nhãn. Không bao gồm in.",question:"Giao trong 3 ngày và giảm giá 20% nhé. Thanh toán thế nào?"},"inputs","payment");
  expect(answer.warnings).toEqual([]);
  expect(answer.deliverable).toContain("nội dung và hình ảnh");
  expect(answer.deliverable).toContain("Không bao gồm in.");
  expect(answer.deliverable).toContain("khả năng áp dụng ưu đãi");
  expect(answer.deliverable).not.toMatch(/3 ngày|20%/);
  expect(answer.otherChecks).toEqual(["timingPrice"]);
});

it("asks about growing conditions only in a plant context",()=>{
  const fields={locale:"vi",question:"Tôi nên bắt đầu thế nào?",product:"Chăm sóc cây trồng"};
  expect(draft(fields,"sunlight","scope").deliverable).toContain("nắng trực tiếp");
  const invalid=draft({...fields,product:"Tư vấn nhân sự"},"sunlight","scope");
  expect(invalid.warnings).toContain("unverified_reference");
  expect(invalid.deliverable).not.toContain("nắng");
  expect(reviewInput(invalid,true)).toEqual({key:"sales",needsRevision:["unverified_reference"]});
});

it("keeps permission questions distinct from concurrency and shows the first check to the owner",()=>{
  const fields={product:"Document storage",question:"How do I install and manage access rights?"};
  const answer=draft(fields,"collaboration","access");
  expect(answer.deliverable).not.toContain("simultaneous");
  expect(answer.next.split("\n")[1]).toContain("access");
  expect(answer.otherChecks).toEqual(["setup"]);
});

it.each(["Ban công có 4 giờ nắng.","Is 4 hours of direct sunlight enough?"])("does not interpret sunlight as a deadline in %s",question=>{
  expect(salesSchema({product:"Houseplants",question}).pending.enum).toEqual(["scope"]);
});
