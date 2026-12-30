import type {ScanPage} from "./browser-chat-pdf";
import { FILE_MAX_BYTES } from "../../shared/upload-limits";
export type ReadProgress=(name:string,page:number,total:number,ocr:boolean)=>void;
export const WEB_TEXT_BYTES=512*1024;
const size=(text:string)=>new TextEncoder().encode(text).length;
function officeText(file: File, signal:AbortSignal): Promise<string> {
  const worker = new Worker(new URL("./browser-chat-office.worker.ts", import.meta.url), { type: "module" });
  let timer=0;
  let abort:()=>void=()=>{};
  return new Promise<string>((resolve, reject) => {
    abort=()=>reject(Error("cancel"));
    signal.addEventListener("abort",abort,{once:true});
    timer=window.setTimeout(() => reject(Error("timeout")), 30000);
    worker.onerror = () => reject(Error("format"));
    worker.onmessage = ({ data }) => {
      if (typeof data.value === "string") resolve(data.value);
      else reject(Error(data.error));
    };
    worker.postMessage(file);
  }).finally(() => {clearTimeout(timer);signal.removeEventListener("abort",abort);worker.terminate();});
}

async function extract(file: File, report:ReadProgress, signal:AbortSignal, attach?:ScanPage) {
  if (/\.(docx|xlsx|xlsb|xlsm|xls|ods)$/i.test(file.name)) return officeText(file,signal);
  if (/\.(pptx|odt)$/i.test(file.name)) return (await import("./browser-chat-xml")).readPresentation(file,signal);
  if (/\.pdf$/i.test(file.name) || file.type === "application/pdf")
    return (await import("./browser-chat-pdf")).readPdf(file,report,signal,attach);
  if (file.size > 2*WEB_TEXT_BYTES)throw Error("length");
  if (!file.type.startsWith("text/") &&
      !/\.(txt|json|jsonl|md|markdown|csv|tsv|log|xml|yaml|yml|srt|vtt|sql|py|js|ts|css|html|java|cpp|c|go|rs|toml|ini)$/i.test(file.name)) throw Error("format");
  const bytes=new Uint8Array(await file.arrayBuffer());
  const encoding=bytes[0]===255&&bytes[1]===254?"utf-16le":bytes[0]===254&&bytes[1]===255?"utf-16be":"utf-8";
  return new TextDecoder(encoding,{fatal:true}).decode(bytes);
}

export async function readMemoryText(file:File) {
  if (file.size>FILE_MAX_BYTES) throw Error("size");
  const content=await extract(file,()=>{},new AbortController().signal);
  if (size(content)>WEB_TEXT_BYTES) throw Error("length");
  return content;
}

export async function readChatFiles(files: File[], used: number, report:ReadProgress=()=>{},signal=new AbortController().signal, scanFor?:(index:number)=>ScanPage) {
  const result: string[] = [];
  for (const file of files) {
    signal.throwIfAborted();
    if(file.size>FILE_MAX_BYTES)throw Error("size");
    report(file.name,0,0,false);
    const content = await extract(file,report,signal,scanFor?.(result.length));
    signal.throwIfAborted();
    if (!content.trim() || content.includes("\0")) throw Error("format");
    const document = file.name + "\n" + content;
    used += size(document);
    if (used > WEB_TEXT_BYTES) throw Error("length");
    result.push(document);
  }
  return result;
}
