import { BlobReader, ZipReader, TextWriter } from "@zip.js/zip.js/index-native.js";
import { assertOfficeZipInflates, WORKBOOK_EXPANDED_MAX_BYTES } from "./office-limits";

export async function readPresentation(file:File,signal:AbortSignal) {
  await assertOfficeZipInflates(new Uint8Array(await file.arrayBuffer()),WORKBOOK_EXPANDED_MAX_BYTES);
  const zip=new ZipReader(new BlobReader(file),{useWebWorkers:false,useCompressionStream:true});
  try {
    const entries=await zip.getEntries();
    async function xml(path:string) {
      signal.throwIfAborted();
      const entry=entries.find(e=>e.filename===path);
      if(!entry || entry.directory || entry.encrypted || entry.uncompressedSize>12000000)throw Error("format");
      const data=await entry.getData(new TextWriter(),{signal});
      if(/<!DOCTYPE/i.test(data))throw Error("format");
      const doc=new DOMParser().parseFromString(data,"application/xml");
      if(doc.querySelector("parsererror"))throw Error("format");
      return doc;
    }
    const paragraphs=(doc:Document,odt=false)=>Array.from(doc.getElementsByTagName("*"))
      .filter(node=>node.localName==="p" || (odt && node.localName==="h"))
      .map(p=>p.textContent?.trim()).filter(Boolean).join("\n");
    if (/\.odt$/i.test(file.name)) {
      const doc = await xml("content.xml");
      const ns = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
      // These empty ODF elements contribute real separators. Limit total
      // expansion before allocating spaces, including across paragraphs.
      let remaining = 524288;
      for (const node of Array.from(doc.getElementsByTagNameNS(ns, "*"))) {
        if (node.localName === "s") {
          const count = Number(node.getAttributeNS(ns, "c") ?? "1");
          if (!Number.isSafeInteger(count) || count < 1 || count > remaining) throw Error("length");
          remaining -= count;
          node.replaceWith(" ".repeat(count));
        } else if (node.localName === "tab") node.replaceWith("\t");
        else if (node.localName === "line-break") node.replaceWith("\n");
      }
      return paragraphs(doc, true);
    }
    const order=await xml("ppt/presentation.xml");
    const rels=await xml("ppt/_rels/presentation.xml.rels");
    const paths=new Map(Array.from(rels.getElementsByTagNameNS("*","Relationship"),el=>[el.getAttribute("Id"),el.getAttribute("Target")]));
    let text="",number=0;
    for(const slide of Array.from(order.getElementsByTagNameNS("*","sldId"))){
      const path=paths.get(slide.getAttribute("r:id"))?.replace(/^\/ppt\//,"");
      if(!path || !/^slides\/slide\d+\.xml$/.test(path))throw Error("slide");
      const doc=await xml("ppt/"+path);
      number++;
      if(doc.documentElement.getAttribute("show")==="0")continue;
      const body=paragraphs(doc);
      if(!body)throw Error("slide");
      text+="[Slide "+number+"]\n"+body+"\n";
      if(text.length>524288)throw Error("length");
    }
    return text;
  } finally {await zip.close();}
}
