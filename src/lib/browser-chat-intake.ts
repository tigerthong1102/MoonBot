import {IMAGE_MAX_BYTES,TURN_IMAGE_MAX_BYTES,TURN_IMAGE_MAX_COUNT,pasteAttachment,type Attachment} from "./composer-attachments";
import {webPictureForChat} from "./browser-picture";
import {readChatFiles,type ReadProgress} from "./browser-chat-files";

export type PhotoBatch={images:string[];sizes:number[];owners:string[]};
export function intakeError(error:unknown,vi:boolean) {
  const reason=error instanceof Error?error.message:"";
  if(reason==="images")return vi?"Tối đa 10 ảnh (kể cả trang quét), tổng 40 MB mỗi tin. Mỗi ảnh tối đa 12 MB.":"Up to 10 images including scanned pages, 40 MB total and 12 MB per image.";
  if(reason==="photo")return vi?"Không đọc được ảnh. Dùng JPEG, PNG, GIF hoặc WebP.":"Could not read this picture. Use JPEG, PNG, GIF or WebP.";
  if(reason==="size")return vi?"Tệp vượt quá 100 MB.":"File exceeds 100 MB.";
  if(reason==="length")return vi?"Văn bản vượt 512 KB. Chia nhỏ tệp hoặc chọn ít trang tính hơn.":"Text exceeds 512 KB. Split the file or include fewer sheets.";
  if(reason==="pages")return vi?"Hãy chia PDF thành các phần tối đa 500 trang.":"Split the PDF into sections of up to 500 pages.";
  if(reason==="slide")return vi?"Có slide không đọc được chữ. Hãy xuất PDF để dùng OCR.":"A slide has no readable text. Export to PDF for OCR.";
  return vi?"Không đọc được tệp. Dùng PDF, Excel, Word (.docx), PowerPoint (.pptx), ODS, ODT hoặc văn bản không khóa.":"Could not read file. Use unlocked PDF, Excel, Word (.docx), PowerPoint (.pptx), ODS, ODT or text.";
}

export async function intake(files:File[],prior:PhotoBatch|undefined,items:Attachment[],report:ReadProgress,signal:AbortSignal) {
  const images=prior?.images.slice()??[],sizes=prior?.sizes.slice()??[];
  const owners=prior?.owners.slice()??[];
  const photos=files.filter(file=>file.type.startsWith("image/")||/\.(jpeg|jpg|png|gif|webp|bmp|avif)$/i.test(file.name));
  const docs=files.filter(f=>!photos.includes(f));
  if(images.length+photos.length>TURN_IMAGE_MAX_COUNT ||
     sizes.concat(photos.map(f=>f.size)).reduce((a,b)=>a+b,0)>TURN_IMAGE_MAX_BYTES ||
     photos.some(f=>f.size>Math.max(IMAGE_MAX_BYTES,12*1024*1024)))throw Error("images");
  for(const photo of photos){
    signal.throwIfAborted();
    report(photo.name,0,0,false);
    try{images.push(await webPictureForChat(photo));sizes.push(photo.size);owners.push("");}
    catch{throw Error("photo");}
  }
  const used=items.reduce((n,a)=>n+(a.kind==="paste"?a.size:0),0);
  // Scan pages are a part of their PDF. Removing the document also removes
  // the rendered pages. Never contact a vision service while preparing a draft.
  const pages=docs.map(()=>0);
  const texts=await readChatFiles(docs,used,report,signal,index=>async (canvas,page)=>{
    if(images.length>=TURN_IMAGE_MAX_COUNT)throw Error("images");
    signal.throwIfAborted();
    const ctx=canvas.getContext("2d");
    if(!ctx)throw Error("photo");
    const headed=document.createElement("canvas");
    headed.width=canvas.width;
    headed.height=canvas.height+40;
    try{
      const drawing=headed.getContext("2d");
      if(!drawing)throw Error("photo");
      drawing.fillStyle="white";
      drawing.fillRect(0,0,headed.width,40);
      drawing.fillStyle="black";
      drawing.font="22px sans-serif";
      drawing.fillText(docs[index].name+" · "+page,8,28,headed.width-16);
      drawing.drawImage(canvas,0,40);
      const jpeg=await new Promise<Blob>((resolve,reject)=>headed.toBlob(
        blob=>blob?resolve(blob):reject(Error("photo")),"image/jpeg",0.93));
      if(sizes.reduce((a,b)=>a+b,0)+jpeg.size>TURN_IMAGE_MAX_BYTES)throw Error("images");
      images.push(await webPictureForChat(new File([jpeg],"page.jpg",{type:"image/jpeg"})));
      sizes.push(jpeg.size);
      pages[index]++;
    }finally{headed.width=headed.height=0;}
  });
  const attachments=texts.map((text,i)=>{
    const item={...pasteAttachment(text),webFileName:docs[i].name,webScanCount:pages[i]};
    for(let j=0;j<pages[i];j++)owners.push(item.id);
    return item;
  });
  return {photos:images.length?{images,sizes,owners}:undefined,attachments};
}
