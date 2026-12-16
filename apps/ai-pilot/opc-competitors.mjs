import {randomUUID} from "node:crypto";
import {Fault} from "./ledger.mjs";

const key = name => name.normalize("NFKC").toLowerCase().replace(/\s+/gu," ").trim();
const valid = (value,limit) => typeof value==="string" && value.length<=limit && key(value) &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);

function requireField(ok) {
  if (!ok) throw new Fault(400,"opc_invalid");
}

export function changeCompetitors(state,body,now) {
  requireField(!state.profile.revoked && !state.paused);
  const list = state.competitors ?? [];
  const {entry,action,name,note,source}=body;
  if (action==="competitorAdd") {
    requireField(list.length<12 && valid(name,80) && key(name)!==key(state.profile.name) && !list.some(x=>key(x.name)===key(name)));
    state.competitors=[{id:randomUUID(),name:name.trim(),observations:[]},...list];
    return;
  }
  const item=list.find(x=>x.id===entry);
  requireField(item);
  if (action==="competitorRemove") {
    requireField(body.confirm===entry);
    state.competitors=list.filter(x=>x!==item);
    return;
  }
  requireField(action==="competitorNote" && valid(note,180) && valid(source,160));
  item.observations=[{note:note.trim(),source:source.trim(),at:now},...item.observations].slice(0,6);
}

export function marketView(state,now) {
  if (state.profile.revoked) return {};
  const list=state.competitors??[];
  const seen=new Set([state.profile.name,...list.map(x=>x.name)].map(key));
  const ideas=[];
  const job=state.objective;
  const answer=job?.summary;
  const outputs=[
    ...(job?.status==="accepted" && !answer?.replaced?.length ? [
      ...(job.room??[]).filter(turn=>turn.status==="answered").map(turn=>turn.answer).reverse(),answer?.decision,
    ] : []),
    ...state.tasks.filter(t=>t.ken && t.status==="accepted" && !t.incomplete).map(t=>t.output),
  ];
  for (const text of outputs) {
    if (typeof text!=="string") continue;
    for (const line of text.split("\n")) {
      const parts=/^\s*[-*•]?\s*[?？]\s*([^|｜]+)[|｜]([^|｜]+)$/u.exec(line);
      if (!parts) continue;
      const name=parts[1].trim(),reason=parts[2].trim();
      if (!valid(name,80) || !valid(reason,240) || seen.has(key(name))) continue;
      seen.add(key(name));
      ideas.push({name,reason});
      if (ideas.length===3) break;
    }
    if (ideas.length===3) break;
  }
  if (!list.length && !ideas.length) return {};
  return {competitors:list.map(item=>{
    const at=item.observations[0]?.at;
    return {...item,due:!Number.isSafeInteger(at) || now<at || now-at>=7*86400000};
  }),competitorIdeas:ideas};
}
