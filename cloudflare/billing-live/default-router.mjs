import { requireState as check } from "../../apps/ai-pilot/commercial/periods.mjs";
import { Fault } from "../../apps/ai-pilot/ledger.mjs";
import { InputTooLarge } from "../../apps/ai-pilot/commercial/live-routes.mjs";
import { receiptDirectory } from "./auto-receipts.mjs";
import { reviewed } from "./pass-routes.mjs";

// The assigned key policy is the authority for Auto. The public directory is
// for checking returned receipts, never a model order or a routing preference.
export function defaultRouter(ids, catalog, config, requestFor, remaining) {
  const pins=new Set(config.allowed_models), providers=new Set(config.allowed_providers);
  const enabled=new Set(ids), denied=[], receipts=[];
  for (const {id,pin} of reviewed) {
    if (!pins.has(pin)) continue;
    // Exclude local revocations within the assigned policy. A policy change
    // invalidates this selection before reservation.
    if (!enabled.has(id)) { denied.push(pin); continue; }
    const proof=receiptDirectory.get(id);
    if (catalog.get(id)?.pin!==pin || proof?.[0]!==pin) {
      denied.push(pin);
      continue;
    }
    const before=receipts.length;
    for (const [tag,provider,prompt,completion,input,output] of proof[1]) {
      if (providers.has(tag)) receipts.push({id,pin,tag,provider,prompt,completion,input,output});
    }
    if (before===receipts.length) denied.push(pin);
  }
  check(receipts.length,"model_unavailable");
  // Reserve enough for *any* permitted endpoint. No model or effort settings.
  // max_price is a hard monetary safety limit only. Both cache and reasoning
  // charges count. The public sheet can contain several variants of a provider.
  const ceiling=(rows,k)=>Math.max(...rows.map(row=>row[k]));
  const fields=(rows)=>({
    prompt:ceiling(rows,"prompt"),completion:ceiling(rows,"completion"),
    input:ceiling(rows,"input"),output:ceiling(rows,"output"),
  });
  const equal=(list,set)=>list?.length===set.size && list.every(v=>set.has(v));
  const matchesPolicy=current=>equal(current?.allowed_models,pins) && equal(current?.allowed_providers,providers);
  const limits={native:true,excluded:denied,maxOutput:2048,maxInput:15000,matchesPolicy};
  const fits=(rows,trimForCost=false)=>{
    const selected={...limits,...fields(rows),candidates:rows,trimForCost};
    const {input}=requestFor(selected);
    if (input>selected.maxInput) throw new InputTooLarge(400);
    return Math.ceil(input*selected.input+selected.maxOutput*selected.output)<=remaining ? selected : null;
  };
  const full=fits(receipts);
  if (full) return full;
  // Find a safe unit price from the remaining allowance. No task classification,
  // preferred models, provider order, paid probe, or retry. A smaller price
  // can fit extra history, so check the actual serialized request each time.
  const prices=[...new Set(receipts.map(row=>Math.max(row.prompt,row.completion)))].sort((a,b)=>a-b);
  let best, low=0, high=prices.length-1;
  while(low<=high){
    const mid=(low+high)>>>1;
    const result=fits(receipts.filter(r=>Math.max(r.prompt,r.completion)<=prices[mid]));
    if(result){best=result;low=mid+1;}
    else high=mid-1;
  }
  // Only a context that cannot fit even at the minimum admitted ceiling
  // may lose older turns. Recompute and reserve against the actual payload.
  if(!best)best=fits(receipts.filter(r=>Math.max(r.prompt,r.completion)<=prices[0]),true);
  if(!best) throw new Fault(409,"allowance_exhausted");
  return best;
}
