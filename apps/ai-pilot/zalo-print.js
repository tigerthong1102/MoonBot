// A small Type 3 font per 255 distinct characters. Capture each glyph once at
// print resolution. A ToUnicode map preserves searchable, copyable Vietnamese.
const hex=n=>n.toString(16).padStart(2,"0");
const rasterSize=128;
const box=192;
const unit=1000/rasterSize;
const bounds=[-250,-375,1250,1125];

export async function interRaster(){
  const canvas=new OffscreenCanvas(box,box);
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  const faces=await Promise.all(["latin","vietnamese"].map(async subset=>{
    const res=await fetch("./report-"+subset+".woff2",{redirect:"error",credentials:"omit"});
    if(!res.ok)throw Error("font");
    const face=new FontFace("Shop-"+subset,await res.arrayBuffer(),{weight:"100 900"});
    await face.load();
    return face;
  }));
  for(const face of faces)self.fonts.add(face);
  return (ch,weight)=>{
    ctx.clearRect(0,0,box,box);
    ctx.font=weight+" "+rasterSize+"px Shop-latin, Shop-vietnamese, sans-serif";
    const width=ctx.measureText(ch).width;
    ctx.fillText(ch,32,144);
    return {width,pixels:ctx.getImageData(0,0,box,box).data};
  };
}

function cmap(chars){
  const mappings=chars.map((ch,i)=>{
    const unicode=ch.split("").map(s=>s.charCodeAt(0).toString(16).padStart(4,"0")).join("");
    return "<"+hex(i+1)+"> <"+unicode+">";
  });
  const lines=["/CIDInit /ProcSet findresource begin","12 dict begin","begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def","/CMapType 2 def","1 begincodespacerange","<00> <FF>","endcodespacerange"];
  for(let i=0;i<mappings.length;i+=100){
    const part=mappings.slice(i,i+100);
    lines.push(part.length+" beginbfchar",...part,"endbfchar");
  }
  return [...lines,"endcmap","CMapName currentdict /CMap defineresource pop","end","end",""].join("\n");
}

export function printFont(pdf,doc,raster,weight){
  const glyphs=new Map(),sets=[],ctx=doc.context;
  const register=(s,options)=>ctx.register(ctx.flateStream(s,options));
  function glyph(ch){
    if(glyphs.has(ch))return glyphs.get(ch);
    if(glyphs.size>=2040)throw Error("narrow_period");
    if(glyphs.size%255===0)sets.push({ref:ctx.nextRef(),codes:new WeakMap(),chars:[],widths:[],ops:{},images:{}});
    const group=sets.at(-1),index=group.chars.push(ch);
    const {width,pixels}=raster(ch,weight);
    if(!Number.isFinite(width)||pixels.length!==box*box*4)throw Error("font");
    const advance=Math.round(width*unit);
    group.widths.push(advance);
    const mask=new Uint8Array(box*box/8).fill(255);
    for(let i=0;i<box*box;i++)if(pixels[i*4+3]>=100)mask[i>>3]&=~(128>>(i&7));
    const name="g"+index;
    group.images[name]=register(mask,{Type:"XObject",Subtype:"Image",Width:box,Height:box,ImageMask:true,BitsPerComponent:1});
    group.ops[name]=register(advance+" 0 "+bounds.join(" ")+" d1\nq 1500 0 0 1500 -250 -375 cm /"+name+" Do Q\n");
    const g={group,advance,code:hex(index)};
    glyphs.set(ch,g);return g;
  }
  const widthOfTextAtSize=(text,size)=>Array.from(text).reduce((n,c)=>n+glyph(c).advance,0)*size/1000;
  function write(page,text,x,y,size,color){
    const ops=[pdf.pushGraphicsState(),pdf.beginText(),pdf.setFillingColor(color),pdf.moveText(x,y)];
    let current,run="";
    for(const ch of text){
      const {group,code}=glyph(ch);
      if(current!==group){
        if(run)ops.push(pdf.showText(pdf.PDFHexString.of(run)));
        let key=group.codes.get(page);
        if(!key){key=page.node.newFontDictionary("Shop"+weight,group.ref);group.codes.set(page,key);}
        ops.push(pdf.setFontAndSize(key,size));
        current=group;run="";
      }
      run+=code;
    }
    if(run)ops.push(pdf.showText(pdf.PDFHexString.of(run)));
    page.pushOperators(...ops,pdf.endText(),pdf.popGraphicsState());
  }
  function finish(){
    for(const g of sets){
      ctx.assign(g.ref,ctx.obj({Type:"Font",Subtype:"Type3",FontBBox:bounds,FontMatrix:[.001,0,0,.001,0,0],
        CharProcs:g.ops,FirstChar:1,LastChar:g.chars.length,Widths:g.widths,Resources:{XObject:g.images},
        Encoding:{Type:"Encoding",Differences:[1,...Object.keys(g.ops)]},ToUnicode:register(cmap(g.chars))}));
    }
  }
  return {widthOfTextAtSize,write,finish};
}
