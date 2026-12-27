import {createRequire} from "node:module";

import {it,expect} from "vitest";
import {exportPdf} from "../../apps/ai-pilot/zalo-pdf.js";
import {exportXml} from "../../apps/ai-pilot/zalo-xml.js";
import {zaloReportCommand,zaloFinanceCommand} from "../../shared/zalo-command.mjs";
import * as X from "xlsx";
import {exportLedger,exportPrices} from "../../apps/ai-pilot/zalo-books.js";
import {reportText} from "../../apps/ai-pilot/zalo-share-ui.js";
import {emptyTotals,financeText} from "../../apps/ai-pilot/zalo-finance.mjs";

const load=createRequire(import.meta.url);
const totals={...emptyTotals(),finished:1,gross:115000,goods:100000,fees:15000,unsettled:75000,received:40000,net:40000};
const order={id:"DH001",time:"15:00 20/12/2025",phase:"done",settled:40000,total:115000,due:75000,fee:15000,
  address:"Đường Riêng",sender:"do-not-share",items:[{name:"Cơm <chiên> & trà",count:2,price:50000,unit:"suất"}]};
const account={slot:"main",name:"Bếp & Kho",book:"aaaaaaaa-private",closed:[],summary:totals,orders:[order]};
const data={accounts:[account],totals,period:"2025-12",label:"Tháng 12/2025",asOf:"31/12/2025"};

it("distinguishes report downloads from instructions to send to someone else",()=>{
  const now=Date.parse("2026-01-10T00:00:00+07:00");
  for(const format of ["PDF","XML","XLM"]){
    const ext=format==="PDF"?"pdf":"xml";
    expect(zaloReportCommand("Xuất sổ Zalo ra "+format)).toBe(ext);
    expect(zaloFinanceCommand("Ken, xuất sổ Zalo tháng 12/2025 ra "+format,now)).toEqual({period:"2025-12",format:ext});
    expect(zaloFinanceCommand("Gửi doanh thu tháng này ra "+format+" cho bếp",now)).toBeUndefined();
    expect(zaloReportCommand("Chuyển tiếp sổ Zalo ra "+format)).toBeUndefined();
  }
});
it("escapes XML values, preserves exact VND and omits customer identity, address and raw ledger identifiers",()=>{
  const xml=new TextDecoder().decode(exportXml(data));
  expect(xml).toContain("Cơm &lt;chiên&gt; &amp; trà");
  expect(xml).toContain("Bếp &amp; Kho");
  expect(xml).toContain("<goods>100000</goods>");
  expect(xml).toContain("<due>75000</due>");
  expect(xml).toMatch(/<ledger version="1"[^>]*>[\s\S]*<\/ledger>$/);
  expect(xml).not.toMatch(/private|Đường Riêng|do-not-share|startupbot/i);
});
it("embeds searchable Vietnamese glyphs and creates a paginated PDF",async()=>{
  const pdf=load("pdf-lib");
  const {sampleGlyph}=await import("./zalo-print-fixture.mjs");
  const orders=Array.from({length:18},(_,i)=>({...order,id:"DH"+(i+1)}));
  const bytes=await exportPdf(pdf,{...data,accounts:[{...account,orders}]},sampleGlyph);
  const doc=await pdf.PDFDocument.load(bytes,{updateMetadata:false});
  expect(doc.getPageCount()).toBeGreaterThan(1);
  expect(doc.getTitle()).toBe("Tháng 12/2025");
  expect(doc.getCreator()).toBeUndefined();
  expect(doc.getProducer()).toBeUndefined();
},90000);

it.each(["vi","en"])("leaves the vendor out of reports, file properties and shared text (%s)",language=>{
  const report={...data,language};
  const decode=bytes=>new TextDecoder().decode(bytes);
  for(const value of [financeText(report),reportText(report),decode(exportLedger(X,report,"txt")),decode(exportXml(report))]){
    expect(value).not.toMatch(/startupbot|giờ việt nam/i);
  }
  const textInArchive=bytes=>X.CFB.read(new Uint8Array(bytes),{type:"array"}).FileIndex
    .filter(f=>f.name.endsWith(".xml")).map(f=>decode(f.content)).join("\n");
  for(const ext of ["docx","xlsx"]){
    const text=textInArchive(exportLedger(X,report,ext));
    expect(text).toContain("Bếp &amp; Kho");
    expect(text).not.toMatch(/startupbot/i);
  }
  const prices=textInArchive(exportPrices(X,{},language));
  expect(prices).not.toMatch(/startupbot|cơm chiên|fried rice|xoài cát|mango/i);
  expect(prices).toContain(language==="vi"?"Đơn giá":"Unit price");
});
it("preserves the seller’s own wording, including a matching brand name",()=>{
  const report={...data,accounts:[{...account,name:"StartupBot Design"}]};
  expect(new TextDecoder().decode(exportLedger(X,report,"txt"))).toContain("StartupBot Design");
  expect(new TextDecoder().decode(exportXml(report))).toContain("<name>StartupBot Design</name>");
});
