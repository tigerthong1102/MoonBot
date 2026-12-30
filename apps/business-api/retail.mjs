import {shopCode} from "../ai-pilot/ledger-digest.mjs";
import {Buffer} from "node:buffer";
const fail=()=>{throw Error("provider_unavailable");};
const safeText=(s,max=100)=>typeof s==="string" && s.length<=max && !!s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s);
const id=n=>Number.isSafeInteger(n) && n>0;
const norm=s=>s.normalize("NFC").trim().toLowerCase();
function amount(s){
  if(typeof s!=="number" && typeof s!=="string")fail();
  if(!/^[0-9]{1,16}(?:\.0+)?$/.test(String(s)) || !Number.isSafeInteger(Number(s)))fail();
  return Number(s);
}
export function destination({provider,store,key,secret}){
  if(typeof store!=="string"||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(store)||
    !safeText(key,256)||key.includes(":")||!safeText(secret,512))fail();
  if(provider==="kiotviet")return "https://public.kiotapi.com";
  if(provider==="sapo")return "https://"+store+".mysapo.net";
  fail();
}
async function json(fetcher,deadline,url,headers,body){
  const remaining=deadline-Date.now();
  if(remaining<=0)fail();
  const r=await fetcher(url,{headers,body,method:body?"POST":"GET",redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(Math.min(12000,remaining))});
  if(!r.ok || !r.body || r.redirected)fail();
  const parts=[];
  let length=0;
  for await(const part of r.body){
    if((length+=part.length)>2*1024*1024)fail();
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
function rejected(order){
  if(order.success===false || order.ok===false || order.failed===true || order.rejected===true ||
    order.cancelled_at!=null || order.canceled_at!=null || order.isDeleted || order.cancelled || order.canceled ||
    order.isCancelled || order.isCanceled || order.voided || order.isVoided || order.deleted)return true;
  for(const error of [order.error,order.errors]){
    if(error && (typeof error==="object"?Object.keys(error).length:typeof error!=="string" || error.trim()))return true;
  }
  const values=[order.statusValue,order.status];
  if(values.some(v=>v!=null && typeof v!=="string" && !Number.isSafeInteger(v)))return true;
  const state=norm(values.join(" ")).normalize("NFD").replace(/\p{M}/gu,"").replaceAll("đ","d").replace(/[_-]+/g," ");
  return /(?:cancel|void|reject|fail|declin|denied|unsuccessful|error|deleted|\b(?:da\s*)?huy\b|\bloi\b|\btu\s*choi\b|\b(?:khong|chua)\s*thanh\s*cong\b|\bthat\s*bai\b)/u.test(state);
}
function verifyDetails(retail,order,lines){
  const key=retail?"orderDetails":"line_items";
  if(!Object.hasOwn(order,key))return;
  const received=order[key];
  if(!Array.isArray(received)||received.length!==lines.length)fail();
  const remaining=[...lines];
  for(const row of received){
    if(!row || rejected(row))fail();
    const product=retail?row.productId:row.variant_id;
    const code=retail?row.productCode:row.sku;
    const count=amount(row.quantity),price=amount(row.price);
    if([row.discount,row.discountRatio,row.total_discount].some(n=>n!=null && amount(n)!==0))fail();
    const index=remaining.findIndex(line=>line.productId===product && line.price===price &&
      line.quantity===count && (code==null || code===line.productCode));
    if(index<0)fail();
    remaining.splice(index,1);
  }
}
async function connect(input,fetcher){
  const deadline=Date.now()+45000;
  const base=destination(input);
  const {provider,store,key,secret}=input;
  const retail=provider==="kiotviet";
  const headers={Accept:"application/json","Content-Type":"application/json"};
  if(retail){
    const auth=await json(fetcher,deadline,"https://id.kiotviet.vn/connect/token",{"Content-Type":"application/x-www-form-urlencoded"},
      new URLSearchParams({grant_type:"client_credentials",scopes:"PublicApi.Access",client_id:key,client_secret:secret}));
    if(rejected(auth) || !safeText(auth.access_token,16384))fail();
    headers.Retailer=store;
    headers.Authorization="Bearer "+auth.access_token;
  }else headers.Authorization="Basic "+Buffer.from(key+":"+secret,"utf8").toString("base64");
  const get=path=>json(fetcher,deadline,base+path,headers);
  const list=async path=>{
    const all=[];
    for(let page=1;page<=20;page++){
      const result=await get(retail?"/"+path+"?pageSize=100&currentItem="+all.length:"/admin/products.json?limit=100&page="+page);
      if(rejected(result))fail();
      const rows=retail?result.data:result.products;
      if(!Array.isArray(rows) || rows.length>100)fail();
      all.push(...rows);
      if(retail){
        if(!Number.isSafeInteger(result.total) || all.length>result.total)fail();
        if(all.length===result.total)return all;
        if(!rows.length)fail();
      }else if(rows.length<100)return all;
    }
    fail();
  };
  const branches=retail?(await list("branches")).filter(b=>b.status===1).map(b=>({id:b.id,name:b.branchName})):[];
  if((retail&&!branches.length)||branches.some(b=>!id(b.id)||!safeText(b.name))||new Set(branches.map(b=>b.id)).size!==branches.length)fail();
  const products=[];
  function add(productId,code,name,unit,price){
    if(!id(productId)||!safeText(code)||!safeText(name)||(unit!=null&&unit!==""&&!safeText(unit,40)))return;
    if(products.length>=5000)fail();
    products.push({id:productId,code,name,unit:unit||"",price:amount(price)});
  }
  for(const p of await list("products")){
    if(retail){
      if(p.isActive!==false && p.allowsSale!==false)add(p.id,p.code,p.fullName||p.name,p.unit,p.basePrice);
    }else if(p.status!=="archived" && Array.isArray(p.variants)){
      for(const v of p.variants){
        const suffix=v.title && v.title!=="Default Title"?" - "+v.title:"";
        if(safeText(p.title))add(v.id,v.sku,p.title+suffix,"",v.price);
      }
    }
  }
  if(new Set(products.map(p=>p.id)).size!==products.length)fail();
  const catalog={branches,products,store};
  return {catalog,async submit(plan){
    let attempted=false;
    try{
      const url=base+(retail?"/orders":"/admin/orders.json");
      const post=(target,options)=>{attempted=true;return fetcher(target,options);};
      const result=await json(post,deadline,url,headers,JSON.stringify(plan.body));
      const order=retail?result:result.order;
      if(!id(order?.id)||amount(retail?order.total:order.total_price)!==plan.total ||
        (retail?(order.branchId!==plan.branchId || amount(order.totalPayment)!==0):(order.financial_status!=="pending")))fail();
      const reference=retail?order.description:order.note;
      if([order.discount,order.discountRatio,order.total_discounts].some(n=>n!=null && amount(n)!==0) ||
          (order.subtotal_price!=null && amount(order.subtotal_price)!==plan.total))fail();
      const expected=retail?plan.body.description:plan.body.order.note;
      if((reference!=null && reference!==expected) || (order.currency!=null && order.currency!=="VND") ||
        rejected(order) || (!retail && rejected(result)))fail();
      verifyDetails(retail,order,plan.lines);
      return {result:"submitted",remote:String(order.id)};
    }catch{return {result:attempted?"unknown":"skipped"};}
  }};
}

// The transport never accepts a user-supplied URL or a serialized order from a renderer.
export async function retailApi(credentials,fetcher=fetch){
  try{return await connect(credentials,fetcher);}catch{fail();}
}

export function salePlan(provider,catalog,branchId,order,thread){
  if(order.instruction)throw Error("check_notes");
  const branch=provider==="sapo" && branchId===undefined && catalog.store?
    {name:catalog.store}:catalog.branches.find(b=>b.id===branchId);
  if(!branch || !["kiotviet","sapo"].includes(provider) || !order.pickup || order.fee!==0 || order.paid ||
    !order.items?.length || !/^DH\d{3,12}$/.test(order.id) || order.phase!=="kitchen" || order.hold ||
    order.transfer || order.paymentReview || order.settled || order.sample || !id(order.total))throw Error("check_order");
  const lines=order.items.map(i=>{
    const matches=catalog.products.filter(p=>norm(p.name)===norm(i.name));
    const p=matches[0];
    if(matches.length!==1 || p.price!==i.price || !id(p.price) ||
      catalog.products.filter(v=>norm(v.code)===norm(p.code)).length!==1 ||
      norm(p.unit)!==norm(i.unit||"") || (!id(i.count) || i.count>5000))throw Error("check_item");
    return {productId:p.id,productCode:p.code,productName:p.name,quantity:i.count,price:p.price};
  });
  const total=lines.reduce((n,l)=>n+l.quantity*l.price,0);
  if(total!==order.total)throw Error("check_order");
  const reference=thread?order.id+" "+shopCode(thread):order.id;
  const body=provider==="kiotviet"?{branchId,description:reference,totalPayment:0,makeInvoice:false,isApplyVoucher:false,orderDetails:lines}:
    {order:{note:reference,financial_status:"pending",inventory_behaviour:"decrement_obeying_policy",send_receipt:false,send_fulfillment_receipt:false,
      line_items:lines.map(l=>({variant_id:l.productId,quantity:l.quantity,price:l.price}))}};
  return {total,branchId,branch:branch.name,lines,body};
}
