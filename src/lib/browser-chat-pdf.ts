import { openSourcePdf } from "@/components/knowledge/pdf-text";
import type { ReadProgress } from "./browser-chat-files";
export type ScanPage=(canvas:HTMLCanvasElement,page:number)=>Promise<void>;

export async function readPdf(file:File, report:ReadProgress, signal:AbortSignal, attach?:ScanPage) {
  const task=openSourcePdf(await file.arrayBuffer());

  const stop=()=>{void task.destroy().catch(()=>{});};
  signal.addEventListener("abort",stop,{once:true});
  try {
    signal.throwIfAborted();
    const pdf=await task.promise;
    if(pdf.numPages>500)throw Error("pages");
    let output="";
    for(let i=1;i<=pdf.numPages;i++){
      signal.throwIfAborted();
      report(file.name,i,pdf.numPages,false);
      const page=await pdf.getPage(i);
      try {
        const content=await page.getTextContent();
        let text=content.items.map(item=>"str" in item ? item.str+(item.hasEOL?"\n":" "):"").join("").trim();
        // A scan can have a selectable page number or header but no body text.
        let scan=!text;
        if(!scan && text.length<150) {
          const {OPS}=await import("pdfjs-dist/legacy/build/pdf.mjs");
          const ops=await page.getOperatorList();
          scan=ops.fnArray.some(op=>op===OPS.paintImageXObject || op===OPS.paintInlineImageXObject);
        }
        let label="Page "+i;
        if(scan){
          report(file.name,i,pdf.numPages,true);
          const base=page.getViewport({scale:1});
          const viewport=page.getViewport({scale:Math.min(4,1800/Math.max(base.width,base.height))});
          const canvas=document.createElement("canvas");
          canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
          try {
            await page.render({canvas,viewport,background:"white"}).promise;
            if(!attach)throw Error("images");
            await attach(canvas,i);
            label+=" · scan attached for OCR";
          }finally{canvas.width=canvas.height=0;}
        }
        output+="["+label+"]\n"+text+"\n";
        if(output.length>524288)throw Error("length");
      }finally{page.cleanup();}
    }
    return output;
  }finally{
    signal.removeEventListener("abort",stop);

    await task.destroy().catch(()=>{});
  }
}
