import {expect,it,afterEach,vi} from "vitest";
import * as X from "xlsx";
import {orderReceipt} from "../../apps/ai-pilot/zalo-files-ui.js";
import {exportLedger,readPriceList,exportPrices} from "../../apps/ai-pilot/zalo-books.js";
import {exportXml} from "../../apps/ai-pilot/zalo-xml.js";
import {example,present} from "../../apps/ai-pilot/zalo-layout.js";
import {catalogUnit,unitLabel} from "../../apps/ai-pilot/zalo-language.js";

afterEach(()=>vi.unstubAllGlobals());
const item={name:"Chicken rice",unit:"suất",price:50000,count:2};
const receipt=lang=>{
  vi.stubGlobal("document",{documentElement:{lang}});
  return orderReceipt({slot:"self",name:"Cloud Kitchen",seller:{kind:"household",name:"Cloud Kitchen",address:"Hanoi"}},{phase:"done",id:"DH023",fee:15000,total:115000,paid:35000,settled:5000,items:[item]});
};
const text=bytes=>new TextDecoder().decode(bytes);
it("keeps the printed document language across workers, even if another view is Vietnamese",()=>{
  const doc=receipt("en"),vn=receipt("vi");
  const txt=text(exportLedger(X,doc,"txt"));
  expect(txt).toContain("SALES SLIP");
  expect(txt).toContain("Balance due · 75,000");
  expect(txt).toContain("One hundred fifteen thousand dong");
  expect(txt).not.toMatch(/[ạ-ỹĐđơư]/u);
  expect(text(exportLedger(X,vn,"txt"))).toContain("Còn phải thu · 75.000");
  const book=X.read(exportLedger(X,doc,"xlsx"),{type:"array"});
  expect(book.SheetNames).toEqual(["Slip"]);
  const values=X.utils.sheet_to_json(book.Sheets.Slip,{header:1}).flat();
  expect(values).toEqual(expect.arrayContaining(["Balance due",75000,115000,"portion"]));
  expect(values.join(" ")).not.toMatch(/[ạ-ỹĐđơư]/u);
  const xml=text(exportXml(doc));
  expect(xml).toContain("<unit>portion</unit>");
  expect(xml).toContain("<due>75000</due>");
  const word=X.CFB.read(exportLedger(X,doc,"docx"),{type:"array"});
  expect(text(X.CFB.find(word,"/word/document.xml").content)).toContain("Balance due");
  expect(text(X.CFB.find(word,"/word/document.xml").content)).not.toMatch(/[ạ-ỹĐđơư]/u);
  const custom=present(doc,{body:example(true,"en")},null,()=>[]);
  expect(custom.design.rows.flat()).toContain("75,000 ₫");
  expect(item.unit).toBe("suất");
});
it("round-trips the English sample and every displayed unit to the same catalog key",()=>{
  const sample=readPriceList(X,exportPrices(X,null,"en"));
  expect(sample[0]).toEqual({name:"Fried rice",limit:100,price:50000,unit:"suất"});
  receipt("en");
  for(const key of ["áo","bộ","bó","bịch","cái","cây","chai","chiếc","chậu","cốc","cuốn","đôi","gói","hộp","hũ","kg","lần","lọ","lốc","ly","lít","m","ổ","phần","quyển","sợi","suất","tem","thùng","túi","tấm","tờ","vé"])
    for(const count of [1,2])expect(catalogUnit(unitLabel(key,count))).toBe(key);
});
