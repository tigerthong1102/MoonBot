import { Fault } from "./fault.mjs";

// Mobile sessions can manage their own shop. Station leases and provider receipts
// belong to the paired counter and are never accepted here.
const fields = {
  identity: [], list: [], details: ["slot","thread"],
  connect: ["provider","store","key","secret","consent"],
  catalog: ["provider","link"], disconnect: ["provider","link","consent"],
};
const scoped = ["provider","link","slot","thread","authority","revision"];
Object.assign(fields,{
  prices: scoped, applyPrices: [...scoped,"token","consent"],
  preview: [...scoped,"order","branch"], transfer: [...scoped,"order","branch","token","consent"],
});
function requireValue(valid) {
  if (!valid) throw new Fault(400,"invalid_request");
}
export function retailCommand(input) {
  const {action,binding,provider}=input;
  requireValue(typeof action==="string" && Object.hasOwn(fields,action));
  const command={action,version:1};
  if(action!=="identity"){
    requireValue(typeof binding==="string" && /^[a-f0-9]{64}$/.test(binding));
    command.binding=binding;
  }
  const keys=fields[action];
  requireValue(Object.keys(input).every(k=>k==="action" || (k==="binding" && action!=="identity") || keys.includes(k)));
  for(const key of keys){
    const value=input[key];
    if(key==="branch" && provider==="sapo" && value===undefined)continue;
    if(key==="consent")requireValue(value===true);
    else if(key==="provider")requireValue(["kiotviet","sapo"].includes(value));
    else if(key==="branch" || key==="revision" || key==="authority"){
      requireValue(Number.isSafeInteger(value) && value>=(key==="branch"?1:0));
    }else requireValue(typeof value==="string" && value.trim().length && value.length<=512);
    command[key]=value;
  }
  return command;
}
