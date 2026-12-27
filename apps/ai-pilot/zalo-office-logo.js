// Only modify archives created here. No imported macros, links or external resources.
const ns="http://schemas.openxmlformats.org/";
const rel=ns+"officeDocument/2006/relationships";
const drawing=ns+"drawingml/2006/";
const size='cx="1143000" cy="457200"';
const enc=s=>new TextEncoder().encode(s);
const relationships=(type,target)=>'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="rIdBrand" Type="'+rel+'/'+type+'" Target="'+target+'"/></Relationships>';
export function brandOffice(X,bytes,design,word=false){
  if(!design?.logo)return bytes;
  const zip=X.CFB.read(new Uint8Array(bytes),{type:"array"});
  const add=(path,body)=>X.CFB.utils.cfb_add(zip,path,typeof body==="string"?enc(body):body);
  function change(path,match,fragment){
    const part=X.CFB.find(zip,"/"+path);
    const xml=new TextDecoder().decode(part.content);
    if(!xml.includes(match))throw Error("office_layout");
    const data=enc(xml.replace(match,()=>fragment));
    part.content=data;part.size=data.length;
  }
  const png=Uint8Array.from(atob(design.logo.split(",")[1]),c=>c.charCodeAt(0));
  add((word?"word":"xl")+"/media/logo.png",png);
  change("[Content_Types].xml","</Types>",'<Default Extension="png" ContentType="image/png"/>'+
    (word?"":'<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>')+'</Types>');
  const p=word?"pic":"xdr";
  const picture='<'+p+':pic><'+p+':nvPicPr><'+p+':cNvPr id="2" name="Logo"/><'+p+':cNvPicPr/></'+p+':nvPicPr>'+
    '<'+p+':blipFill><a:blip r:embed="rIdBrand"/><a:stretch><a:fillRect/></a:stretch></'+p+':blipFill>'+
    '<'+p+':spPr><a:xfrm><a:off x="0" y="0"/><a:ext '+size+'/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></'+p+':spPr></'+p+':pic>';
  const xmlns=' xmlns:r="'+rel+'" xmlns:a="'+drawing+'main"';
  if(word){
    add("word/_rels/document.xml.rels",relationships("image","media/logo.png"));
    change("word/document.xml","<w:body>",'<w:body><w:p><w:pPr><w:jc w:val="'+design.align+'"/></w:pPr><w:r><w:drawing><wp:inline xmlns:wp="'+drawing+'wordprocessingDrawing" xmlns:pic="'+drawing+'picture"'+xmlns+'>'+
      '<wp:extent '+size+'/><wp:docPr id="1" name="Logo"/><a:graphic><a:graphicData uri="'+drawing+'picture">'+picture+'</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>');
  }else{
    add("xl/worksheets/_rels/sheet1.xml.rels",relationships("drawing","../drawings/drawing1.xml"));
    add("xl/drawings/_rels/drawing1.xml.rels",relationships("image","../media/logo.png"));
    const col={left:0,center:2,right:4}[design.align];
    add("xl/drawings/drawing1.xml",'<xdr:wsDr xmlns:xdr="'+drawing+'spreadsheetDrawing"'+xmlns+'><xdr:oneCellAnchor><xdr:from><xdr:col>'+col+'</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext '+size+'/>'+picture+'<xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>');
    change("xl/worksheets/sheet1.xml","</worksheet>",'<drawing xmlns:r="'+rel+'" r:id="rIdBrand"/></worksheet>');
  }
  return new Uint8Array(X.CFB.write(zip,{fileType:"zip",type:"array"}));
}
