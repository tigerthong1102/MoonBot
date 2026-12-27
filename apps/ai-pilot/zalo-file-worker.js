self.onmessage=async({data})=>{
  try {
    if(data.kind==="pdf") {
      importScripts("./pdf-engine.js");
      const {exportPdf}=await import("./zalo-pdf.js");
      const bytes=await exportPdf(self.PDFLib,data.ledger);
      self.postMessage({bytes},[bytes.buffer]);
    } else if(data.kind==="xml") {
      const {exportXml}=await import("./zalo-xml.js");
      const bytes=exportXml(data.ledger);
      self.postMessage({bytes},[bytes.buffer]);
    } else {
      importScripts("./sheet-reader.js");
      const {readPriceList,exportLedger,exportPrices}=await import("./zalo-books.js");
      if (data.kind==="read") self.postMessage({products:readPriceList(self.XLSX,data.bytes,data.existing)});
      else {
        const bytes=data.kind==="prices"?exportPrices(self.XLSX,data.shop,data.language):exportLedger(self.XLSX,data.ledger,data.kind);
        self.postMessage({bytes});
      }
    }
  } catch(e) {self.postMessage({error:e.message==="narrow_period"?"narrow_period":true});}
};
