// All binaries and language packs come from this build. A scan never goes to an
// OCR service. Load these assets only on the first page that needs recognition.
import type { Worker as Reader } from "tesseract.js";
import Tesseract from "tesseract.js/dist/tesseract.esm.min.js";
const {createWorker,OEM}=Tesseract;
import workerPath from "tesseract.js/dist/worker.min.js?url";
import corePath from "tesseract.js-core/tesseract-core-lstm.wasm.js?url";
import english from "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url";
import vietnamese from "@tesseract.js-data/vie/4.0.0_best_int/vie.traineddata.gz?url";

export function localReader(signal:AbortSignal) {
  let worker:Reader|undefined;
  let closed=false;
  const close=()=>{
    closed=true;
    void worker?.terminate();
    worker=undefined;
  };
  async function recognize(image: HTMLCanvasElement|string) {
    if(!worker) {
      const directory=(path:string)=>new URL(".",new URL(path,location.href)).href;
      const langPath=directory(english);
      if (langPath!==directory(vietnamese) || new URL(langPath).origin!==location.origin) throw Error("OCR");
      signal.throwIfAborted();
      const engine=await createWorker("eng+vie",OEM.LSTM_ONLY,{
        workerPath,corePath,langPath,workerBlobURL:false,cacheMethod:"none",errorHandler:()=>{},
      });
      if(closed || signal.aborted){await engine.terminate();throw Error("cancel");}
      worker=engine;
    }
    const {data}=await worker.recognize(image);
    return {text:data.text.trim(),confidence:data.confidence};
  }
  return {
    async read(image:HTMLCanvasElement|string) {
      signal.throwIfAborted();
      let timer=0;
      let abort:()=>void=()=>{};
      try {
        return await Promise.race([
          recognize(image),
          new Promise<never>((_,reject)=>{
            abort=()=>{close();reject(Error("cancel"));};
            signal.addEventListener("abort",abort,{once:true});
            timer=window.setTimeout(()=>{close();reject(Error("OCR timeout"));},90000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort",abort);
      }
    },
    close,
  };
}
