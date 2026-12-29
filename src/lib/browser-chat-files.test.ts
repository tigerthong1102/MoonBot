import {expect,it} from "vitest";
import {memoryPassages} from "./local-memory";
import {byteSize, lastPriceHeading, lastSheetCurrency, memoryKeywords, memoryRate, offerSupports, pricePassage, requestedCurrencies, seatsByPlan} from "../../shared/account-memory";
import {readChatFiles, readMemoryText} from "./browser-chat-files";

it("keeps filenames, UTF-8 content and document order",async()=>{
  expect(await readChatFiles([new File(["Đơn hàng"],"A.txt"),new File(["1,2"],"B.csv")],0))
    .toEqual(["A.txt\nĐơn hàng","B.csv\n1,2"]);
});
it("rejects an unreadable or oversized batch without truncating it",async()=>{
  const text=new File(["Hello"],"sample.txt");
  await expect(readChatFiles([text],524287)).rejects.toThrow();
  for(const file of [new File(["a\0b"],"binary.txt"),new File(["  "],"blank.txt"),new File(["abc"],"a.exe")])
    await expect(readChatFiles([text,file],0)).rejects.toThrow();
});

it("decodes UTF-16 spreadsheet exports and preserves numeric strings",async()=>{
  const bytes=new Uint16Array([0xfeff,...Array.from("Mã\tTổng\r\n001\t700",c=>c.charCodeAt(0))]);
  const file=new File([bytes],"sales.tsv");
  expect(await readChatFiles([file],0)).toEqual(["sales.tsv\nMã\tTổng\r\n001\t700"]);
});

it("cancels before reading and counts UTF-8 bytes across the batch",async()=>{
  const file=new File(["đ"],"a.csv");
  const controller=new AbortController();
  controller.abort();
  await expect(readChatFiles([file],0,undefined,controller.signal)).rejects.toThrow();
  expect(await readChatFiles([file],524280)).toEqual(["a.csv\nđ"]);
  await expect(readChatFiles([file,file],524273)).rejects.toThrow("length");
});

it("counts only the extracted UTF-8 content for a memory source",async()=>{
  const text="đ".repeat(262144);
  await expect(readMemoryText(new File([text],"Hướng dẫn.txt"))).resolves.toEqual(text);
  await expect(readMemoryText(new File([text,"a"],"SKILL.md"))).rejects.toThrow("length");
});

it("indexes entire multibyte passages within the provider budget without changing the export",()=>{
  const text="甲".repeat(650)+"團隊的開會時間為九點"+"🌐".repeat(600)+"\ufeffNgày hẹn ".repeat(200);
  const parts=memoryPassages(new TextEncoder().encode(text));
  expect(parts.join("")).toBe(text);
  expect(parts.every(part=>byteSize(part)<=1200)).toBe(true);
  expect(parts.find(part=>memoryKeywords(part).includes("開會"))).toContain("開會時間為九點");
});

it("keeps the price heading on a late row without repeating unrelated rows or changing exports",()=>{
  const sheet="Monthly prices:\n"+Array.from({length:160},(_,i)=>"Plan "+(i+1)+" $"+(10+i)+"\n").join("");
  const pages=memoryPassages(new TextEncoder().encode(sheet));
  expect(pages.join("")).toBe(sheet);
  const label=["plan 150"];
  const text=pricePassage(pages[1],lastPriceHeading(pages[0]),label);
  expect(text).toBe("Monthly prices:\nPlan 150 $159");
  expect(memoryRate(text,"month")?.unit).toBe("month");
  expect(offerSupports(text,"month",label,new Map())).toBe(true);
  expect(offerSupports(text,"year",label,new Map())).toBe(false);
  const usd="Prices in USD:\n";
  const priced=memoryPassages(new TextEncoder().encode(usd+sheet));
  const header=lastPriceHeading(priced[0]);
  expect(header).toBe(usd+"Monthly prices:");
  const first=pricePassage(priced[0],undefined,["plan 1"]);
  const late=pricePassage(priced[1],header,label);
  expect(first).toBe(usd+"Monthly prices:\nPlan 1 $10");
  expect(late).toBe(usd+"Monthly prices:\nPlan 150 $159");
  expect(offerSupports(late,"month",label,new Map(),["usd"])).toBe(true);
  expect(offerSupports(late,"month",label,new Map(),["eur"])).toBe(false);
  const newer="Prices in EUR:\nAnnual prices:\nPlan 150 $199";
  expect(pricePassage(newer,header,label)).toBe(newer);
  expect(lastPriceHeading(usd+"Monthly prices:\nPlan 1 $10\n"+newer)).toBe("Prices in EUR:\nAnnual prices:");
  for (const declaration of ["Currency: EUR","All prices are in EUR.","Prices in EUR"]) {
    const updated=declaration+"\nAnnual prices:\nPlan 150 $199";
    expect(pricePassage("Plan 149 $158\n"+updated,header,label)).toBe(updated);
    expect(lastPriceHeading(usd+sheet+updated)).toBe(declaration+"\nAnnual prices:");
    expect(offerSupports(usd+"Monthly prices:\nPlan 1 $10\n"+updated,"year",label,new Map(),["eur"])).toBe(true);
    expect(offerSupports(usd+"Monthly prices:\nPlan 1 $10\n"+updated,"year",label,new Map(),["usd"])).toBe(false);
  }
  const byRow=usd+Array.from({length:260},(_,i)=>(i===90 ? "Currency=EUR\n" : "")+"Plan "+(i+1)+" $"+(i+10)+" monthly\n").join("");
  const rowPages=memoryPassages(new TextEncoder().encode(byRow));
  for (const n of [90,91,250]) {
    const page=rowPages.find(p=>p.includes("Plan "+n+" "))!;
    const declaration=n===90 ? usd : "Currency=EUR\n";
    const excerpt=pricePassage(page,undefined,["plan "+n],"",rowPages.slice(0,rowPages.indexOf(page)).join("").includes("Currency=EUR") ? "Currency=EUR" : usd.trim());
    expect(excerpt).toBe(declaration+"Plan "+n+" $"+(n+9)+" monthly");
  }
  for (const [restriction,yes,no] of [
    ["For Acme only","for Acme","for Beta"],
    ["Valid in 2026","in 2026","in 2025"],
    ["Up to 5 seats","for 5 seats","for 7 seats"],
  ]) {
    const intro=usd+restriction+"\n";
    const firstPage=intro+"Plan 1 $10 monthly\nPlan 2 $15 monthly\n";
    for (const n of [1,150]) {
      const id=["plan "+n];
      const fragment=n===1 ? firstPage : "Plan 150 $159 monthly";
      const excerpt=pricePassage(fragment,n===1 ? undefined : lastPriceHeading(firstPage),id);
      expect(excerpt).toBe(intro+"Plan "+n+" $"+(n+9)+" monthly");
      const valid=(suffix:string)=>{
        const q="Plan "+n+" monthly "+suffix+"?";
        return offerSupports(excerpt,"month",id,seatsByPlan(q,id),["usd"],q);
      };
      expect(valid(yes)).toBe(true);
      expect(valid(no)).toBe(false);
    }
  }
  const customerSheet=usd+"For Acme only\nMonthly prices:\nPlan A $10\nYearly prices:\nPrices in EUR:\nFor Beta only\nPlan B $99";
  const reset="Currency: USD\nMonthly prices:\nFor Acme only\nPlan A $10\nCurrency: EUR\nFor Beta only\nPlan B $20";
  const unheaded="Plan A $10 monthly\nbilled in EUR\nPlan B $20 monthly\nYearly prices:\n";
  expect(pricePassage(unheaded,undefined,["plan b"])).toBe("Plan B $20 monthly");
  expect(pricePassage(unheaded,undefined,["plan a"])).toBe("Plan A $10 monthly\nbilled in EUR");
  const eligible="For Acme only\n"+unheaded;
  const firstRow=pricePassage(eligible,undefined,["plan a"]);
  expect(firstRow).toBe("For Acme only\nPlan A $10 monthly\nbilled in EUR");
  expect(offerSupports(firstRow,"month",["plan a"],new Map(),["eur"],"Plan A monthly in EUR for Acme?")).toBe(true);
  expect(offerSupports(firstRow,"month",["plan a"],new Map(),["eur"],"Plan A monthly in EUR for Beta?")).toBe(false);
  expect(pricePassage(eligible,undefined,["plan b"])).toBe("Plan B $20 monthly");
  expect(pricePassage(reset,undefined,["plan b"])).not.toContain("Acme");
  const yearSheet="Monthly prices:\nAll prices valid in 2025 only\nCurrency: USD\nPlan A $10\nCurrency: EUR\nPlan B $20";
  for (const [body,unit,yes,no] of [
    [reset,"month","Plan B monthly for Beta?","Plan B monthly for Acme?"],
    [customerSheet,"year","Plan B yearly for Beta?","Plan B yearly for Acme?"],
    [yearSheet,"month","Plan B monthly in 2025?","Plan B monthly in 2026?"],
  ] as const) {
    const plan=["plan b"];
    for (const excerpt of [body,pricePassage(body,undefined,plan)]) {
      expect(offerSupports(excerpt,unit,plan,new Map(),[],yes)).toBe(true);
      expect(offerSupports(excerpt,unit,plan,new Map(),[],no)).toBe(false);
    }
  }
  const introTerms=usd+"Between 5 and 10 seats\nAll prices exclude VAT.\n";
  const firstOffer="Plan A $10 monthly";
  const limited=pricePassage(introTerms+firstOffer,undefined,["plan a"]);
  expect(limited).toBe(introTerms+firstOffer);
  expect(pricePassage(firstOffer,lastPriceHeading(introTerms+firstOffer),["plan a"])).toBe(limited);
  for (const seats of [4,5,7,10,12]) {
    const q="Plan A monthly for "+seats+" seats?";
    expect(offerSupports(limited,"month",["plan a"],seatsByPlan(q,["plan a"]),[],q)).toBe(seats>=5 && seats<=10);
  }
  const scope=usd+"For Acme only\n";
  const terms="Invoices are delivered electronically to the subscription owner.\n".repeat(21);
  const rule=scope+"Monthly prices:\n";
  const early=rule+"Plan A $10 monthly";
  const next="Prices in EUR:\nFor Beta only\nYearly prices:\nPlan B $99";
  expect(pricePassage(early+"\n"+next,undefined,["plan b"])).toBe(next);
  const annualHeader=lastPriceHeading(early+"\nYearly prices:\nPlan B $20");
  expect(pricePassage(early,undefined,["plan a"])).toBe(early);
  expect(annualHeader).toBe(scope+"Yearly prices:");
  for (const [body,unit] of [[early,"month"],[pricePassage("Plan A $99",annualHeader,["plan a"]),"year"]] as const) {
    const check=(name:string)=>offerSupports(body,unit,["plan a"],new Map(),["usd"],"Plan A for "+name+"?");
    expect(check("Beta")).toBe(false);
    expect(check("Acme")).toBe(true);
  }
  expect(lastPriceHeading("billed in EUR\nPlan 61 $10 monthly","",undefined,undefined,false)).toBeUndefined();
  expect(lastPriceHeading("Prices in EUR:\nPlan 61 $10 monthly","",undefined,undefined,false)).toBe("Prices in EUR:");
  expect(pricePassage("Plan A $10 monthly",lastPriceHeading(scope+terms),["plan a"])).toBe(scope+"Plan A $10 monthly");
  const left="Plan 59 $10 monthly\nPlan 60 $10 monthly\n";
  const right="billed in EUR\nPlan 61 $10 monthly";
  expect(pricePassage(left,undefined,["plan 59","plan 60"],right)).toBe(left+"billed in EUR");
  expect(pricePassage(left,undefined,["plan 60"],right)).toBe("Plan 60 $10 monthly\nbilled in EUR");
  expect(pricePassage(right,undefined,["plan 61"],"",undefined,false)).toBe("Plan 61 $10 monthly");
  expect(pricePassage(left+"billed ",undefined,["plan 60"],"in EUR\nPlan 61 $10 monthly")).toBe("Plan 60 $10 monthly\nbilled in EUR");
  const section="Prices in USD:\nFor Acme only\nMonthly prices:\n";
  const charges="Monthly prices:\nCurrency: USD\nSetup fee: $49.\nNo refunds.\nPlan A $10";
  expect(pricePassage(charges,undefined,["plan a"])).toBe(charges);
  const discounts=Array.from({length:50},(_,i)=>"Region "+i+" discount available.").join("\n");
  const rates=usd+discounts+"\nPlan A $10 monthly\nPlan B $20 monthly";
  expect(pricePassage(rates,undefined,["plan a"])).toBe(usd+"Plan A $10 monthly");
  expect(pricePassage("Plan B $20 monthly",lastPriceHeading(rates),["plan b"])).toBe(usd+"Plan B $20 monthly");
  const conditions="Setup fee: $49 before discount.\nNo refunds on discount purchases.\n";
  const policyIntro=usd+conditions+discounts+"\n";
  expect(pricePassage(policyIntro+"Plan A $10 monthly",undefined,["plan a"])).toBe(usd+conditions+"Plan A $10 monthly");
  const monetary=discounts.replaceAll(" available.",": $5 off.");
  expect(pricePassage(usd+monetary+"\nPlan A $10 monthly\nPlan B $20 monthly",undefined,["plan b"])).toBe(usd+"Plan B $20 monthly");
  expect(pricePassage(usd+conditions+monetary+"\nPlan A $10 monthly",undefined,["plan a"])).toBe(usd+conditions+"Plan A $10 monthly");
  const endOfPage=section+"Plan A $10\nYearly prices:\n";
  const onNextPage="billed in EUR\nFor Beta only\nPlan B $99";
  const annual=lastPriceHeading(endOfPage,onNextPage);
  expect(annual).toBe("Yearly prices:\nbilled in EUR\nFor Beta only");
  const pricedB=pricePassage(onNextPage,annual,["plan b"],"","billed in EUR",false);
  expect(offerSupports(pricedB,"year",["plan b"],new Map(),["eur"],"Plan B yearly in EUR for Acme?")).toBe(false);
  expect(offerSupports(pricedB,"year",["plan b"],new Map(),["eur"],"Plan B yearly in EUR for Beta?")).toBe(true);
  for (const count of [93,94,95,96]) {
    const body=section+Array.from({length:count},(_,i)=>"Plan "+(i+1)+" $"+(i+10)+"\n").join("")+next+"\nPlan C $119\n";
    const chunks=memoryPassages(new TextEncoder().encode(body));
    let heading:string|undefined, currency:string|undefined;
    for (const [index,part] of chunks.entries()) {
      const lookahead=chunks.slice(index+1,index+3).join("");
      if (part.includes("Plan B")) {
        const quote=pricePassage(part,heading,["plan b"],lookahead,currency,!index);
        expect(quote).toBe(next);
        expect(offerSupports(quote,"year",["plan b"],new Map(),["eur"],"Plan B yearly in EUR for Acme?")).toBe(false);
      }
      heading=lastPriceHeading(part,lookahead,currency,heading,!index) ?? heading;
      currency=lastSheetCurrency(part,!index,lookahead) ?? currency;
    }
  }
  const following="for Acme only\nPlan 151 $160";
  const carried=pricePassage("Plan 150 $159\n","Monthly prices:",label,following);
  expect(carried).toBe("Monthly prices:\nPlan 150 $159\nfor Acme only");
  expect(offerSupports(carried,"month",label,new Map(),[],"Plan 150 monthly for Beta?")).toBe(false);
  expect(offerSupports(carried,"month",label,new Map(),[],"Plan 150 monthly for Acme?")).toBe(true);
  expect(pricePassage("Plan 150 $159\n","Monthly prices:",label,"x".repeat(1200))).toBe("");
  expect(lastPriceHeading("Monthly prices:\nPlan 1 $10\nAnnual prices:\nPlan 2 $20")).toBe("Annual prices:");
  const restricted=pricePassage("Plan A $10\nfor Acme only\nPlan B $20","Monthly prices:",["plan a"]);
  expect(offerSupports(restricted,"month",["plan a"],new Map(),[],"Plan A monthly for Beta?")).toBe(false);
});

it("retains restrictions and multiline amounts on the first and later pages",()=>{
  const title="Monthly prices:\nfor Acme Inc only\n";
  const sheet=title+Array.from({length:220},(_,i)=>"Plan "+(i+1)+"\n$"+(10+i)+"\n").join("");
  const pages=memoryPassages(new TextEncoder().encode(sheet));
  for (const n of [1,150,220]) {
    const i=pages.findIndex(p=>p.includes("Plan "+n+"\n"));
    const label=["plan "+n];
    const excerpt=pricePassage(pages[i],i ? lastPriceHeading(pages[0]) : undefined,label,pages.slice(i+1,i+3).join(""));
    expect(excerpt).toBe(title+"Plan "+n+"\n$"+(n+9));
    const valid=(client:string)=>offerSupports(excerpt,"month",label,new Map(),[],"Plan "+n+" monthly for "+client+"?");
    expect(valid("Beta")).toBe(false);
    expect(valid("Acme Inc")).toBe(true);
  }
  expect(lastPriceHeading("Monthly prices:\n","for Acme Inc only\nPlan A $10")).toBe(title.trim());
  const intro="Monthly prices:\n2026 only\n10-20 seats\nCurrency: USD\n";
  const quote=pricePassage(intro+"Plan A\n","",["plan a"],"$10\nPlan B $14");
  expect(quote).toBe(intro+"Plan A\n$10");
  const supports=(q:string)=>offerSupports(quote,"month",["plan a"],seatsByPlan(q,["plan a"]),requestedCurrencies(q),q);
  for (const terms of ["in USD","in 2026","for 15 users"]) expect(supports("Plan A monthly "+terms+"?")).toBe(true);
  for (const terms of ["in EUR","in 2025","for 25 users"]) expect(supports("Plan A monthly "+terms+"?")).toBe(false);
});
