// Node has no browser font set. Supply pixels from the existing SVG renderer
// for the offline ledger exercise. Browser exports use Inter in the file worker.
import {Resvg} from "@resvg/resvg-js";
import {existsSync} from "node:fs";
const files=["/System/Library/Fonts/Supplemental/Arial.ttf","/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf","/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "C:/Windows/Fonts/arial.ttf","C:/Windows/Fonts/arialbd.ttf"].filter(existsSync);
const font=files.length?{loadSystemFonts:false,fontFiles:files,sansSerifFamily:files[0].includes("dejavu")?"DejaVu Sans":"Arial"}:{};
export function sampleGlyph(ch,weight){
  const xml='<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192"><text x="32" y="144" font-size="128" font-weight="'+weight+'" font-family="sans-serif">&#'+ch.codePointAt(0)+';</text></svg>';
  const {pixels}=new Resvg(xml,{font}).render();
  let width=0;
  for(let i=0;i<192*192;i++)if(pixels[i*4+3])width=Math.max(width,i%192-22);
  return {width:width||38,pixels};
}
