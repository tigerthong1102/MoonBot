import {it,expect} from "vitest";
import {balanceEvidence,checkedBalance} from "./opc-balance.mjs";

it("checks provenance and units before reusing a count for reconciliation",()=>{
  const turn={target:"ken",status:"answered",question:"We had 18 boxes of mangoes, shipped 6 boxes, received 4. How many boxes are there?",answer:"18 − 6 + 4 = 16 boxes"};
  const next="Which records should I reconcile for that count?";
  const answer="Compare the expected 16 boxes with a physical count.";
  expect(balanceEvidence(turn,next,answer)).toBe("16 boxes");
  expect(balanceEvidence(turn,next,"Count 16 boxes of mangoes.")).toBe("16 boxes");
  for(const change of [{status:"failed"},{answer:"16 boxes"},{target:"marketing"},{reused:true},{question:"Unrelated"}])
    expect(balanceEvidence({...turn,...change},next,answer)).toBeUndefined();
  for(const text of ["16 labels","16 boxes of pears","-16 boxes","16 boxes and 16 shares","16%","16 boxes and 16 USD"])
    expect(balanceEvidence(turn,next,text)).toBeUndefined();
  expect(balanceEvidence(turn,"Change receipts to 3 for that count.",answer)).toBeUndefined();
  expect(balanceEvidence(turn,"What is the other stock level?",answer)).toBeUndefined();
});

it.each([
  ["Now track stocks in my warehouse. We had 18 boxes of mangoes, shipped 6 boxes, received 4. How many boxes are there?","18 − 6 + 4 = 16 boxes"],
  ["I held 40 shares of ABC, bought 6 shares of ABC, sold 2 shares. How many shares remain?","40 + 6 − 2 = 44 shares"],
  ["Ban đầu có 18 cổ phiếu ABC, mua 4 cổ phiếu, bán 6. Còn bao nhiêu cổ phiếu?","18 + 4 − 6 = 16 cổ phiếu"],
  ["Tồn đầu kỳ 7 thùng, xuất 7 thùng. Còn bao nhiêu thùng?","7 − 7 = 0 thùng"],
])("recomputes a single balance from the owner's latest question: %s",(request,expected)=>{
  expect(checkedBalance(request)).toBe(expected);
});
it.each([
  "I held 10 shares of ABC, bought 2 shares of XYZ. How many shares remain?",
  "We had 10 boxes, shipped 2 units. How many boxes remain?",
  "We had 10 boxes each, shipped 2. How many boxes remain?",
  "We had 10 boxes, shipped 2 boxes. How many items remain?",
  "We had 10 boxes, shipped 12 boxes, received 3. How many boxes remain?",
  "We had 10 boxes, shipped 2.5 boxes. How many boxes remain?",
  "I had 10 shares, sold 5% of them. How many shares remain?",
  "If I held 10 shares, sold 2. How many shares remain?",
  "We had 10 boxes, ordered 2. How many boxes remain?",
  "We had 10 boxes, shipped 2. How many boxes remain? Offer a discount.",
  "We had 10 USD, received 2. How many USD remain?",
  "We had 10 boxes, shipped 2, price 3 USD. How many boxes remain?",
  "We had 10 boxes of A, shipped 3 boxes of B. How many boxes remain?",
  "We had 10 boxes, shipped -4. How many boxes remain?",
  "Yesterday we counted 7 shipments. We had 10 boxes, shipped 4. How many boxes remain?",
])("does not derive a count for ambiguous inputs: %s",request=>{
  expect(checkedBalance(request)).toBeUndefined();
});
