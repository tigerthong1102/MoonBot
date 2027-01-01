// Text/history keep their original limit. Only a validated attachment may
// increase the wire size. A filename or a URL is never a file reference.
export const fileEnvelopeBytes = 9_000_000;
const prefix="data:image/jpeg;base64,";
function invalid(){throw Error("invalid_attachment")}
function pixels(data){
  if(typeof data!=="string"||data.length>850000||!data.startsWith(prefix+"/9j/"))invalid();
  const bytes=Buffer.from(data.slice(prefix.length),"base64");
  if(prefix+bytes.toString("base64")!==data || bytes.length<20 ||
      bytes.at(-2)!==255 || bytes.at(-1)!==217)invalid();
  let size=0;
  for(let p=2;p+4<=bytes.length;){
    if(bytes[p]!==255)invalid();
    const kind=bytes[p+1],n=bytes.readUInt16BE(p+2);
    if(n<2||p+2+n>bytes.length)invalid();
    if(kind===218 && size)return size;
    if(kind===192||kind===193||kind===194){
      if(size||n<11)invalid();
      const h=bytes.readUInt16BE(p+5), w=bytes.readUInt16BE(p+7);
      if(!w||!h||w>1600||h>1600)invalid();
      size=Math.max(w,h);
    }else if(!(kind===196||kind===219||kind===221||kind===254||kind>=224&&kind<=239))invalid();
    p+=n+2;
  }
  invalid();
}
export function planFiles(value){
  if(value===undefined)return {documents:[],images:[],tokens:0};
  if(!value||typeof value!=="object"||Object.keys(value).some(k=>!["documents","images"].includes(k)))invalid();
  const {documents=[],images=[]}=value;
  if(!Array.isArray(documents)||!Array.isArray(images)||documents.length>10||images.length>10||
    !(documents.length+images.length)||Buffer.byteLength(JSON.stringify(documents))>10000||
    documents.some(s=>typeof s!=="string"||!s.trim()||s.includes("\0")))invalid();
  // The charge is per input token. Require a zero separate image fee on
  // the upstream request and reserve for tiles, never base64 byte length.
  const tokens=images.reduce((sum,image)=>sum+(pixels(image)<=512?1200:4096),0);
  return {documents,images,tokens};
}
