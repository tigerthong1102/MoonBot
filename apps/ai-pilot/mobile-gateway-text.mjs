import { digest,Fault } from "./ledger.mjs";
import { boundedRequest } from "./router.mjs";

function text(value) {
  if (typeof value!=="string" || !value.isWellFormed()) throw new Fault(409,"invalid_gateway_text");
  return value;
}

export function gatewayMessages(db,account,thread,system,prompt) {
  const previous=db.prepare(`SELECT prompt,answer FROM mobile_turns
    WHERE owner=? AND thread=? AND state IN ('complete','limited') ORDER BY created DESC,rowid DESC LIMIT 8`).all(account,thread);
  const context=[];
  let size=Buffer.byteLength(text(prompt));
  for(const turn of previous) {
    size+=Buffer.byteLength(text(turn.prompt))+Buffer.byteLength(text(turn.answer));
    if(size>16384) break;
    context.unshift({role:"user",content:turn.prompt},{role:"assistant",content:turn.answer});
  }
  return [{role:"system",content:text(system)},...context,{role:"user",content:prompt}];
}

export function boundedStreamingText(review,messages) {
  const request=boundedRequest({model:review.choice.model,messages},review.model,review.choice.account);
  return {legacyFingerprint:digest(JSON.stringify(request)),wire:JSON.stringify({...request,stream:true})};
}
