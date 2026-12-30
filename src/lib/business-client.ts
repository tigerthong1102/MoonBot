import { relayLink, serverFetch } from "./relay-server";

export type Provider = "kiotviet" | "sapo";
export type AppKey = Provider | "printer" | "pos";
export type Link = { provider: Provider; id: string; store: string };
export type Source = { name: string; thread: string; slot: string; inboxOnly?: boolean; printing?: boolean };
export type Branch = { id: number; name: string };
export type Sale = {
  id:string; total:number; paid?:number; phase:string; hold?:boolean; pickup:boolean; paymentReview?:boolean; printState?:string;
  hasInstruction?:boolean; unsupportedQuantity?:boolean; fee?:number; sample?:boolean;
  transfer?:{provider:Provider; state:string; remote?:string; shopCode?:string; destination?:{store:string; name?:string; branch?:number}};
};
export type Counter = Source & {
  automatic:boolean; orders: Sale[]; revision:number; authority:number;
  cashier?:{paired:boolean;challenge:boolean;invitation?:string;until?:number};code?:string;
  printer?:{enabled:boolean;online?:boolean;remembered?:boolean;automatic:boolean;waiting:number;uncertain:string[];at?:number;until:number;last?:{state:string;order:string}};
};
export type Catalog = {branches:Branch[];products:{name:string;price:number;code:string;unit:string}[]};
export type Inventory = {links:Link[];sources:Source[]};
export type Proof = {token:string;total?:number;branch?:string;lines?:{productCode:string;productName:string;quantity:number;price:number}[];changes?:{name:string;price:number;value:number}[]};

export async function businessRequest<T>(web:boolean, action:string, data:Record<string,unknown>={}, signal?:AbortSignal):Promise<T> {
  if(relayLink() || signal?.aborted)throw Error("unavailable");
  const body={...data,action,version:1};
  let result: { status:number;data?:unknown } | undefined;
  if(web){
    const r=await serverFetch("/api/connections/business",{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
      credentials:"same-origin",redirect:"error",cache:"no-store",signal
    });
    result={status:r.status,data:await r.json()};
  }else result=await window.ogb?.personalAccount?.businessApi?.(body);
  if(!result || signal?.aborted)throw Error("unavailable");
  if(result.status!==200 || !result.data){
    const code=(result.data as {error?:{code?:string}})?.error?.code;
    throw Error(result.status===401?"sign_in":code||"unavailable");
  }
  return result.data as T;
}
