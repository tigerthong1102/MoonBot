import QRCode from "qrcode-terminal/vendor/QRCode/index.js";
import QRUtil from "qrcode-terminal/vendor/QRCode/QRUtil.js";
import QRRSBlock from "qrcode-terminal/vendor/QRCode/QRRSBlock.js";

// Offline fallback for clean, upright, tightly cropped QR transfers when
// the browser does not expose a barcode reader. Refuse damaged codewords.
// Reuse the encoder's layout and verify the complete symbol before parsing.
export function readTransferBitmap(bytes,size){
  const dark=(x,y)=>!(bytes[(y*size+x)>>3]&(128>>(x&7)));
  const rows=new Uint16Array(size),cols=new Uint16Array(size);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(dark(x,y)){rows[y]++;cols[x]++;}
  const ink=n=>n>=10;
  const left=cols.findIndex(ink),top=rows.findIndex(ink);
  const w=cols.findLastIndex(ink)-left+1,h=rows.findLastIndex(ink)-top+1;
  if(left<0 || top<0 || Math.abs(w-h)>3)return;
  for(let version=1;version<=30;version++){
    const n=17+4*version;
    if(n*2>w)break;
    const get=(r,c)=>dark(left+Math.floor((c+0.5)*w/n),top+Math.floor((r+0.5)*h/n));
    const finder=(y,x)=>{
      for(let r=0;r<7;r++)for(let c=0;c<7;c++)
        if(get(y+r,x+c)!==(Math.max(Math.abs(r-3),Math.abs(c-3))!==2))return false;
      return true;
    };
    if(!finder(0,0)||!finder(0,n-7)||!finder(n-7,0))continue;
    let info=0;
    for(let k=0;k<15;k++)if(get(k<6?k:k<8?k+1:n-15+k,8))info|=1<<k;
    for(let i=0;i<32;i++)if(QRUtil.getBCHTypeInfo(i)===info){
      const data=readSymbol(version,i>>3,i&7,get,n);
      if(data)return data;
    }
  }
}
function readSymbol(version,level,mask,get,n){
  const layout=new QRCode(version,level);
  layout.mapData=()=>{};
  layout.dataCache=[];
  layout.makeImpl(false,mask);
  const blocks=QRRSBlock.getRSBlocks(version,level);
  const code=new Uint8Array(blocks.reduce((sum,b)=>sum+b.totalCount,0));
  let bit=0,up=true;
  for(let x=n-1;x>0;x-=2){
    if(x===6)x--;
    for(let y=0;y<n;y++)for(let col=x;col>=x-1;col--){
      const row=up?n-y-1:y;
      const known=layout.modules[row][col];
      if(known!==null){if(known!==get(row,col))return;continue;}
      if(get(row,col)!==QRUtil.getMask(mask,row,col))code[bit>>3]|=128>>(bit&7);
      bit++;
    }
    up=!up;
  }
  const chunks=blocks.map(b=>new Uint8Array(b.dataCount));
  let pos=0;
  for(let j=0;j<Math.max(...chunks.map(a=>a.length));j++)
    for(const a of chunks)if(j<a.length)a[j]=code[pos++];
  const data=Buffer.concat(chunks);
  const check=QRCode.createBytes({buffer:data},blocks);
  if(check.length!==code.length || !code.every((v,k)=>v===check[k]))return;
  return textSegments(data,version);
}
function textSegments(data,version){
  let next=0,value="";
  const take=n=>{
    if(next+n>data.length*8)throw Error("truncated QR");
    let num=0;
    while(n--){num=num*2+((data[next>>3]>>(7-(next&7)))&1);next++;}
    return num;
  };
  const alphabet="0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
  while(next+4<=data.length*8){
    const mode=take(4);
    if(mode===0)break;
    if(![1,2,4].includes(mode))return;
    let n=take(QRUtil.getLengthInBits(mode,version));
    if(!n || n+value.length>512)return;
    while(n>0){
      if(mode===4){value+=String.fromCharCode(take(8));n--;}
      else if(mode===2){
        const count=Math.min(2,n),v=take(count===2?11:6);
        if(v>=45**count)return;
        if(count===2)value+=alphabet[Math.floor(v/45)];
        value+=alphabet[v%45];n-=count;
      }else{
        const count=Math.min(3,n),v=take(count*3+1);
        if(v>=10**count)return;
        value+=String(v).padStart(count,"0");n-=count;
      }
    }
  }
  if(/^[ -~]+$/.test(value))return value;
}
