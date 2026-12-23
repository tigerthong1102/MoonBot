// Decode and re-encode locally. File names, EXIF and GPS never enter the request.
export async function webPictureForChat(file: File) {
  if (file.size>12*1024*1024 || (!/^image\/(jpeg|png|webp|gif|bmp|avif)$/.test(file.type) && (file.type || !/\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(file.name)))) throw Error();
  const bitmap=await createImageBitmap(file);
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width*bitmap.height>36000000) throw Error();
    const canvas=document.createElement("canvas");
    const ctx=canvas.getContext("2d",{alpha:false});
    if (!ctx) throw Error();
    for (const max of [1600,1200,960,720]) {
      const ratio=Math.min(1,max/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*ratio));
      canvas.height=Math.max(1,Math.round(bitmap.height*ratio));
      ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const value=canvas.toDataURL("image/jpeg",0.84);
      if (value.startsWith("data:image/jpeg;base64,/9j/") && value.length<850000) return value;
    }
    throw Error();
  } finally {bitmap.close();}
}

// The browser's chooser controls what may be captured. Take one frame, release
// every track and leave an unsent preview, just like an image from the picker.
export async function captureWebFrame() {
  const source=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});
  const video=document.createElement("video");
  let timer=0;
  try {
    video.muted=true;
    video.playsInline=true;
    video.srcObject=source;
    await Promise.race([
      video.play(),
      new Promise<never>((_,reject)=>{timer=window.setTimeout(()=>reject(Error()),7000);}),
    ]);
    if (!video.videoWidth || !video.videoHeight || source.getVideoTracks()[0]?.readyState!=="live") throw Error();
    const canvas=document.createElement("canvas");
    const scale=Math.min(1,1800/Math.max(video.videoWidth,video.videoHeight));
    canvas.width=Math.max(1,Math.round(scale*video.videoWidth));
    canvas.height=Math.max(1,Math.round(scale*video.videoHeight));
    const ctx=canvas.getContext("2d");
    if (!ctx) throw Error();
    ctx.drawImage(video,0,0,canvas.width,canvas.height);
    return new Promise<File>((resolve,reject)=>canvas.toBlob(blob=>{
      if (!blob) reject(Error());
      else resolve(new File([blob],"frame.jpg",{type:"image/jpeg"}));
    },"image/jpeg",0.94));
  } finally {
    clearTimeout(timer);
    source.getTracks().forEach(track=>track.stop());
    video.srcObject=null;
  }
}
