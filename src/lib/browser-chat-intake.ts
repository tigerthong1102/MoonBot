import {IMAGE_MAX_BYTES,TURN_IMAGE_MAX_BYTES,TURN_IMAGE_MAX_COUNT,pasteAttachment,type Attachment} from "./composer-attachments";
import {webPictureForChat} from "./browser-picture";
import {readChatFiles,WEB_TEXT_BYTES,type ReadProgress} from "./browser-chat-files";

export type PhotoBatch={images:string[];sizes:number[]};
export function intakeError(error:unknown,vi:boolean) {
  const reason=error instanceof Error?error.message:"";
  if(reason==="images")return vi?"Tối đa 10 ảnh, tổng 40 MB mỗi tin. Mỗi ảnh tối đa 12 MB.":"Up to 10 images, 40 MB total and 12 MB per image.";
  if(reason==="photo")return vi?"Không đọc được ảnh. Dùng JPEG, PNG, GIF hoặc WebP.":"Could not read this picture. Use JPEG, PNG, GIF or WebP.";
  if(reason==="size")return vi?"Tệp vượt quá 100 MB.":"File exceeds 100 MB.";
  if(reason==="length")return vi?"Văn bản vượt 512 KB. Chia nhỏ tệp hoặc chọn ít trang tính hơn.":"Text exceeds 512 KB. Split the file or include fewer sheets.";
  if(reason.startsWith("unreadable page"))return (vi?"Không đọc được trang ":"Could not read page ")+reason.split(" ").at(-1)+(vi?". Hãy kiểm tra ảnh quét hoặc bỏ trang trắng.":". Check the scan or remove blank pages.");
  if(reason==="pages")return vi?"Hãy chia PDF thành các phần tối đa 500 trang.":"Split the PDF into sections of up to 500 pages.";
  if(reason.startsWith("OCR"))return vi?"OCR chưa đọc được chữ. Thử ảnh rõ hơn hoặc gửi ảnh gốc.":"OCR could not read the text. Try a clearer scan or send the picture.";
  if(reason==="slide")return vi?"Có slide không đọc được chữ. Hãy xuất PDF để dùng OCR.":"A slide has no readable text. Export to PDF for OCR.";
  return vi?"Không đọc được tệp. Dùng PDF, Excel, Word (.docx), PowerPoint (.pptx), ODS, ODT hoặc văn bản không khóa.":"Could not read file. Use unlocked PDF, Excel, Word (.docx), PowerPoint (.pptx), ODS, ODT or text.";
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
