import {createRequire} from "node:module";

import {it,expect} from "vitest";
import {exportPdf} from "../../apps/ai-pilot/zalo-pdf.js";
import {exportXml} from "../../apps/ai-pilot/zalo-xml.js";
import {zaloReportCommand,zaloFinanceCommand} from "../../shared/zalo-command.mjs";
import {emptyTotals} from "../../apps/ai-pilot/zalo-finance.mjs";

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
  expect(xml).not.toMatch(/private|Đường Riêng|do-not-share/);
});
it("embeds searchable Vietnamese glyphs and creates a paginated PDF",async()=>{
  const pdf=load("pdf-lib");
  const {sampleGlyph}=await import("./zalo-print-fixture.mjs");
  const orders=Array.from({length:18},(_,i)=>({...order,id:"DH"+(i+1)}));
  const bytes=await exportPdf(pdf,{...data,accounts:[{...account,orders}]},sampleGlyph);
  const doc=await pdf.PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBeGreaterThan(1);
  expect(doc.getTitle()).toBe("StartupBot · Tháng 12/2025");
},90000);
