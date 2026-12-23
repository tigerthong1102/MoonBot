import { t } from "@/lib/i18n";
import {IMAGE_MAX_BYTES,TURN_IMAGE_MAX_BYTES,TURN_IMAGE_MAX_COUNT,pasteAttachment,type Attachment} from "./composer-attachments";
import {webPictureForChat} from "./browser-picture";
import {readChatFiles,WEB_TEXT_BYTES,type ReadProgress} from "./browser-chat-files";

export type PhotoBatch={images:string[];sizes:number[]};
export function intakeError(error:unknown) {
  const reason=error instanceof Error?error.message:"";
  if(reason==="images")return t("chat.file.images");
  if(reason==="photo")return t("chat.file.photo");
  if(reason==="size")return t("chat.file.size");
  if(reason==="length")return t("chat.file.length");
  if(reason.startsWith("unreadable page"))return t("chat.file.unreadable",{page:reason.split(" ").at(-1)??"?"});
  if(reason==="pages")return t("chat.file.pages");
  if(reason.startsWith("OCR"))return t("chat.file.ocrFailed");
  if(reason==="slide")return t("chat.file.slide");
  return t("chat.file.unsupported");
}

export async function intake(files:File[],prior:PhotoBatch|undefined,items:Attachment[],report:ReadProgress,signal:AbortSignal,ocr:boolean) {
  const images=prior?.images.slice()??[],sizes=prior?.sizes.slice()??[];
  const photos=files.filter(file=>file.type.startsWith("image/")||/\.(jpeg|jpg|png|gif|webp|bmp|avif)$/i.test(file.name));
  const docs=files.filter(f=>!photos.includes(f));
  if(images.length+photos.length>TURN_IMAGE_MAX_COUNT ||
     sizes.concat(photos.map(f=>f.size)).reduce((a,b)=>a+b,0)>TURN_IMAGE_MAX_BYTES ||
     photos.some(f=>f.size>Math.max(IMAGE_MAX_BYTES,12*1024*1024)))throw Error("images");
  for(const photo of photos){
    signal.throwIfAborted();
    report(photo.name,0,0,false);
    try{images.push(await webPictureForChat(photo));sizes.push(photo.size);}
    catch{throw Error("photo");}
  }
  const used=items.reduce((n,a)=>n+(a.kind==="paste"?a.size:0),0);
  if(ocr) {
    const reader=(await import("./browser-ocr")).localReader(signal);
    try{
      let total=used;
      for(const [index,image] of images.entries()){
        report("OCR",index+1,images.length,true);
        const {text,confidence}=await reader.read(image);
        if(!text)throw Error("OCR");
        const doc=new File([text],"OCR "+(index+1)+(confidence<70?" (?)":"")+".txt",{type:"text/plain"});
        total+=doc.size;
        if(total>WEB_TEXT_BYTES)throw Error("length");
        docs.push(doc);
      }
    }finally{reader.close();}
  }
  const texts=await readChatFiles(docs,used,report,signal);
  const attachments=texts.map((text,i)=>({...pasteAttachment(text),webFileName:docs[i].name}));
  return {photos:!ocr&&images.length?{images,sizes}:undefined,attachments};
}
