import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {sqlite} from "./sqlite.mjs";
import {allowedMemory, hasPlanCondition, recordedPlanText, withoutPurchaseCosts, draftPriceSubjects,draftVoiceCue,checkSource,memoryKeywords,memoryRate,offerSupports,priceEvidence,memoryQueryTerms,memorySeats,requestedCurrencies,thaiSubjects,memoryAllowance,memoryEntitlements,seatsByPlan,withMemory} from "../../shared/account-memory.ts";
import {localReferenceSend,privateTurnText,withLocalReferences} from "../../server/host/local-memory.ts";

const twin={scope:"twin",name:"FAQ.md",kind:"document",text:"Twin instructions Bluebell"};
const ken={scope:"ken",name:"SKILL.md",kind:"skill",text:"Ken preferences Orchard"};
const personal={scope:"personal",name:"me.txt",kind:"text",text:"Use a numbered summary"};

test("Vietnamese requests keep business topics distinct from accented instructions",()=>{
  const pricing=memoryQueryTerms("Nhắn đội kinh doanh giá bán gói Cloud theo tháng để họ báo khách.");
  assert.ok(pricing.includes("cloud"));
  assert.ok(!pricing.includes("nhan") && pricing.includes("ban"));
  assert.ok(memoryQueryTerms("Nhắn đội Cloud xem giá bao nhiêu?").includes("cloud"));
  const translation=memoryQueryTerms("Dặn đội bản địa hóa cách dịch Skill, AI Agent và nút Wait nhé.".normalize("NFD"));
  assert.ok(translation.includes("skill") && translation.includes("wait"));
  assert.ok(!translation.includes("cach") && !translation.includes("ban"));
  for (const [query,term] of [["Gói A chưa VAT","chua"],["Hóa đơn chưa thanh toán","chua"],["Hàng đang giao","dang"],["SKU KHI","khi"],["Khoảng cách","cach"]]) {
    assert.ok(memoryQueryTerms(query).includes(term),query);
  }
  assert.ok(memoryQueryTerms("Mua bàn phím").includes("ban"));
});

test("mixed sources keep the owner's exact-plan conditions without promoting a buyer quote",()=>{
  const [label]=memoryQueryTerms("Giá bán gói A?");
  for (const form of ["NFC","NFD"]) {
    const quote="  Khách nói gói A giá 10 USD.";
    assert.equal(withoutPurchaseCosts(("Gói A: 29 USD.\nGiá mua gói B: 12 USD.").normalize(form)),"Gói A: 29 USD.".normalize(form));
    assert.equal(withoutPurchaseCosts("Giá mua Cloud: 12 USD."),"");
    const purchase="Giá mua:\nGói A: 12 USD.";
    const sale="Giá bán:\nGói A: 29 USD.";
    const mixed=(purchase+"\nKhách nói đắt.").normalize(form);
    assert.equal(recordedPlanText(mixed,label,true,true),undefined);
    assert.equal(recordedPlanText(mixed,label,true),purchase);
    const sheet=("Giá mua:\n"+quote+"\nGói A: 12 USD.\n"+sale).normalize(form);
    assert.equal(recordedPlanText(sheet,label,true,true),sale);
    assert.equal(recordedPlanText(sheet,label,true),purchase+"\n"+sale);
    assert.equal(recordedPlanText(("Gói A:\n29 USD.\n"+quote).normalize(form),label,true,true),"Gói A:\n29 USD.");
    const rates="Gói A:\nGiá mua: 12 USD.\nGiá bán: 29 USD.\nChưa bao gồm VAT.";
    const grouped=(rates+"\nGói B:\n42 USD.\n"+quote).normalize(form);
    assert.equal(recordedPlanText(grouped,label,true),rates);
    assert.equal(recordedPlanText(grouped,label,true,true),rates.replace("Giá mua: 12 USD.\n",""));
    const claim=text=>recordedPlanText(text.normalize(form),label,true)===undefined;
    assert.equal(claim("Thông tin gói A.\n"+quote),true);
    for (const fact of ["Gói A chưa bao gồm VAT.","Gói A: 19 USD đến 31/12."]) {
      assert.equal(recordedPlanText((fact+"\n"+quote).normalize(form),label,true),fact);
    }
    assert.equal(claim(quote),true);
    assert.equal(claim("Gói A ra mắt năm 2024.\n"+quote),true);
    assert.equal(claim("Gói A cần phê duyệt trước khi bán.\n"+quote),false);
    assert.equal(withoutPurchaseCosts("Giá mua:\nGói A: 12 USD."),"");
    assert.equal(withoutPurchaseCosts("Giá mua:\nGói A: 12 USD.\nGiá bán:\nGói A: 29 USD."),"Giá bán:\nGói A: 29 USD.");
    assert.equal(claim("Giá bán gói B chưa bao gồm VAT.\n"+quote),true);
    assert.equal(claim("Giá bán gói A chưa bao gồm VAT.\n"+quote),false);
    assert.equal(claim(quote+"\nGiá bán gói A: 29 USD."),false);
  }
});

test("a buyer example cannot set the price or remove an owner restriction",()=>{
  const plan="goi a";
  const price="Giá bán gói A: 19 USD.";
  for (const form of ["NFC","NFD"]) {
    const facts=text=>recordedPlanText(text.normalize(form),plan,true,true);
    const restricted=price+"\nChỉ cho Acme.";
    const offer=facts(restricted+"\nKhách yêu cầu hóa đơn.");
    assert.equal(offer,restricted);
    for (const [name,expected] of [["Beta",false],["Acme",true]]) {
      assert.equal(offerSupports(offer,undefined,[plan],new Map(),[],"Giá bán gói A cho "+name+"?"),expected);
    }
    assert.equal(facts(price+"\nKhách nói:\nGói A: 15 USD.\nGói A: 12 USD."),price);
    for (const br of ["\n","\r\n","\u2028","\u2029","\f"]) {
      assert.equal(facts(["Ghi chú","Khách nói","Gói A: 10 USD."].join(br)),undefined);
      assert.equal(facts(["Ghi chú","Khách nói: Gói A: 10 USD."].join(br)),undefined);
    }
    assert.equal(facts("Customer says  \nGói A: 10 USD."),undefined);
    assert.equal(facts("Khách nói\nGói A: 10 USD.\nChủ: "+price),"Chủ: "+price);
    assert.equal(facts('Khách nói “Chủ: Giá bán gói A: 10 USD.”'),undefined);
    const limits=[
      "Giá bán gói A: 19 USD; Khách nói “đắt”; Chủ: Chỉ cho Acme.",
      price+"\nKhách nói\n“đắt”\nChỉ cho Acme.",
      'Giá bán gói A: 19 USD; Khách nói "đắt\nChủ: Cần hóa đơn."; Chủ: Chỉ cho Acme.',
      price+' Customer says "10 USD"; Owner: Chỉ cho Acme; Khách nói “Cần hóa đơn.”',
      price+"\nKhách nói:\nCần hóa đơn.\n\nChủ: Chỉ cho Acme.",
      price+"\nChỉ cho Acme; giá bán gói B: 29 USD.\nKhách nói đắt.",
      price+"\nChỉ cho Acme; giá bán gói B: 29 USD.",
      price+"\nChỉ cho Acme； giá bán gói B: 29 USD.",
    ];
    for (const [open,close] of [['"','"'],["“","”"],["«","»"]]) {
      assert.equal(facts(open+"Khách nói gói A: 10 USD."+close),undefined);
      limits.push(price+" "+open+"Khách nói đắt.\nChủ: 10 USD."+close+"; Chủ: Chỉ cho Acme.");
    }
    for (const note of limits) {
      const kept=facts(note);
      assert.match(kept,/Chỉ cho Acme/u);
      assert.doesNotMatch(kept,/gói B|Cần hóa đơn|đắt|10 USD/u);
      assert.equal(offerSupports(kept,undefined,[plan],new Map(),[],"Giá bán gói A cho Beta?"),false);
      assert.equal(offerSupports(kept,undefined,[plan],new Map(),[],"Giá bán gói A cho Acme?"),true);
    }
    assert.equal(facts("Thông tin gói A.\nGói B (giá mua 12 USD):\nGiá bán: 19 USD.\nKhách nói gói A 12 USD."),undefined);
    assert.equal(facts("Gói A:\nVAT chưa tính.\nGiá bán gói B đã gồm thuế: 19 USD.\nKhách nói gói A 12 USD."),"Gói A:\nVAT chưa tính.");
    assert.equal(facts("Thông tin gói A.\nGiá bán gói B: 7 USD.\nKhách nói gói A 12 USD."),undefined);
    assert.equal(recordedPlanText("Thông tin gói A.\nGói B (giá mua 12 USD):\nGiá bán: 19 USD.\nKhách nói gói A 12 USD.".normalize(form),"goi b",true,true),"Gói B:\nGiá bán: 19 USD.");
    assert.equal(priceEvidence("Giá bán Windows: miễn phí.".normalize(form)),true);
    const example="Ví dụ:\nKhách nói giá bán gói A đã gồm thuế là 19 USD.";
    assert.equal(recordedPlanText(example.normalize(form),[],true,true),"Ví dụ:");
    assert.equal(facts(example),undefined);
    for (const line of ["Gói A tối đa 5 người dùng.","Gói A: 5 người dùng.","Gói A:\nChưa bao gồm VAT."]) {
      assert.equal(hasPlanCondition(line.normalize(form),plan),true);
    }
    assert.equal(hasPlanCondition("Gói A ra mắt năm 2024.\nGói B chưa bao gồm VAT.".normalize(form),plan),false);
  }
});

test("price sections retain their currency, speaker and recipient across plan boundaries",()=>{
  for (const form of ["NFC","NFD"]) {
    const facts=(text,plan="goi a",both=false)=>recordedPlanText(text.normalize(form),plan,true,!both);
    assert.equal(facts("Giá bán gói B: 29 USD.\nGiá mua (USD):\nGói A: 12 USD."),undefined);
    assert.equal(facts("Khách nói: “Giá bán gói B: 29 USD; giá bán gói A: 12 USD.”"),undefined);
    const sheet="Giá bán:\nGói A: 29 USD.\nGói B: 39 USD.\nGiá mua:\nGói A: 12 USD.";
    assert.equal(facts(sheet,"goi a",true),"Giá bán:\nGói A: 29 USD.\nGiá mua:\nGói A: 12 USD.");
    const offer=facts("Gói B (giá mua 12 USD) chỉ cho Acme:\nGiá bán: 19 USD.","goi b");
    assert.equal(offer,"Gói B chỉ cho Acme:\nGiá bán: 19 USD.");
    for (const [name,accepted] of [["Acme",true],["Beta",false]]) {
      assert.equal(offerSupports(offer,undefined,["goi b"],new Map(),[],"Giá bán gói B cho "+name+"?"),accepted);
      for (const separator of [",","，","."]) {
        const sale=facts("Giá bán gói A: 19 USD.\nChỉ cho Acme"+separator+" giá bán gói B: 29 USD.");
        assert.match(sale,/Chỉ cho Acme/u);
        assert.doesNotMatch(sale,/29 USD/u);
        assert.equal(offerSupports(sale,undefined,["goi a"],new Map(),[],"Giá bán gói A cho "+name+"?"),accepted);
      }
    }
  }
});

test("price lists carry their heading and split speaker changes before filtering plans",()=>{
  for (const form of ["NFC","NFD"]) {
    const facts=(text,plan="goi b",both=false)=>recordedPlanText(text.normalize(form),plan,true,!both);
    const list="Giá mua: gói A 12 USD, gói B 15 USD.";
    assert.equal(facts(list),undefined);
    assert.equal(facts(list,"goi b",true),"Giá mua: gói B 15 USD.");
    for (const kind of ["mua","bán"]) {
      const separate="Giá "+kind+": gói A 12 USD. Gói B 15 USD.";
      assert.equal(facts(separate,"goi b",kind==="mua"),"Giá "+kind+": Gói B 15 USD.");
      assert.equal(facts(separate,"goi a",kind==="mua"),"Giá "+kind+": gói A 12 USD.");
    }
    const quoted="Giá bán gói B: 29 USD và khách nói: “Giá bán gói A: 12 USD; giá bán gói B: 9 USD.”";
    assert.equal(facts(quoted,"goi a"),undefined);
    assert.equal(facts(quoted),"Giá bán gói B: 29 USD");
    assert.equal(facts("Giá mua: gói A 12 USD, giá bán gói B 15 USD."),"giá bán gói B 15 USD.");
    const reply="Giá bán gói B: 29 USD; Khách nói: “Giá bán gói A: 12 USD.”";
    assert.equal(facts(reply,"goi a"),undefined);
    assert.equal(facts(reply),"Giá bán gói B: 29 USD");
    const restricted=facts("Giá mua:\nGói A: 7 USD.\nGói B (giá mua 12 USD) chỉ cho Acme:\nGiá bán: 19 USD.");
    assert.equal(restricted,"Gói B chỉ cho Acme:\nGiá bán: 19 USD.");
    const offer=facts("Giá bán gói A: 19 USD.\nChỉ cho Acme và giá bán gói B: 29 USD.","goi a");
    assert.equal(offer,"Giá bán gói A: 19 USD.\nChỉ cho Acme");
    for (const [client,allowed] of [["Acme",true],["Beta",false]]) {
      assert.equal(offerSupports(restricted,undefined,["goi b"],new Map(),[],"Giá bán gói B cho "+client+"?"),allowed);
      assert.equal(offerSupports(offer,undefined,["goi a"],new Map(),[],"Giá bán gói A cho "+client+"?"),allowed);
    }
  }
});

test("preserve retail terms when filtering internal costs and buyer quotations",()=>{
  for (const form of ["NFC","NFD"]) {
    const retail=(text,plan="goi b")=>recordedPlanText(text.normalize(form),plan,true,true)?.normalize("NFC");
    const price="Giá bán gói B: 35 USD.";
    const bundled="Giá bán gói A: 19 USD.\nGiá này chỉ áp dụng khi mua kèm gói B.";
    const inline="Giá bán gói A: 19 USD khi mua kèm gói B.";
    for (const offer of [inline,bundled]) for (const n of ["5","6"]) {
      const limited=offer+" Tối đa 5 người dùng.";
      const seats=new Map([["goi a",new Set([n])]]);
      assert.equal(offerSupports(limited.normalize(form),undefined,["goi a"],seats,[],"Giá bán gói A cho "+n+" người dùng?"),n==="5");
    }
    for (const offer of [bundled,inline,bundled.replace("gói B","**gói B**"),bundled.replace("gói B","__gói B__"),"Plan A: 19 USD.\nRequires Plan B."]) {
      const prefix=offer.startsWith("Plan") ? "plan " : "goi ";
      assert.equal(retail(offer,prefix+"a"),offer);
      assert.equal(retail(offer,prefix+"b"),undefined);
    }
    const together="Giá bán gói A: 19 USD khi mua kèm gói B và giá bán gói B: 35 USD.";
    assert.equal(retail(together,"goi a"),inline.slice(0,-1));
    assert.equal(retail(together),"giá bán gói B: 35 USD.");
    for (const intro of ["Nếu mua","Khi mua"]) {
      const independent=intro+" gói B, giá bán là 35 USD.";
      const sheet="Giá bán gói A: 19 USD.\n"+independent;
      assert.equal(retail(sheet,"goi a"),"Giá bán gói A: 19 USD.");
      assert.equal(retail(sheet),independent);
    }
    assert.equal(retail(bundled+"\n"+price,"goi a"),bundled);
    assert.equal(retail(bundled+"\n"+price),price);
    for (const title of ["**Giá mua:**","__Giá mua:__","*Giá mua*:", "## **Giá mua (USD):**"]) {
      const internal=title+"\nGói A: 12 USD";
      assert.equal(retail(internal,"goi a"),undefined);
      const external=retail(internal+"\n**Giá bán:**\nGói A: 29 USD","goi a");
      assert.match(external,/29 USD/u);
      assert.doesNotMatch(external,/12 USD/u);
    }
    for (const list of ["Giá mua gói A: 12 USD, gói B: 15 USD.","Giá mua gói A là 12 USD và gói B là 15 USD."]) {
      assert.equal(retail(list),undefined);
      assert.match(recordedPlanText(list,"goi b",true),/giá mua gói B/iu);
    }
    for (const [open,close] of [['"','"'],['“','”']]) {
      const claim="Khách nói: "+open+"Tôi được báo\nGiá bán gói B: 8 USD."+close;
      assert.equal(retail(claim),undefined);
      assert.equal(retail(claim+"\n"+price),price);
    }
    for (const lead of ["","- ","## ","1. ","> "]) {
      const buyer=lead+"**Khách nói:**\nGiá bán gói B: 8 USD.";
      assert.equal(retail(buyer),undefined);
      assert.equal(retail(price+"\n"+buyer),price);
      const answer=retail(buyer+"\n"+lead+"**Chủ:** "+price);
      assert.ok(answer?.includes("35 USD") && !answer.includes("8 USD"));
      const policy=retail(price+"\n"+buyer+"\n"+lead+"**Chính sách:** Tối đa 5 người dùng.");
      assert.ok(policy?.includes("Tối đa 5 người dùng.") && !policy.includes("8 USD"));
      for (const n of ["5","6"]) {
        const seats=new Map([["goi b",new Set([n])]]);
        assert.equal(offerSupports(policy,undefined,["goi b"],seats,[],"Giá bán gói B cho "+n+" người dùng?"),n==="5");
      }
    }
    for (const title of ["**Giá mua USD:**","Giá **mua**:","**Giá mua:**"]) {
      for (const separator of [", ",",\n  ",";\r\n  "]) {
        const costs=title+" Gói A: 12 USD"+separator+"Gói B: 15 USD.";
        assert.equal(retail(costs),undefined);
        assert.equal(retail(costs+"\n"+price),price);
      }
      const sale=retail(title+" Gói B: 15 USD, **Giá bán:** Gói B: 35 USD.");
      assert.match(sale,/35 USD/u);
      assert.doesNotMatch(sale,/15 USD/u);
    }
    assert.equal(retail("Giá bán gói B: 35 USD (Giá **mua**: 12 USD)"),"Giá bán gói B: 35 USD");
    assert.equal(retail("Khách nói như sau:\nGiá bán gói B: 8 USD."),undefined);
    for (const title of ["**Giá mua:**","__Giá mua:__","*Giá mua*:","Giá **mua**:","**Giá** mua:","- **Giá mua:**"]) {
      const inline=title+" Gói A: 12 USD, Gói B: 15 USD.";
      const separate=title+"\nGói A: 12 USD\nGói B: 15 USD.";
      for (const [label,amount] of [["goi a","29 USD"],["goi b","35 USD"]]) {
        for (const list of [inline,separate,"Giá mua gói A 12 USD và gói B 15 USD."]) {
          assert.equal(retail(list,label),undefined);
          const sale=retail(list+"\n**Giá bán:** Gói A: 29 USD, Gói B: 35 USD.",label);
          assert.ok(sale?.includes(amount),JSON.stringify({list,label,sale}));
          assert.doesNotMatch(sale,/12 USD|15 USD/u);
        }
      }
    }
    const separate="Giá bán gói A: 19 USD.\nGiá bán gói B: 29 USD.\nCả hai chỉ cho Acme và chưa bao gồm VAT. Cả hai tối đa 5 người dùng.";
    const purchase="Giá mua:\nGói A:\n12 USD\nGiá bán:\n29 USD";
    for (const lead of ["- ","* ","1. ","2) ","+ ","• ","> "]) {
      const sheet=lead+"**Giá mua:**\nGói A:\n12 USD\n"+lead+"**Giá bán:**\n29 USD";
      const found=retail(sheet,"goi a");
      assert.ok(found?.includes("29 USD") && found.includes("Gói A") && !found.includes("12 USD"),lead);
    }
    for (const separator of ["; ",". ","\n",", "]) {
      const prefix="Giá mua gói A: 12 USD"+separator;
      const sheet=prefix+"Giá bán: 29 USD.";
      assert.equal(retail(sheet,"goi a"),"gói A:\nGiá bán: 29 USD.");
      assert.equal(retail(sheet),undefined);
      assert.equal(retail(prefix+price,"goi a"),undefined);
      assert.equal(retail(prefix+price),price);
    }
    const table="Gói,Giá mua (USD),Ghi chú\nGói A,12,Chưa có giá bán\nGói B,19,Chờ duyệt";
    for (const entry of [table,table.replace(",12,",",,")]) {
      assert.equal(retail(entry),undefined);
      assert.equal(retail(entry,"goi a"),undefined);
      assert.match(retail(entry+"\n- **Giá bán:** Gói A: 29 USD, Gói B: 35 USD."),/35 USD/u);
      for (const sale of ["Giá bán gói A: 29 USD, chưa gồm VAT.","Giá bán gói A: 29,99 USD.","Giá bán gói A: 29 USD; tối đa 5 người dùng."]) assert.equal(retail(entry+"\n"+sale,"goi a"),sale);
    }
    for (const sheet of ["Gói,Giá mua\nGói A,12 USD","Gói;Giá mua (USD)\nGói A;12 USD",
        "Gói\tGiá mua\nGói A\t12 USD","| Gói | **Giá mua** |\n|---|---|\n| Gói A | 12 USD |",
        "Gói,Giá mua,Giá bán\nGói A,12 USD,17 USD","Gói,Giá mua,Ghi chú\nGói A,12 USD,Chưa có giá bán","\"Gói\",\"Giá mua\"\n\"Gói A\",\"12 USD\""]) {
      assert.equal(withoutPurchaseCosts(sheet.normalize(form)),"");
      assert.equal(retail(sheet,"goi a"),undefined);
      assert.equal(retail(sheet+"\nGiá bán gói A: 29 USD.","goi a"),"Giá bán gói A: 29 USD.");
      assert.match(recordedPlanText(sheet,"goi a",true,false),/12 USD/u);
    }
    assert.equal(retail(purchase,"goi a"),"Gói A:\nGiá bán:\n29 USD");
    for (const header of ["Giá mua:","# Giá mua:","## Giá mua (USD):"]) {
      const nested=header+"\n### Gói A\n12 USD";
      assert.equal(retail(nested,"goi a"),undefined);
      assert.equal(retail(nested+"\n## Giá bán:\n29 USD","goi a"),"### Gói A\n## Giá bán:\n29 USD");
      assert.equal(retail(nested+"\n#### Nội bộ:\n15 USD","goi a"),undefined);
    }
    assert.equal(retail("## Giá mua:\n### Gói A\n12 USD\n## Tài liệu\nHỗ trợ qua email.","goi a"),"## Tài liệu\nHỗ trợ qua email.");
    assert.equal(retail(purchase.replace("A:","A"),"goi a"),"Gói A\nGiá bán:\n29 USD");
    assert.equal(retail(purchase.replace("29 USD","Gói B: 29 USD"),"goi a"),undefined);
    for (const detail of ["Người bán: Acme","Bộ phận bán hàng","Bán hàng:","Kiểm tra giá bán.","### Người bán:"]) {
      const internal="Giá mua:\nGói A:\n"+detail+"\n12 USD";
      assert.equal(retail(internal,"goi a"),undefined);
      assert.equal(retail(internal+"\nGiá bán:\n29 USD","goi a"),"Gói A:\nGiá bán:\n29 USD");
    }
    for (const declaration of ["Giá bán gói A\n29 USD","## Giá bán gói A\n29 USD","Giá bán lẻ:\n29 USD","Giá bán cho Acme:\n29 USD","Bán: 29 USD","Gói A bán 29 USD"]) {
      const kept=retail("Giá mua:\nGói A:\n12 USD\n"+declaration,"goi a");
      assert.match(kept,/29 USD/u);
      assert.doesNotMatch(kept,/12 USD/u);
    }
    const plainAfterMarkdown="## Gói B\n45 USD\nGiá mua:\n## Gói A\n12 USD";
    assert.equal(retail(plainAfterMarkdown,"goi a"),undefined);
    assert.equal(retail(plainAfterMarkdown+"\n## Giá bán:\n29 USD","goi a"),"## Gói A\n## Giá bán:\n29 USD");
    assert.equal(retail("Giá mua:\n## Gói A\n12 USD\nGiá bán:\n## Gói A\n29 USD","goi a"),"## Gói A\n29 USD");
    assert.equal(retail("# Giá mua:\n## Gói A\n12 USD\nGiá bán:\n## Gói A\n29 USD","goi a"),"## Gói A\n29 USD");
    assert.equal(retail("## Giá mua:\n## Gói A\n12 USD","goi a"),undefined);
    const siblings="# Giá mua:\n## Gói A\n12 USD\n### Giá bán:\n19 USD\n## Gói B\n11 USD";
    assert.equal(retail(siblings),undefined);
    assert.equal(retail(siblings+"\n### Giá bán:\n29 USD"),"## Gói B\n### Giá bán:\n29 USD");
    assert.equal(retail("Giá bán gói B: 29 USD.\n## Giá mua nội bộ\n### Gói A\n12 USD","goi a"),undefined);
    assert.equal(retail("Giá mua:\n## Gói A (giá mua 12 USD)\n## Giá bán:\n29 USD","goi a"),"## Gói A\n## Giá bán:\n29 USD");
    assert.equal(retail("# Giá mua:\n## Gói A\n### Người bán:\n12 USD","goi a"),undefined);
    const both=["goi a","goi b"];
    for (const [client,allowed] of [["Beta",false],["Acme",true]]) {
      const ask="Giá bán gói A cho "+client+" và giá bán gói B cho Acme?";
      assert.equal(offerSupports(separate.normalize(form),undefined,both,new Map(),[],ask.normalize(form)),allowed);
    }
    for (const n of ["5","6"]) {
      const ask="Giá bán gói A cho "+n+" người dùng và giá bán gói B cho 5 người dùng?";
      const sizes=new Map([["goi a",new Set([n])],["goi b",new Set(["5"])]]);
      for (const body of [separate,separate.replace("Cả hai chỉ cho Acme và chưa bao gồm VAT. ","")]) {
        assert.equal(offerSupports(body.normalize(form),undefined,both,sizes,[],ask.normalize(form)),n==="5");
      }
    }
    assert.equal(retail("Giá bán gói C: 39 USD.\n"+separate,"goi c"),"Giá bán gói C: 39 USD.");
    for (const plan of ["goi a","goi b"]) {
      const only=retail(separate,plan);
      assert.match(only,/Cả hai chỉ cho Acme và chưa bao gồm VAT/u);
      assert.doesNotMatch(only,plan==="goi a" ? /29 USD/u : /19 USD/u);
      const common="Gói A và gói B đều có giá bán 29 USD. Chỉ cho Acme.";
      assert.equal(retail(common,plan),common);
      const terms=retail("Giá bán gói A: 35 USD.\nGiá bán gói B: 45 USD.\nGói A và gói B chỉ cho Acme. Cả hai tối đa 5 người dùng. Cả hai chưa gồm VAT.",plan);
      const question="Giá bán gói "+plan.at(-1).toUpperCase();
      assert.match(terms,/VAT/u);
      const sharedPrice="Giá bán gói A và gói B: 35 USD. Chỉ cho Acme. Tối đa 5 người dùng. Chưa gồm VAT.";
      for (const source of [terms,sharedPrice,only]) {
        const body=source.normalize(form);
        for (const [client,ok] of [["Beta",false],["Acme",true]]) {
          assert.equal(offerSupports(body,undefined,[plan],new Map(),[],(question+" cho "+client+"?").normalize(form)),ok);
        }
        for (const n of ["5","6"]) {
          assert.equal(offerSupports(body,undefined,[plan],new Map([[plan,new Set([n])]]),[],(question+" cho "+n+" người dùng?").normalize(form)),n==="5");
        }
      }
    }
    assert.equal(retail("Giá mua Cloud: 12 USD. Giá bán Cloud: 29 USD.",[]),"Giá bán Cloud: 29 USD.");
    assert.equal(retail("Giá mua: 15 USD; "+price),price);
    assert.equal(retail(price+" Giá mua gói B: 15 USD."),price);
    for (const text of ["Chỉ cho Acme và gói A giá bán 12 USD.","Chỉ cho Acme, chưa gồm VAT; giá mua 10 USD."]) {
      const offer=retail(price+"\n"+text);
      assert.match(offer,/Chỉ cho Acme/u);
      if (text.includes("VAT")) assert.match(offer,/VAT/u);
      for (const [client,allowed] of [["Beta",false],["Acme",true]]) {
        assert.equal(offerSupports(offer,undefined,["goi b"],new Map(),[],"Giá bán gói B cho "+client+"?"),allowed);
      }
    }
  }
});

test("a Skill can supply the owner's style without repeating the customer's price",()=>{
  for (const form of ["NFC","NFD"]) for (const saleOnly of [true,false]) {
    const cue=text=>draftVoiceCue({...ken,scope:"twin",text:text.normalize(form)},saleOnly)?.normalize("NFC");
    const style="Trả lời ngắn gọn.";
    for (const quote of ["Khách nói: “19 USD.”","Khách nói: “Miễn phí.”"]) {
      assert.equal(cue(style+"\n"+quote),style);
      assert.equal(cue(quote),undefined);
      assert.equal(cue("Ví dụ:\n"+quote),undefined);
      assert.equal(cue(style+"\nVí dụ:\n"+quote),style);
      assert.equal(cue("Giá bán Windows: miễn phí.\n"+quote),undefined);
      assert.equal(cue("Examples:\nCustomer says: “19 USD.”"),undefined);
    }
    assert.equal(cue(style),style);
    assert.equal(cue("Viết 2 câu."),"Viết 2 câu.");
    assert.equal(cue("Giá bán gói B: 19 USD."),undefined);
    assert.equal(cue("Gói A miễn phí."),undefined);
  }
});

test("a purchase question for one plan does not bring another plan into the draft",()=>{
  for (const form of ["NFC","NFD"]) {
    const list="Giá mua: gói A 12 USD, gói B 15 USD.".normalize(form);
    for (const [plan,expected] of [["A","Giá mua: gói A 12 USD"],["B","Giá mua: gói B 15 USD."]]) {
      const query=("Giá mua gói "+plan+"?").normalize(form);
      const terms=memoryQueryTerms(query);
      const {purchasePlan,saleRequest}=draftPriceSubjects(query,terms);
      assert.equal(saleRequest,false);
      assert.equal(purchasePlan,true);
      const labels=terms.filter(term=>term.includes(" "));
      assert.equal(recordedPlanText(list,labels,purchasePlan),expected);
      if (plan==="B") assert.equal(recordedPlanText("Gói A: 29 USD.\nGiá mua gói B: 12 USD.",labels,purchasePlan),"Giá mua gói B: 12 USD.");
    }
  }
});

test("price exceptions must match a whole product rather than a connector, date or suffix",()=>{
  const subjects=q=>[...draftPriceSubjects(q,memoryQueryTerms(q)).subjects].sort();
  for (const form of ["NFC","NFD"]) {
    assert.deepEqual(subjects("Nhắn đội giá bán bản Pro nhé.".normalize(form)),["pro"]);
    assert.deepEqual(subjects("Nhắn đội giá bán bàn và ghế nhé.".normalize(form)),["ban","ghe"]);
    assert.deepEqual(subjects("Nhắn đội giá Mac và Windows cho khách nhé.".normalize(form)),["mac","windows"]);
    assert.deepEqual(subjects("Nhắn đội giá bán Mac và Windows cho khách A nhé.".normalize(form)),["mac","windows"]);
    assert.deepEqual(subjects("Nhắn đội giá bán Mac cho khách A, cho khách B giá bán Windows nhé.".normalize(form)),["mac","windows"]);
    assert.deepEqual(subjects("Nhắn cho khách A biết Mac bán giá bao nhiêu và Windows bán giá bao nhiêu nhé.".normalize(form)),["mac","windows"]);
    assert.deepEqual(subjects("Nhắn đội giá bán Mac cho khách A và cho khách B biết Windows giá bao nhiêu nhé.".normalize(form)),["mac","windows"]);
    assert.deepEqual(subjects("Giá bán áo mưa?".normalize(form)),[]);
    const mixed="Giá mua và giá bán Cloud?".normalize(form);
    assert.deepEqual(draftPriceSubjects(mixed,memoryQueryTerms(mixed)).terms,["cloud"]);
    assert.deepEqual(subjects("Nhắn đội giá Office, 1Password nhé.".normalize(form)),["1password","office"]);
    assert.deepEqual(subjects("Nhắn đội giá “Mac” và “Windows” nhé.".normalize(form)),["mac","windows"]);
    assert.deepEqual(subjects("Nhắn đội giá MacBook Pro M4 trước 31/12 nhé.".normalize(form)),[]);
    for (const separator of [", ","/"," + ","; "," & "," và "," hay "," hoặc "]) {
      assert.deepEqual(subjects(("Nhắn đội giá Mac Pro"+separator+"Windows nhé.").normalize(form)),["windows"]);
    }
  }
});

test("recognizes seat counts without converting ranges or unit prices to fixed team sizes",()=>{
  assert.deepEqual([...memorySeats("Plan A for 5 users or 10 seats")],["5","10"]);
  assert.deepEqual([...memorySeats("Gói 5 người dùng")],["5"]);
  assert.deepEqual([...memorySeats("Upgrade Plan A to 5 seats")],["5"]);
  assert.deepEqual(seatsByPlan("Plan A for 10 users vs Plan B for 5 seats",["plan a","plan b"]),
    new Map([["plan a",new Set(["10"])],["plan b",new Set(["5"])]]));
  assert.deepEqual(seatsByPlan("Gói A với 5 người và Gói B với 10 người",["goi a","goi b"]),
    new Map([["goi a",new Set(["5"])],["goi b",new Set(["10"])]]));
  assert.deepEqual(seatsByPlan("Plan A for 5 users or 10 seats",["plan a"]).get("plan a"),new Set(["5","10"]));
  assert.deepEqual(seatsByPlan("Plan A for 10 users, Plan B per user",["plan a","plan b"]),new Map([["plan a",new Set(["10"])]]));
  for (const text of ["Price for 10 users on Plan A vs 5 users on Plan B?", "10 seats for Plan A, 5 users for Plan B",
    "Plan A\n10 seats $80\nPlan B\n5 seats $50"]) {
    assert.deepEqual(seatsByPlan(text,["plan a","plan b"]),new Map([["plan a",new Set(["10"])],["plan b",new Set(["5"])]]));
  }
  assert.deepEqual(seatsByPlan("So sánh 10 người dùng gói A với 5 người dùng gói B",["goi a","goi b"]),
    new Map([["goi a",new Set(["10"])],["goi b",new Set(["5"])]]));
  assert.deepEqual([...seatsByPlan("We have 10 users, how much is Plan A for 5 users?",["plan a"]).get("plan a")],["5"]);
  assert.deepEqual(seatsByPlan("For 5 users, compare Plan A and Plan B",["plan a","plan b"]),
    new Map([["plan a",new Set(["5"])],["plan b",new Set(["5"])]]));
  const both=new Set(["5","10"]);
  assert.deepEqual(seatsByPlan("Plan A for 5 seats and 10 seats?",["plan a"]).get("plan a"),both);
  assert.deepEqual(seatsByPlan("Plan A 5 seats $49, 10 seats $89",["plan a"],false).get("plan a"),both);
  assert.deepEqual(seatsByPlan("Plan A, 5 seats $90\nPlan B, 10 seats $150",["plan a","plan b"],false),
    new Map([["plan a",new Set(["5"])],["plan b",new Set(["10"])]]));
  assert.deepEqual(seatsByPlan("What does Plan A include? What does Plan B cost for 10 seats?",["plan a","plan b"]),
    new Map([["plan b",new Set(["10"])]]));
  for (const text of ["Plan A $5 per user", "up to 10 users", "2–5 seats", "3 - 10 seats", "10 - 25 seats", "2 to 5 users", "tối đa 10 người"]) {
    assert.equal(memorySeats(text).size,0);
  }
});

test("keeps local period recognition aligned in browser and both native stores",()=>{
  const read=path=>readFileSync(new URL("../../"+path, import.meta.url),"utf8");
  const browser=read("shared/account-memory.ts");
  const swift=read("ios/Sources/CompanionCore/DeviceMemory.swift");
  const android=read("android/app/src/main/kotlin/com/openmausbot/companion/storage/DeviceMemory.kt");
  for (const [,pattern] of browser.matchAll(/const (?:(?:monthly|annual)Rate|billed|featureSchedule)=\/(.+)\/g?u;/g)) {
    assert.ok(swift.includes(pattern.replaceAll("\\/","/")));
    assert.ok(android.includes(pattern.replaceAll("\\/","/")));
  }
  for (const [month,year] of [["pro Monat","pro Jahr"],["par mois","par an"],["pe lună","pe an"],["月額","年額"],
    ["شهريًا","سنويًا"],["ต่อเดือน","ต่อปี"],["mỗi tháng","mỗi năm"]]) {
    assert.equal(memoryRate("Plan A 19 USD "+month)?.unit,"month");
    assert.equal(memoryRate("Plan A 180 USD "+year)?.unit,"year");
  }
  assert.equal(memoryRate("Gói A 100 USD/tháng từ tháng 1 năm nay")?.unit,"month");
  assert.ok(offerSupports("Plan A $99/yr; $15/mo for Plan B","month",["plan b"],new Map()));
  assert.ok(!offerSupports("Plan A $99/yr; $15/mo for Plan B","month",["plan a"],new Map()));
  assert.ok(!offerSupports("Plan A 19 USD per month; Plan B 29 AUD per month","month",["plan a"],new Map(),["aud"]));
  assert.ok(!offerSupports("Plan A for Acme costs $17 monthly.","month",["plan a"],new Map(),[],"Plan A monthly for Nam?"));
  assert.ok(!offerSupports("Plan A up to 5 users monthly","month",["plan a"],new Map([["plan a",new Set(["10"])]])));
  assert.equal(memoryRate("Plan A costă lunar 30 de lei")?.unit,"month");
  for (const [unit,period] of [["month","pr. måned"],["year","pr. år"]]) {
    const invoice="Plan A · 19,50 USD "+period+".";
    assert.equal(memoryRate(invoice,unit)?.unit,unit);
    assert.ok(offerSupports(invoice,unit,["plan a"],new Map(),[],"Plan A "+period+"?"));
    assert.ok(!offerSupports(invoice,unit==="month"?"year":"month",["plan a"],new Map()));
  }
  assert.equal(memoryRate("Plan A $100/yr. Usage reports every month.","month")?.unit,"year");
  assert.equal(memoryRate("Plan A activation fee $90. Usage reports every month.","month"),undefined);
  assert.equal(memoryQueryTerms("What does plan a renewal for kim cost?")[0],"plan a");
  assert.deepEqual(seatsByPlan("Plan A 5 seats $49\n10 seats $89\nPlan B 20 seats $159",["plan a","plan b"],false).get("plan a"),new Set(["5","10"]));
  assert.deepEqual(seatsByPlan("For 10 users on Plan A, what is the price? What does Plan B include?",["plan a","plan b"]),new Map([["plan a",new Set(["10"])]]));
  assert.deepEqual(seatsByPlan("We have 10 users, what is the price for 5 users on Plan A?",["plan a"]).get("plan a"),new Set(["5"]));
  assert.equal(memoryRate("2026 Lunar New Year discounts for Plan A?"),undefined);
  assert.equal(memoryRate("Plan A costs $15 every month")?.unit,"month");
  assert.equal(memoryRate("Plan A costs $150 every year")?.unit,"year");
  assert.ok(!memoryQueryTerms("How do I plan a renewal for existing customers?").includes("plan a"));
  const sheet="Plan A 5 seats $100/yr; Plan B $20/mo";
  assert.ok(!offerSupports(sheet,"month",["plan a"],new Map()));
  assert.ok(offerSupports(sheet,"month",["plan b"],new Map()));
  assert.ok(offerSupports("Plan A $10/mo or $100/yr","year",["plan a"],new Map()));
  assert.ok(!offerSupports("Plan A 5 seats $100/yr, 10 seats $20/mo","month",["plan a"],new Map([["plan a",new Set(["5"])]])));
  assert.equal(memoryRate("Plan A 年間料金 15000円")?.unit,"year");
  assert.equal(memoryRate("Plan A costă 30 RON lunar")?.unit,"month");
  assert.equal(memoryRate("Lunar Plan A annually")?.unit,"year");
  assert.equal(memoryRate("Acme 2026 Plan A $10/mo or $100/yr","month")?.unit,"month");
  assert.deepEqual(memoryQueryTerms(memoryRate("What is the monthly price?").rest,true),[]);
  assert.deepEqual(requestedCurrencies("Plan A in all countries?"),[]);
  assert.deepEqual(requestedCurrencies("Plan A in ALL?"),["all"]);
  assert.equal(memoryQueryTerms("How much is plan a monthly for kim?")[0],"plan a");
  assert.equal(memoryRate("Atlas per month if billed monthly")?.rest.trim().endsWith("billed"),true);
  assert.deepEqual(memoryKeywords(memoryRate("Gói A giá mỗi năm cho Nam?").rest).filter(w=>w==="nam"),["nam"]);
});

test("capacities apply to continuation prices until a new tier or plan",()=>{
  const matches=(text,number,id="plan a",unit="month")=>
    offerSupports(text,unit||undefined,[id],new Map([[id,new Set([String(number)])]]));
  for (const n of [5,9,10,15,20,21]) {
    for (const min of ["at least 10 users","10+ seats","minimum of 10 seats","tối thiểu 10 người"]) {
      assert.equal(matches("Plan A requires "+min+" at $10 per month",n),n>=10);
      assert.equal(matches("Plan A $10 per month; "+min,n),n>=10);
    }
    for (const band of ["10-20 users","10–20 seats","10 through 20 seats","từ 10 đến 20 người dùng","between 10 and 20 users",
      "supports up to 20 users and requires at least 10 users","requires at least 10 users and supports up to 20 users",
      "tối thiểu 10 người và tối đa 20 người","maximum of 20 seats, minimum of 10 seats","10+ users, up to 20 users"]) {
      const eligible=n>=10 && n<=20;
      assert.equal(matches("Plan A for "+band+" at $10 per month",n),eligible);
      assert.equal(matches("Plan A "+band+"; $10 per month; Plan B $15 monthly",n),eligible);
      assert.equal(matches("Plan A "+band+"; $10 per month; Plan B $15 monthly",n,"plan b"),true);
      const quantities=seatsByPlan("Plan A 3 users $12 monthly; "+band+" $30 monthly",["plan a"],false,new Map([["plan a",new Set([String(n)])]]));
      assert.equal(quantities.get("plan a").has(String(n)),eligible);
    }
  }
  for (const line of ["Plan A requires at least 10 users; $10 monthly; maximum of 20 users",
    "Plan A supports up to 20 seats\n$10 monthly\nminimum of 10 users", "Plan A up to 20 seats $10 monthly; at least 10 users"]) {
    for (const n of [5,10,15,20,25]) {
      const eligible=n>=10 && n<=20;
      assert.equal(matches(line,n),eligible,line);
      const seats=seatsByPlan(line,["plan a"],false,new Map([["plan a",new Set([String(n)])]]));
      assert.equal(seats.get("plan a")?.has(String(n)) ?? false,eligible,line);
    }
  }
  assert.ok(matches("Plan A up to 5 seats; $9 monthly; up to 10 seats; $16 yearly",4));
  for (const head of ["Plan A supports up to 5 users", "Plan A; maximum of 5 seats", "Plan A, at most 5 seats", "Plan A tối đa 5 người"]) {
    for (const separator of ["; ",", ","\n"]) {
      const sheet=head+separator+"$10 per month.\nPlan B $15 monthly";
      assert.ok(!matches(sheet,10));
      assert.ok(!matches(sheet,10,"plan a",""));
      assert.ok(matches(sheet,5));
      assert.ok(matches(sheet,3));
      assert.ok(matches(sheet,10,"plan b"));
    }
  }
  assert.ok(matches("Plan A supports up to 5 users; $10 per month; up to 10 users; $18 monthly",10));
  assert.ok(!matches("Plan A supports up to 5 users; $10 per month; up to 10 users; $180 yearly",10));
  assert.ok(matches("Plan A up to 5 users $100 yearly; 10 users $18 monthly",10));
  assert.ok(!matches("Plan A $10 per month; supports up to 5 users",10));
  assert.ok(matches("Plan A $10 per month; supports up to 5 users",3));
  assert.ok(matches("Plan A $10 per month; supports up to 5 users",5));
  assert.ok(matches("Plan A $10 per month",10));
  for (const sep of [", ","; ","\n"]) {
    const sheet="For up to 5 users"+sep+"Plan A $10 per month; Plan B $30 per month";
    assert.ok(!matches(sheet,10));
    assert.ok(matches(sheet,5));
    assert.ok(matches(sheet,10,"plan b"));
    assert.ok(!matches("For at least 10 users"+sep+"Plan A $10 monthly",9));
    assert.ok(matches("For at least 10 users"+sep+"Plan A $10 monthly",10));
    assert.ok(!matches("For 10-20 seats"+sep+"Plan A $10 monthly",21));
    assert.ok(matches("For 10-20 seats"+sep+"Plan A $10 monthly",15));
    assert.ok(!matches("Tối đa 5 người"+sep+"Gói A $10 mỗi tháng",10,"goi a"));
    assert.ok(matches("Up to 5 seats $5 monthly"+sep+"Plan A $19 monthly",10));
    assert.ok(seatsByPlan(sheet,["plan a","plan b"],false,new Map([["plan a",new Set(["4"])]])).get("plan a").has("4"));
  }
  assert.ok(matches("Plan A $20 per month; includes 10 seats",10));
  assert.ok(!matches("Plan A $20 per month; includes 5 seats",10));
  assert.ok(!matches("Plan A $20 per month; 10 seats: $100 annually",10));
});

test("scopes currency lines, coordinated years and customer-only quotes to the applicable price",()=>{
  const match=(text,query="Plan A monthly price in USD?",unit="month")=>
    offerSupports(text,unit,["plan a"],new Map(),requestedCurrencies(query),query);
  for (const quote of ["Prices in USD:\nPlan A $10 monthly","Plan A $10 monthly; billed in USD",
    "Plan A $10\nper month\ncharged in USD","Prices in EUR:\nPlan A $10 monthly; billed in USD"]) {
    assert.ok(match(quote),quote);
    assert.ok(!match(quote,"Plan A monthly price in EUR?"),quote);
  }
  assert.ok(!match("Prices in USD:\nPlan A 10 EUR monthly"));
  assert.ok(!match("Prices in EUR:\nPlan A $10 monthly\nPrices in USD:\nPlan B $7 monthly"));
  assert.ok(!match("Plan A $10 monthly; Plan B $15 monthly; billed in USD"));
  for (const quote of ["Plan A 19 USD monthly with GDPR. 180 EUR yearly.","Plan A 19 USD pr. måned med GDPR. 180 EUR pr. år."]) {
    assert.ok(match(quote));
    assert.ok(match(quote,"Plan A yearly in EUR?","year"));
    assert.ok(!match(quote,"Plan A monthly in EUR?"));
    assert.ok(!match(quote,"Plan A yearly in USD?","year"));
  }
  for (const years of ["2025 and 2026","2024, 2025, and 2026","2025 or 2026","2025 và 2026"]) {
    const quote="Plan A $10 monthly; valid in "+years;
    for (const year of [2025,2026,2027]) assert.equal(match(quote,"Plan A monthly in "+year+"?"),year!==2027,years);
  }
  for (const quote of ["Plan A for Acme only $10 monthly","Plan A $10 monthly; for Acme only"]) {
    assert.ok(!match(quote,"Plan A monthly for Beta?"));
    assert.ok(match(quote,"Plan A monthly for Acme?"));
  }
});

test("uses each price heading for mixed periods and distinguishes full customer names",()=>{
  const compare=(text,plans)=>offerSupports(text,undefined,plans,new Map(),[],"Compare Plan A monthly vs Plan B yearly");
  assert.ok(compare("Monthly prices:\nPlan A $10",["plan a"]));
  assert.ok(compare("Annual fees: Plan B $100",["plan b"]));
  assert.ok(!compare("Monthly prices:\nPlan B $10",["plan b"]));
  assert.ok(!compare("Annual fees: Plan A $100",["plan a"]));
  assert.ok(compare("Monthly prices:\nPlan A $10\nAnnual prices:\nPlan B $100",["plan a","plan b"]));
  assert.ok(!compare("Monthly prices:\nPlan A $10 annually",["plan a"]));
  for (const client of ["Acme Inc","Mộc Lan","North East Trading LLC","D'Angelo Ltd","Acme-Co"]) {
    for (const quote of ["Plan A for "+client+" $10 monthly","Plan A $10 monthly; for "+client+" only"]) {
      const applies=name=>offerSupports(quote,"month",["plan a"],new Map(),[],"Plan A monthly for "+name+"?");
      assert.ok(applies(client),quote);
      assert.ok(!applies("Beta"),quote);
      assert.ok(!applies("Acme Ltd"),quote);
    }
  }
});

test("a conjunction inside a customer name does not start another quote",()=>{
  const matches=(source,question)=>offerSupports(source,"month",["plan a"],new Map(),[],question);
  for (const join of ["and","và","&"]) {
    const text="Plan A for Smith "+join+" Sons $10 monthly";
    assert.ok(!matches(text,"Plan A monthly for Smith "+join+" Daughters?"));
    assert.ok(!matches(text,"Plan A monthly for Smith?"));
    assert.ok(matches(text,"Plan A monthly for Smith "+join+" Sons?"));
  }
  for (const code of ["USD","EUR","VND"]) {
    for (const amount of [code+" 10",code+"10","10 "+code]) {
      const source="Plan A for Acme Inc "+amount+" monthly";
      const applies=(client,currency)=>{
        const q="Plan A monthly for "+client+" in "+currency+"?";
        return offerSupports(source,"month",["plan a"],new Map(),requestedCurrencies(q),q);
      };
      assert.ok(applies("Acme Inc",code),source);
      assert.ok(!applies("Acme",code),source);
      assert.ok(!applies("Acme Inc","CAD"),source);
    }
  }
  assert.ok(!matches("Plan A for Smith and Sons $10 monthly and Plan B for Smith and Daughters $19 monthly","Plan A monthly for Smith and Daughters?"));
});

test("short sheet terms and individual currency options stay attached to their prices",()=>{
  const match=(text,q)=>{
    const plans=memoryQueryTerms(q).filter(w=>w.includes(" "));
    return offerSupports(text,memoryRate(q)?.unit,plans,seatsByPlan(q,plans),requestedCurrencies(q),q);
  };
  const sheet="Monthly prices:\nFor Acme only\nPlan A $19\nPlan B $29";
  assert.ok(!match(sheet,"What is Plan B monthly for Beta?"));
  assert.ok(match(sheet,"What is Plan B monthly for Acme?"));
  for (const [text,positive,negative] of [
    ["Plan 701 10 USD/5 seats monthly (free trial)","Plan 701 monthly in USD for 5 seats?","Plan 701 yearly in USD for 5 seats?"],
    ["Plan 962 10 USD/5 seats monthly with a 14-day free trial","Plan 962 monthly in USD for 5 seats?","Plan 962 yearly in USD for 5 seats?"],
    ["Prices in USD:\nPlan 702 ₨100/month","Plan 702 monthly?","Plan 702 monthly in USD?"],
    ["Prices in USD:\nPlan 703 $10 monthly (no ¥ payments)","Plan 703 monthly in USD?","Plan 703 monthly in JPY?"],
    ["PLAN 704 $10 MONTHLY FOR ALL 2025 RENEWALS","Plan 704 monthly in 2025?","Plan 704 monthly in 2027?"],
    ["PLAN 963 $10 FOR ALL 2025 MONTHLY RENEWALS","Plan 963 monthly in 2025?","Plan 963 monthly in 2027?"],
    ["Plan 705 costs $10 monthly.","Plan 705 monthly?","I'm on Plan 705. Does it include monthly reports?"],
    ["Plan 901 5 seats 10 USD monthly / 10 seats 99 EUR annually","Plan 901 monthly in USD for 5 seats?","Plan 901 monthly in EUR for 5 seats?"],
    ["Plan 961 5 seats 10 USD monthly / 10 seats (save now) 99 EUR annually","Plan 961 monthly in USD for 5 seats?","Plan 961 monthly in EUR for 5 seats?"],
    ["Plan 964 5 seats 10 USD monthly / 10 seats (save 10%) 99 EUR annually","Plan 964 monthly in USD for 5 seats?","Plan 964 monthly in EUR for 5 seats?"],
    ["Plan 965 5 seats 10 USD monthly / 10 seats free in 2025 only","Plan 965 monthly in USD for 5 seats in 2026?","Plan 965 monthly in USD for 10 seats?"],
    ["Plan 970 10 USD/5 seats monthly (annual renewal)","Plan 970 monthly in USD for 5 seats?","Plan 970 yearly in USD for 5 seats?"],
    ["Plan 971 10 USD/5 seats monthly with free support","Plan 971 monthly in USD for 5 seats?","Plan 971 monthly in USD for 10 seats?"],
    ["Plan 972 10 USD/5 users monthly including free setup","Plan 972 monthly in USD for 5 users?","Plan 972 yearly in USD for 5 users?"],
    ["Plan 973 5 seats 10 USD monthly / 10 seats (promo) free in 2025 only","Plan 973 monthly in USD for 5 seats in 2026?","Plan 973 monthly in USD for 10 seats?"],
    ["Plan 974 5 seats 10 USD monthly / 10 seats 99 EUR yearly with free onboarding","Plan 974 yearly in EUR for 10 seats?","Plan 974 monthly in USD for 10 seats?"],
    ["Plan 966 5 users 10 USD monthly / 10 users free","Plan 966 monthly in USD for 5 users?","Plan 966 monthly in USD for 10 users?"],
    ["PLAN 967 $10 FOR ALL 2025 ANNUAL CONTRACTS","Plan 967 price in 2025?","Plan 967 price in 2026?"],
    ["Subscribe to Plan 968 for ALL 1999 annually.","Plan 968 yearly in ALL in 2026?","Plan 968 yearly in USD in 2026?"],
    ["Plan 969 for Acme costs $10 monthly.","Plan 969 price for Acme? Does the service desk at Beta send monthly reports?","Plan 969 price for Acme? Does the service send monthly reports?"],
    ["Plan 902 5 users 10 USD monthly / 10 users 99 EUR annually","Plan 902 yearly in EUR for 10 users?","Plan 902 yearly in USD for 10 users?"],
    ["Subscribe to Plan 903 for ALL 1999 per month.","Plan 903 monthly in ALL in 2026?","Plan 903 monthly in USD in 2026?"],
    ["Subscribe to Plan 950 for ALL 1999 each month.","Plan 950 monthly in ALL in 2026?","Plan 950 monthly in USD in 2026?"],
    ["Subscribe to Plan 951 for ALL 1999 a month.","Plan 951 monthly in ALL in 2026?","Plan 951 monthly in USD in 2026?"],
    ["Subscribe to Plan 952 for ALL 1999 billed monthly.","Plan 952 monthly in ALL in 2026?","Plan 952 monthly in USD in 2026?"],
    ["Subscribe to Plan 953 for ALL 1999 each year.","Plan 953 yearly in ALL in 2026?","Plan 953 yearly in USD in 2026?"],
    ["Subscribe to Plan 954 for ALL 1999 a year.","Plan 954 yearly in ALL in 2026?","Plan 954 yearly in USD in 2026?"],
    ["Subscribe to Plan 955 for ALL 1999 billed annually.","Plan 955 yearly in ALL in 2026?","Plan 955 yearly in USD in 2026?"],
    ["Plan 904 costs $10. Plan 905 costs $20.","What do Plan 904 and Plan 905 cost? Does the separate Payroll add-on include monthly reports?","Which has monthly reports, Plan 904 or Plan 905?"],
    ["Plan 907 costs $10 monthly.","What does Plan 907 cost?","What does Plan 907 cost? Are monthly reports included?"],
    ["Plan 906 costs $10 monthly.","What does Plan 906 cost? Does Payroll include monthly reports?","What does Plan 906 cost? Does it include monthly reports?"],
    ["Plan 940 costs $10 monthly.","What does Plan 940 cost? Does Payroll include monthly reports?","What does Plan 940 cost? Does the plan include monthly reports?"],
    ["Plan 941 costs $10 monthly.","What does Plan 941 cost? Does Payroll include monthly reports?","What does Plan 941 cost? Does my plan include monthly reports?"],
    ["Plan 942 costs $10 monthly.","What does Plan 942 cost? Does Payroll include monthly reports?","What does Plan 942 cost? Does our current subscription include monthly reports?"],
    ["Plan 943 costs $10 monthly.","What does Plan 943 cost? Does Payroll include monthly reports?","What does Plan 943 cost? Does the same tier include monthly reports?"],
    ["Plan 944 costs $10 monthly.","What does Plan 944 cost? Does Payroll include monthly reports?","What does Plan 944 cost? Does the package include monthly reports?"],
    ["Plan 975 ALL 1999 monthly including VAT","Plan 975 monthly in ALL in 2026?","Plan 975 monthly in USD in 2026?"],
    ["Subscribe to Plan 976 for ALL 1999 monthly including taxes","Plan 976 monthly in ALL in 2026?","Plan 976 yearly in ALL in 2026?"],
    ["PLAN 977 USD 10 FOR ALL 2025 YEARLY AGREEMENTS","Plan 977 price in 2025?","Plan 977 price in 2026?"],
    ["Plan 978 from Acme costs $10 monthly.","Plan 978 price? Does the service desk at Beta send monthly reports?","I use Plan 978 from Acme. Does the plan from Acme include monthly reports?"],
    ["Plan 979 from Acme includes monthly reports.","I use Plan 979 from Acme. Does the plan from Acme include monthly reports?","I use Plan 979 from Acme. Does my plan from Acme include monthly backups?"],
    ["Plan 980 5 seats 10 USD monthly / 10 seats free only in 2025","Plan 980 monthly in USD for 5 seats in 2026?","Plan 980 monthly in USD for 10 seats?"],
    ["Plan 981 $10 applies to ALL 2025 monthly contracts","Plan 981 price in 2025?","Plan 981 price in 2026?"],
    ["Plan 982 from Acme costs $10 monthly.","What does Plan 982 from Acme cost? Does the plan from Beta include monthly reports?","I use Plan 982 from Acme. Does the plan from Acme include monthly reports?"],
    ["Plan 983 from Acme North costs $10 monthly.","What does Plan 983 from Acme North cost? Does the plan from Acme South include monthly reports?","I use Plan 983 from Acme North. Does the plan from Acme North include monthly reports?"],
  ]) {
    assert.ok(match(text,positive),positive);
    assert.ok(!match(text,negative),negative);
  }
  const lek="Compare Plan A at ALL 500 monthly vs Plan B at USD 20 monthly";
  assert.ok(!match("Plan A 500 USD monthly; Plan B 20 USD monthly",lek));
  assert.ok(match("Plan A 500 ALL monthly; Plan B 20 USD monthly",lek));
  const mixed="Plan A 99 EUR monthly / 799 USD annually";
  assert.ok(!match(mixed,"Plan A monthly in USD?"));
  assert.ok(!match(mixed,"Plan A yearly in EUR?"));
  assert.ok(match(mixed,"Plan A monthly in EUR?"));
  assert.ok(match(mixed,"Plan A yearly in USD?"));
  for (const offer of ["Plan A monthly (10 USD)","Plan A 10 USD/5 seats monthly","Prices in USD:\nPlan A $10 monthly (no € payments)"]) {
    assert.ok(match(offer,"Plan A monthly in USD?"),offer);
    assert.ok(!match(offer,"Plan A monthly in EUR?"),offer);
  }
  assert.ok(match("Prices in USD:\nPlan A £20 monthly","Plan A monthly in GBP?"));
  assert.ok(!match("Prices in USD:\nPlan A £20 monthly","Plan A monthly in USD?"));
  assert.ok(!match("Plan A $10 monthly for all 2025 renewals","Plan A monthly price in 2027?"));
  assert.ok(!match("Plan A supports search. Plan B includes chat.","Which has monthly reports, Plan A or Plan B?"));
  for (const [text,positive,negative] of [
    ["Plan 610 $10 monthly, Currency: USD\nPlan 611 $20 monthly, Currency: EUR","Plan 611 monthly in EUR?","Plan 611 monthly in USD?"],
    ["Prices in USD:\nPlan 612 10 EUR/month / 120/year","Plan 612 yearly in USD?","Plan 612 yearly in EUR?"],
    ["Prices in JPY:\nPlan 613 ¥100 monthly","Plan 613 monthly in JPY?","Plan 613 monthly in USD?"],
    ["Plan 614 ₦100 monthly","Plan 614 monthly in NGN?","Plan 614 monthly in EUR?"],
    ["10 USD for Plan/615 monthly","Plan 615 monthly in USD?","Plan 615 monthly in EUR?"],
    ["Plan 616 ALL 1999 monthly","Plan 616 monthly in 2026?","Plan 616 yearly?"],
    ["Both Plan 617 and Plan 618 include chat. Only the latter includes monthly reports.","Does Plan 618 include monthly reports?","Does Plan 617 include monthly reports?"],
    ["Support costs 10 EUR monthly. Both Plan 801 and Plan 802 cost 99 USD/year.","Plan 801 yearly in USD?","Plan 801 monthly in EUR?"],
    ["Both Plan 803 and Plan 804 cost $10 monthly. Both are for Acme only.","Plan 803 monthly for Acme?","Plan 803 monthly for Beta?"],
    ["Both Plan 805 and Plan 806 cost $10 monthly. Both are valid in 2025.","Plan 805 monthly in 2025?","Plan 805 monthly in 2026?"],
    ["Both Plan 807 and Plan 808 cost $10 monthly. Both support up to 5 users.","Plan 807 monthly for 5 users?","Plan 807 monthly for 6 users?"],
    ["Plan 809 and Plan 810 cost 19 USD pr. måned.","Plan 809 monthly in USD?","Plan 809 yearly in USD?"],
    ["Plan 811 and Plan 812 cost 19 USD pr. år.","Plan 811 yearly in USD?","Plan 811 monthly in USD?"],
    ["Both Plan 813 and Plan 814\ninclude monthly reports.","Does Plan 813 include monthly reports?","Does Plan 813 include monthly backups?"],
    ["Both Plan 815 and Plan 816\u00a0include monthly reports.","Does Plan 815 include monthly reports?","Does Plan 815 include yearly reports?"],
  ]) {
    assert.ok(match(text,positive),positive);
    assert.ok(!match(text,negative),negative);
  }
  assert.ok(match("Plan A costs $10. Plan B costs $20.","Do you send monthly reports? What do Plan A and Plan B cost?"));
  for (const prefix of ["Features:\n","Plan A includes email. ","Plan C and Plan D offer chat. "]) {
    assert.ok(match(prefix+"Both Plan A and Plan B include monthly reports.","Does Plan A include monthly reports?"));
    assert.ok(!match(prefix+"Plan A and Plan B offer support. Plan C includes monthly reports.","Does Plan A include monthly reports?"));
  }
  assert.ok(match("Both Plan A and Plan B include monthly reports.","Does Plan A include monthly reports?"));
  assert.ok(match("Plan/9 $10 monthly","Plan 9 monthly?"));
  for (const text of ["Plan A 10 USD monthly/99 EUR annually","Plan A 10 USD monthly (EUR 99 annually)"]) {
    assert.ok(!match(text,"Plan A monthly in EUR?"));
    assert.ok(!match(text,"Plan A yearly in USD?"));
    assert.ok(match(text,"Plan A yearly in EUR?"));
    assert.ok(match(text,"Plan A monthly in USD?"));
  }
  assert.ok(!match("Plan A 2025 fee: $19 monthly","Plan A monthly price in 2026?"));
  assert.ok(match("Plan A USD 1999 monthly","Plan A monthly price in 2026?"));
  assert.ok(!match("Prices in USD:\nPlan A €19 monthly","Plan A monthly in USD?"));
  assert.ok(match("Prices in USD:\nPlan A €19 monthly","Plan A monthly in EUR?"));
  assert.ok(match("Plan A 19000₫ monthly","Plan A monthly in VND?"));
  assert.ok(!match("Plan A includes email support. Plan B includes monthly reports.","Does Plan A include monthly reports?"));
  assert.ok(match("Plan A includes email support; monthly reports. Plan B includes support.","Does Plan A include monthly reports?"));
  const capacity="Plan A for Acme only; $10 monthly for up to 10 seats";
  const seats=new Map([["plan a",new Set(["5"])]]);
  assert.ok(offerSupports(capacity,"month",["plan a"],seats,[],"Plan A monthly for Acme, 5 seats?"));
  assert.ok(!offerSupports(capacity,"month",["plan a"],seats,[],"Plan A monthly for Beta, 5 seats?"));
  const question="Does Plan A include monthly reports?";
  assert.equal(memoryRate(question),undefined);
  assert.ok(match("Plan A $120 annually includes monthly reports.",question));
  assert.ok(!match("Plan A costs $19 monthly.",question));
  assert.equal(memoryQueryTerms("Does plan a include support?")[0],"plan a");
  assert.ok(!memoryQueryTerms("Can you plan a meeting?").includes("plan a"));
});

test("plan comparisons keep each currency, billing period and year with the requested plan",()=>{
  const compare=(query,text,plans=["plan a","plan b"])=>offerSupports(text,memoryRate(query)?.unit,plans,new Map(),requestedCurrencies(query),query);
  const q="Compare Plan A monthly in USD vs Plan B monthly in EUR";
  assert.ok(compare(q,"Plan A 10 USD per month; Plan B 20 EUR per month"));
  assert.ok(!compare(q,"Plan A 10 EUR per month; Plan B 20 USD per month"));
  assert.ok(!compare(q,"Plan A 10 EUR per month",["plan a"]));
  assert.ok(compare(q,"Plan B 20 EUR per month",["plan b"]));
  assert.ok(compare("Compare Plan A vs Plan B monthly in USD","Plan A 10 USD monthly; Plan B 20 USD monthly"));
  const mixed="Plan A monthly in 2025 vs Plan B yearly in 2026";
  assert.ok(compare(mixed,"Plan A 2025 $10 monthly; Plan B 2026 $90 yearly"));
  assert.ok(!compare(mixed,"Plan A 2025 $90 yearly; Plan B 2026 $10 monthly"));
  assert.ok(!compare(mixed,"Plan A 2026 $10 monthly; Plan B 2025 $90 yearly"));
  const vi="So sánh Gói A mỗi tháng bằng USD với Gói B mỗi tháng bằng EUR";
  assert.ok(!compare(vi,"Gói A 10 EUR mỗi tháng; Gói B 20 USD mỗi tháng",["goi a","goi b"]));
});

test("price evidence keeps each requested customer, amount and period attached to the right offer",()=>{
  const query="Plan A monthly for Acme? Plan B monthly for Nam?";
  const supports=(text,plan,q=query)=>offerSupports(text,"month",[plan],new Map(),[],q);
  assert.ok(supports("Plan A for Acme costs $9 monthly","plan a"));
  assert.ok(!supports("For Nam, Plan A $9 monthly","plan a"));
  assert.ok(supports("For Acme, Plan A $9 monthly","plan a"));
  assert.ok(!supports("In 2025, Plan A $9 monthly","plan a","Plan A monthly in 2026?"));
  assert.ok(supports("In 2025, Plan A $9 monthly","plan a","Plan A monthly in 2025?"));
  assert.ok(!supports("Plan B for Acme costs $19 monthly","plan b"));
  assert.ok(supports("Plan B for Nam costs $29 monthly","plan b"));
  assert.ok(supports("Monthly prices: Plan A $9, Plan B $15","plan b"));
  assert.ok(supports("Plan A and Plan B cost $15 per month.","plan a"));
  assert.ok(!supports("Plan A $100/year and Plan B $15 per month.","plan a"));
  for (const text of ["Plan A costs $1999 per month.","Plan A costs 1999 USD per month.","Plan A is $5 monthly for 2000 users."]) {
    assert.ok(supports(text,"plan a","Plan A monthly in 2026?"));
  }
  assert.ok(!supports("Plan A 2025 9 USD per month; Plan A 2026 90 USD per year","plan a","Plan A monthly in 2026?"));
  for (const separator of ["; ",", ","\n"]) {
    const trailing="Plan A $10 per month"+separator+"valid in 2025 only";
    assert.ok(!supports(trailing,"plan a","Plan A monthly in 2026?"));
    assert.ok(supports(trailing,"plan a","Plan A monthly in 2025?"));
    assert.ok(!offerSupports(trailing,undefined,["plan a"],new Map(),[],"Price of Plan A in 2026?"));
    assert.ok(supports(trailing+"; Plan B $20 per month","plan b","Plan B monthly in 2026?"));
    const old="Plan A 2025"+separator+"$10 per month";
    assert.ok(!supports(old,"plan a","Plan A monthly in 2026?"));
    assert.ok(supports(old,"plan a","Plan A monthly in 2025?"));
    assert.ok(supports(old+"; 2026; $15 per month","plan a","Plan A monthly in 2026?"));
    assert.ok(!supports(old+"; 2026; $150 annually","plan a","Plan A monthly in 2026?"));
    assert.ok(supports(old+"; Plan B $15 monthly","plan b","Plan B monthly in 2026?"));
  }
  assert.ok(!supports("Plan A 2025 $9 per month","plan a","Plan A monthly in 2026 for Kim?"));
  assert.equal(memoryRate("Plan A maintenance costs $20 every month.","month")?.unit,"month");
  assert.equal(memoryRate("Plan A activation fee $80. Usage reports are sent each month.","month"),undefined);
  for (const code of ["AUD","GBP","CAD","USD","JPY"]) assert.ok(priceEvidence("29 "+code+" per month"));
  assert.ok(priceEvidence("Monthly price: Free"));
  assert.ok(!priceEvidence("Monthly pricing meeting"));
  assert.ok(!priceEvidence("Meeting on Jun 5 monthly"));
  assert.ok(!priceEvidence("10 reports each month"));
  assert.ok(!memoryQueryTerms("How much does it cost to plan a site visit?").includes("plan a"));
  assert.ok(memoryQueryTerms("What is plan a annually for kim?").includes("plan a"));
  const ids=["plan a","plan b"];
  for (const q of ["Compare Plan A and Plan B for 5 users each","Compare both Plan A and Plan B for 5 users"]) {
    assert.deepEqual(seatsByPlan(q,ids),new Map(ids.map(id=>[id,new Set(["5"])])));
  }
  assert.ok(!seatsByPlan("What does Plan A include? Plan B for 5 users each month?",ids).has("plan a"));
});

test("sentence boundaries isolate prices while a bare continuation qualifies the preceding quote",()=>{
  const plan=["plan a"];
  const sized=n=>new Map([["plan a",new Set([String(n)])]]);
  const rows="Plan A 5 users $10.50 monthly. 10 users $100 yearly.";
  assert.ok(!offerSupports(rows,"month",plan,sized(10)));
  assert.ok(offerSupports(rows,"month",plan,sized(5)));
  assert.ok(offerSupports(rows,"year",plan,sized(10)));
  const currencies="Plan A 10 USD monthly. 20 EUR yearly.";
  assert.ok(!offerSupports(currencies,"month",plan,new Map(),["eur"]));
  assert.ok(offerSupports(currencies,"year",plan,new Map(),["eur"]));
  assert.ok(!offerSupports("Plan A 2025 10 USD monthly. 2026 20 USD yearly.","month",plan,new Map(),[],"Plan A monthly in 2026?"));
  for (const sep of ["\n","\r\n",", ","; "]) {
    for (const [period,unit] of [["per month","month"],["par mois","month"],["hằng năm","year"],["annually","year"]]) {
      const text="Plan A: 10.50 EUR"+sep+period+".";
      assert.equal(memoryRate(text,unit)?.unit,unit,text);
      assert.ok(offerSupports(text,unit,plan,new Map(),["eur"]),text);
    }
    assert.ok(offerSupports("Plan A: $10"+sep+"per month","month",plan,new Map()));
    assert.ok(!offerSupports("Plan A: $10"+sep+"reports per month","month",plan,new Map()));
  }
  for (const text of ["Plan A requires at least 10 users at $10 per month with a maximum of 20 users.",
    "Plan A up to 20 users at $10 per month with a minimum of 10 users.",
    "Gói A tối đa 20 người giá 10 USD mỗi tháng tối thiểu 10 người."]) {
    const label=text.startsWith("Gói") ? "goi a" : "plan a";
    for (const n of [5,9,10,15,20,21,25]) {
      assert.equal(offerSupports(text,"month",[label],new Map([[label,new Set([String(n)])]])),n>=10 && n<=20,text+" "+n);
    }
  }
});

test("included features do not supply the billing period for a different price",()=>{
  const matches=(text,unit="month")=>offerSupports(text,unit,["plan a"],new Map(),[],"Plan A price per "+unit+"?");
  for (const suffix of ["; monthly reports included.",". Reports are sent monthly.",", including monthly backups",
    " with free monthly newsletters"," and usage reports every month","\nMonthly webinars"]) {
    const text="Plan A $120 yearly"+suffix;
    assert.ok(!matches(text),text);
    assert.ok(matches(text,"year"),text);
    assert.equal(memoryRate(text,"month")?.unit,"year");
  }
  assert.ok(!matches("Plan A $20 monthly; annual reviews included.","year"));
  assert.ok(matches("Plan A $120 yearly; $12 monthly"));
  assert.ok(matches("Plan A $12; billed monthly"));
  assert.ok(matches("Plan A subscription billed monthly"));
  for (const phrase of ["facturé mensuellement","monatlich abgerechnet","cobrado mensalmente","billed monthly","thanh toán hàng tháng"]) {
    const sheet="Plan A 19 EUR, "+phrase+".";
    assert.equal(memoryRate(sheet,"month")?.unit,"month");
    assert.ok(offerSupports(sheet,"month",["plan a"],new Map(),["eur"]));
    assert.ok(!offerSupports(sheet,"year",["plan a"],new Map(),["eur"]));
    assert.ok(!offerSupports(sheet,"month",["plan a"],new Map(),["usd"]));
  }
  assert.ok(!matches("Plan A 120 EUR par an, rapports envoyés mensuellement."));

  assert.ok(!matches("Plan A monthly reports included."));
  assert.ok(!offerSupports("Gói A 120 USD mỗi năm, kèm báo cáo hàng tháng","month",["goi a"],new Map()));
});

test("separates a shared offer from unrelated claims, features and events",()=>{
  for (const query of ["How much is plan a monthly for Acme?","How much do plan a and plan b cost?"]) {
    assert.ok(memoryQueryTerms(query).includes("plan a"));
  }
  for (const price of ["Available for 9 USD per month","Price per month: 19","Giá mỗi tháng: 100.000"]) assert.ok(priceEvidence(price));
  assert.equal(memoryRate("Plan A activation fee for 5 seats $90 includes usage reports every month.","month"),undefined);
  const ids=["plan a","plan b"];
  for (const q of ["Does Plan A include both email and chat, and what does Plan B cost for 10 seats?",
    "Does Plan A give each user email, and what does Plan B cost for 10 seats?"]) {
    assert.ok(!seatsByPlan(q,ids).has("plan a"));
  }
  const ten=new Map([["plan a",new Set(["10"])]]);
  assert.ok(!offerSupports("Plan A and Plan B support up to 5 users at $10 per month.","month",["plan a"],ten));
  assert.ok(offerSupports("Plan A up to 5 users $120 annually; Plan A $10 monthly per user.","month",["plan a"],ten));
  for (const offer of ["Plan A for Acme costs $29 monthly.","Plan A $29 monthly; for Acme."]) {
    for (const q of ["What is the price of Plan A for Nam?","For Nam, what does Plan A cost?"]) {
      assert.ok(!offerSupports(offer,undefined,["plan a"],new Map(),[],q));
      assert.ok(offerSupports(offer,undefined,["plan a"],new Map(),[],q.replace("Nam","Acme")));
    }
  }
  const sheet="Plan A and Plan B cost $15 per month for Acme.";
  assert.ok(!offerSupports(sheet,"month",["plan a"],new Map(),[],"Plan A monthly for Nam?"));
  assert.ok(!offerSupports(sheet,"month",["plan a"],new Map(),[],"For Nam, what does Plan A cost per month?"));
  assert.ok(offerSupports(sheet,"month",ids,new Map(),[],"For Acme, compare Plan A and Plan B monthly?"));
  assert.ok(offerSupports("Plan A for Nam $29/mo; for Acme 5 seats $10/mo, 10 seats $20/mo.","month",["plan a"],ten,[],"Plan A monthly for Acme, 10 seats?"));
});

test("recognizes separate validity and customer restrictions without losing earlier quotes",()=>{
  const match=(text,query,unit=undefined,id="plan a",seats=new Map())=>
    offerSupports(text,unit,[id],seats,[],query);
  const annual="Plan A $10 per month; valid in 2025 only; $12 per month; valid in 2026 only";
  assert.ok(match(annual,"Price of Plan A in 2026?"));
  assert.ok(!match(annual,"Price of Plan A in 2027?"));
  const customer="Plan A for Nam costs $29 monthly; for Acme, $39 monthly.";
  assert.ok(match(customer,"What is the price of Plan A for Nam?"));
  assert.ok(!match(customer,"What is the price of Plan A for Lan?"));
  assert.ok(match("Plan A $10 per month; valid in 2025 only; introduced in 2024.","Plan A monthly in 2025?","month"));
  assert.ok(match("Plan A refund policy in 2026 requires approval. Plan B costs $20.","What is the Plan A refund policy in 2026?"));
  assert.ok(match("Plan 1 for Nam costs $29 monthly.","For Nam, what is the price for Plan 1?",undefined,"plan 1"));
  assert.ok(!match("Plan 1 for Nam costs $29 monthly.","For Lan, what is the price for Plan 1?",undefined,"plan 1"));
  const seats=new Map([["plan a",new Set(["5"])]]);
  assert.ok(match("Plan A 2025; $10 monthly per user; 2026; $85 yearly per user","Plan A monthly in 2025 for 5 seats?","month","plan a",seats));
  assert.ok(match("Plan A 2025; 5 seats; $10 monthly; 10 seats; $180 yearly","Plan A monthly in 2025 for 5 seats?","month","plan a",seats));
});

test("separates complete Thai words from similar prefixes",()=>{
  for (const [wanted,other] of [["ขนมปัง","ขนมปลา"],["ขนมปลา","ขนมปัง"],["ของฝาก","ฝาก"],["ของเล่น","เล่น"],["ของขวัญ","ขวัญ"]]) {
    const terms=thaiSubjects("ราคา"+wanted+"เท่าไร?");
    assert.ok([...thaiSubjects(wanted)].some(term=>terms.has(term)));
    assert.ok(![...thaiSubjects(other)].some(term=>terms.has(term)));
  }
});

test("distinguishes explicit price periods without treating dates as rates",()=>{
  const memoryPeriod=text=>memoryRate(text)?.unit;
  for (const text of ["monthly", "per month", "$20/month", "mỗi tháng", "150.000đ một tháng", "1 tháng", "150.000đ/tháng"]) assert.equal(memoryPeriod(text),"month");
  for (const text of ["annual", "annually", "yearly", "per year", "annual_fee", "ＡＮＮＵＡＬ", "per annum", "120 USD/yr", "hằng năm", "giá theo năm", "giá một năm", "1 năm"]) assert.equal(memoryPeriod(text),"year");
  for (const text of ["last year", "a month ago", "a year ago", "1 tháng 5", "một năm trước", "this month", "monthly and yearly rates"]) assert.equal(memoryPeriod(text),undefined);
  assert.equal(memoryPeriod("This year our rate is $20 per month."),"month");
});

test("distinguishes short business identifiers and drops filler-only matches",()=>{
  for (const sep of ["vs","vs.","versus","and","or"]) {
    assert.deepEqual(memoryQueryTerms("compare plan a monthly "+sep+" plan b yearly").slice(0,2),["plan a","plan b"]);
    assert.deepEqual(memoryQueryTerms("model a yearly "+sep+" Model B monthly").slice(0,2),["model a","model b"]);
  }
  const samples=["Gói 1 giá bao nhiêu?","Gói 2 giá bao nhiêu?","Series A","Series B","Plan 12"];
  for (const question of samples) {
    const terms=memoryQueryTerms(question);
    assert.deepEqual(samples.filter(s=>memoryKeywords(s).some(w=>terms.includes(w))),[question]);
  }
  assert.deepEqual(memoryQueryTerms("Gói Pro giá bao nhiêu?"),["pro"]);
  const unrelated=memoryKeywords("The Atlas mobile guide is part 4.");
  assert.equal(memoryQueryTerms("What is the callback policy for Nova?").some(w=>unrelated.includes(w)),false);
  assert.deepEqual(memoryQueryTerms("What is the tax?"),["tax"]);
  assert.deepEqual(memoryQueryTerms("How do I plan an annual meeting?"),["meeting","annual"]);
  assert.deepEqual(memoryQueryTerms("How do I plan a monthly meeting?"),["monthly","meeting"]);
  assert.deepEqual(memoryQueryTerms("How do I plan a renewal with the customer?"),["customer","renewal"]);
  assert.ok(!memoryQueryTerms("How do I plan a renewal for new customers?").includes("plan a"));
  assert.deepEqual(memoryQueryTerms("How do I plan a renewal with a customer?"),["customer","renewal"]);
  assert.deepEqual(memoryQueryTerms("How do I plan a renewal meeting?"),["renewal","meeting"]);
  for (const modifier of ["monthly in USD", "monthly with VAT", "monthly for 10 users", "yearly in GBP", "monthly for Kim", "monthly in aud"]) {
    assert.equal(memoryQueryTerms("How much is plan a "+modifier+"?")[0],"plan a");
  }
  assert.equal(memoryQueryTerms("How much is plan a monthly with tax?")[0],"plan a");
  assert.equal(memoryQueryTerms("How much is plan a monthly ")[0],"plan a");
  assert.deepEqual(memoryQueryTerms("How much is plan a monthly?"),["plan a","monthly"]);
  assert.deepEqual(memoryQueryTerms("plan a annual fee?")[0],"plan a");
  assert.deepEqual(memoryQueryTerms("How do I plan a site visit?"),["visit","site"]);
  assert.deepEqual(memoryQueryTerms("How much does plan a cost?"),["plan a"]);
  assert.deepEqual(memoryQueryTerms("Gói A của Mộc Lan giá bao nhiêu?"),["goi a","moc","lan"]);
  assert.deepEqual(memoryQueryTerms("How much is Plan A in USD?"),["plan a","usd"]);
  assert.deepEqual(memoryQueryTerms("How much is plan a in USD?"),["plan a","usd"]);
  assert.ok(memoryQueryTerms("How much does it cost?").includes("cost"));
  assert.ok(memoryQueryTerms("How much does my plan cost?").includes("cost"));
  assert.ok(memoryKeywords("SKU-1234").includes("sku 1234"));
  assert.ok(memoryQueryTerms("開會").includes("開會"));
});

test("per-device storage benefits, overlapping plans, add-on expiry and downgrade",()=>{
  assert.equal(memoryAllowance(),2e9);
  const cloud=[{plan:"cloud",until:10},{plan:"cloud",mb:25,until:8}];
  assert.deepEqual(memoryEntitlements(cloud,5),{localBytes:2e9,cloudBytes:0});
  assert.deepEqual(memoryEntitlements(cloud,5,true),{localBytes:2e9,cloudBytes:50.025e9});
  assert.equal(memoryEntitlements(cloud,10,true).cloudBytes,0);
  const grants=[{plan:"ai",until:5},{plan:"pro",until:6},{plan:"storage",mb:300,until:7}];
  assert.equal(memoryAllowance(grants,4),20.3e9);
  assert.equal(memoryAllowance(grants,6),2.3e9);
  assert.equal(memoryAllowance(grants,7),2e9);
  assert.equal(memoryAllowance([{plan:"storage",mb:-10}]),2e9);
});

test("transfer keeps page breaks and multilingual lookup works inside unspaced text",()=>{
  const entry={...twin,text:"Hợp đồng\f團隊的開會時間已確定 資料は来週公開されます"};
  assert.deepEqual(allowedMemory([entry],"twin"),[entry]);
  assert.equal(checkSource({...entry,text:"invalid\u001b"}),"invalid");
  const indexed=memoryKeywords(entry.text);
  for (const term of ["hop","dong","開會","資料"]) assert.ok(indexed.includes(term),term);
});

test("scope, input sizes and private prompt support",async()=>{
  assert.equal(checkSource({...twin,text:"😀".repeat(131073)}),"size");
  assert.equal(checkSource({...ken,text:"OTP 123456"}),"sensitive");
  assert.equal(checkSource({...twin,text:"\0"}),"invalid");
  assert.deepEqual(allowedMemory([ken,twin],"ken"),[]);
  assert.deepEqual(allowedMemory([ken,personal],"personal"),[]);
  assert.equal(withMemory("Hi",allowedMemory([{...ken,text:"a".repeat(4801)}],"ken")),"Hi");
  const desktop={kind:"loopback",desktopOwner:true};
  const prompt=(auth,own=true)=>localReferenceSend(auth,own,"private","id",[ken],()=>privateTurnText("private","id",true,"Hi"))();
  assert.match(prompt(desktop),/Orchard/);
  assert.equal(prompt(desktop,false),"Hi");
  assert.equal(prompt({...desktop,companionDevice:"phone"}),"Hi");
  assert.equal(prompt({...desktop,trust:"service"}),"Hi");
  assert.equal(prompt({kind:"session"}),"Hi");
  await withLocalReferences("private","id",[ken,personal],async()=>{
    await Promise.resolve();
    const text=privateTurnText("private","id",true,"Hi");
    assert.match(text,/Orchard/);
    assert.match(text,/numbered/);
    assert.equal(privateTurnText("private","id",false,"Hi"),"Hi");
    assert.equal(privateTurnText("private","other",true,"Hi"),"Hi");
    assert.equal(privateTurnText("else","id",true,"Hi"),"Hi");
  });
  assert.equal(privateTurnText("private","id",true,"Hi"),"Hi");
});

test("web sends source excerpts to the chosen model only and does not persist them in transcripts or backups",async t=>{
  const db=sqlite();
  t.after(()=>db.close());
  const selection={instanceId:"openai",model:"gpt-5.4-mini"};
  const app=db.start("alice",()=>{},selection);
  const send=(path,data,generate)=>app.handle(new URL("/api/"+path,"https://app.startupbot.ai"),data?"POST":"GET",data??{},generate);
  const profile=await (await send("web/twin",{version:"initial",name:"Twin",style:"",action:"profile"})).json();
  const preview={action:"preview",version:profile.version,provider:selection.instanceId,model:selection.model,sample:"Hi",localMemory:[twin]};
  let collected="";
  const reply=async (_,messages)=>{collected=messages.at(-1).text;return "Test answer";};
  assert.ok((await send("web/twin",preview,reply)).ok);
  assert.match(collected,/Bluebell/);
  collected="";
  assert.equal((await send("web/twin",{...preview,localMemory:[ken]},reply)).status,400);
  assert.equal(collected,"");
  const bot=(await (await send("bots")).json()).bots[0];
  const chat="bots/"+bot.id+"/messages";
  assert.ok((await send(chat,{sendId:"private",text:"Hi",localMemory:[ken,personal]},reply)).ok);
  assert.match(collected,/Orchard/);
  assert.match(collected,/numbered summary/);
  assert.ok((await send(chat,{sendId:"private-2",text:"Hi again",localMemory:[twin]},reply)).ok);
  assert.equal(collected,"Hi again");
  assert.ok((await send(chat,{sendId:"search",text:"/search public news",localMemory:[ken]},reply)).ok);
  assert.doesNotMatch(collected,/Orchard/);
  const permission=async()=>(await send("web/twin?references=1")).json();
  assert.deepEqual(await permission(),{allowReferences:true});
  const status=await (await send("web/twin?status=1")).json();
  assert.equal(status.paused,false);
  assert.equal(typeof status.version,"string");
  assert.deepEqual(Object.keys(status).sort(),["allowReferences","paused","version"]);
  const privacy=await app.handle(new URL("/api/config","https://app.startupbot.ai"),"PATCH",{webSettings:{includeNotes:false}});
  assert.ok(privacy.ok);
  assert.deepEqual(await permission(),{allowReferences:false});
  assert.ok((await send("web/twin",preview,reply)).ok);
  assert.equal(collected,"Hi");
  assert.ok((await send(chat,{sendId:"no-recall",text:"Private",localMemory:[ken]},reply)).ok);
  assert.equal(collected,"Private");
  assert.doesNotMatch(JSON.stringify(db.read()),/Orchard|Bluebell|numbered summary/);
});
