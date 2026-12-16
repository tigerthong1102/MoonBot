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
  if (action==="competitorArea") {
    const {area}=body;
    requireField(area==="" || (valid(area,90) && !/[|｜◇]/u.test(area)));
    if (area) state.marketArea=area.trim();
    else delete state.marketArea;
    return;
  }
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
  item.observations=[{note:note.trim(),source:source.trim(),at:now,...(state.marketArea?{area:state.marketArea}:{})},...item.observations].slice(0,6);
}

export function marketView(state,now) {
  if (state.profile.revoked) return {};
  const list=state.competitors??[];
  const seen=new Set([state.profile.name,...list.map(x=>x.name)].map(key));
  const ideas=[];
  const job=state.objective;
  const answer=job?.summary;
  const area=state.marketArea;
  // Bind a suggestion to the original request, never to the current address alone.
  const outputs=area ? [
    ...(job?.status==="accepted" && !answer?.replaced?.length ? [
      ...(job.room??[]).filter(turn=>turn.status==="answered").map(turn=>[turn.question,turn.answer]).reverse(),
      [job.goal,answer?.decision,job.marketNames],
    ] : []),
    ...state.tasks.filter(t=>t.ken && t.status==="accepted" && !t.incomplete).map(t=>[t.question,t.output]),
  ] : [];
  for (const [request,text,names] of outputs) {
    if (typeof text!=="string" || typeof request!=="string") continue;
    const lines=request.split("\n").map(key);
    if (!lines.some(line=>line.includes("| "+key(area)+" |"))) continue;
    const evidence=request.split("\n").map(line=>line.trim()).filter(line=>!key(line).includes("| "+key(area)+" |"));
    if (Array.isArray(names)) {
      // Local models return names separately. Show the original owner wording
      // only when it identifies one unambiguous line in this market.
      for (const raw of names.slice(0,3)) {
        if (!valid(raw,340)) continue;
        const parts=raw.split(/[|｜]/u).map(x=>x.trim());
        const name=parts[0].replace(/^[?？]\s*/u,"");
        if (!valid(name,80) || seen.has(key(name)) || !key(text).includes(key(name))) continue;
        const matching=evidence.filter(row=>key(row).includes(key(name)) && key(row).includes(key(area)));
        if (matching.length!==1 || !valid(matching[0],240)) continue;
        if (parts.length!==1 && (parts.length!==3 || key(parts[1])!==key(area) ||
            !valid(parts[2],240) || !key(matching[0]).includes(key(parts[2])))) continue;
        seen.add(key(name));
        ideas.push({name,reason:matching[0]});
        if (ideas.length===3) break;
      }
      if (ideas.length===3) break;
      continue;
    }
    for (const line of text.split("\n")) {
      const parts=/^\s*[-*•]?\s*[?？]\s*([^|｜]+)[|｜]([^|｜]+)[|｜]([^|｜]+)$/u.exec(line);
      if (!parts || key(parts[2])!==key(area)) continue;
      const name=parts[1].trim(),reason=parts[3].trim();
      if (!valid(name,80) || !valid(reason,240) || seen.has(key(name))) continue;
      // A repeated location alone is not evidence. Require a supporting quote
      // alongside the name in the owner's brief. Human verification still applies.
      if (key(reason)===key(name) || key(reason)===key(area) ||
          !key(reason).includes(key(area)) || !evidence.some(row=>key(row).includes(key(name)) && key(row).includes(key(reason)))) continue;
      seen.add(key(name));
      ideas.push({name,reason});
      if (ideas.length===3) break;
    }
    if (ideas.length===3) break;
  }
  if (!list.length && !ideas.length) return {};
  return {competitors:list.map(item=>{
    const at=item.observations[0]?.at;
    return {...item,due:item.observations[0]?.area!==area || !Number.isSafeInteger(at) || now<at || now-at>=7*86400000};
  }),competitorIdeas:ideas};
}
