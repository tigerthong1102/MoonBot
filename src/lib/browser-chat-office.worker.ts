import mammoth from "mammoth";
import { read, utils, type CellObject } from "xlsx";
import { assertOfficeZipInflates, WORKBOOK_EXPANDED_MAX_BYTES } from "./office-limits";

// Read stored values and formulas only. Never recalculate formulas, execute
// macros, follow external links, or enumerate the empty rectangle of a sparse sheet.
function spreadsheet(bytes:Uint8Array) {
  const book=read(bytes,{type:"array",cellFormula:true,cellStyles:true,cellHTML:false,bookVBA:false,cellText:true});
  let text="";
  for(const [i,name] of book.SheetNames.entries()){
    if(book.Workbook?.Sheets?.[i]?.Hidden) continue;
    const sheet=book.Sheets[name];
    if(!sheet) continue;
    let row=-1,body="";
    for(const addr of Object.keys(sheet)) {
      if(!/^[A-Z]+[0-9]+$/.test(addr))continue;
      const {r,c}=utils.decode_cell(addr);
      if(sheet["!rows"]?.[r]?.hidden || sheet["!cols"]?.[c]?.hidden)continue;
      const cell=sheet[addr] as CellObject;
      const value=cell.w??utils.format_cell(cell);
      if(!cell.f && !value && typeof cell.v!=="number")continue;
      const raw=typeof cell.v==="number" && String(cell.v)!==value ? " [raw "+cell.v+"]" : "";
      const shown=JSON.stringify(value)+raw;
      body+=(r===row?"\t":"\n")+addr+":"+shown+(cell.f?" ="+cell.f:"");
      row=r;
      if(text.length+body.length>524288)throw Error("length");
    }
    if(body) text+="[Sheet "+JSON.stringify(name)+"]"+body+"\n";
  }
  return text;
}

self.onmessage=async ({data:file}:MessageEvent<File>)=>{
  try{
    const arrayBuffer=await file.arrayBuffer();
    const bytes=new Uint8Array(arrayBuffer);
    const zip=bytes[0]===0x50 && bytes[1]===0x4b;
    if(zip)await assertOfficeZipInflates(bytes,WORKBOOK_EXPANDED_MAX_BYTES);
    else if(!/\.xls$/i.test(file.name)||bytes[0]!==0xd0||bytes[1]!==0xcf)throw Error("format");
    const value=/\.docx$/i.test(file.name)?(await mammoth.extractRawText({arrayBuffer})).value:spreadsheet(bytes);
    if(value.length>524288)throw Error("length");
    self.postMessage({value});
  }catch(e){
    self.postMessage({error:e instanceof Error && e.message==="length"?"length":"format"});
  }
};
