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

// Keep word boundaries in languages with and without spaces. In particular,
// a request for District 1 cannot be supported by a quote about District 10.
const words=new Intl.Segmenter("und",{granularity:"word"});
function mentions(value,phrase) {
  const text=key(value),part=key(phrase);
  if (!part || !text.includes(part)) return false;
  const segments=words.segment(text);
  for (let i=text.indexOf(part);i!==-1;i=text.indexOf(part,i+1)) {
    const end=i+part.length;
    if (segments.containing(i).index===i && (end===text.length || segments.containing(end).index===end)) return true;
  }
  return false;
}

function support(rows,name,area,quote) {
  const matches=rows.filter(row=>mentions(row,name) && mentions(row,area));
  if (matches.length!==1 || !valid(matches[0],240)) return;
  const row=matches[0],seller=key(name),full=key(row);
  const details=full.replace(seller," ");
  if (seller===key(area) || !mentions(details,area) || !/[\p{L}\p{N}]/u.test(details.replace(key(area)," "))) return;
  if (quote===undefined) return row;
  // Dropping a qualification, e.g. “does not” or “after 9”, can reverse
  // the meaning. Only omit the leading seller and terminal punctuation.
  const clean=text=>key(text).replace(/[.。!！]+$/u,"").trim();
  const body=full.startsWith(seller) ? full.slice(seller.length).replace(/^[\s:：–—-]+/u,"") : full;
  if (!valid(quote,240) || !mentions(quote,area) || clean(quote)===clean(area) ||
      (clean(quote)!==clean(full) && clean(quote)!==clean(body))) return;
  return row;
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
      ...(job.room??[]).map(turn=>[turn.question,turn.status==="answered"?turn.answer:undefined]).reverse(),
      [job.goal,answer?.decision,job.marketNames],
    ] : []),
    ...state.tasks.filter(t=>t.ken).map(t=>[t.question,t.status==="accepted" && !t.incomplete?t.output:undefined,undefined,t.outcome]),
  ] : [];
  // Newest first. Preserve owner corrections even if the reply was withheld.
  // An empty assessment supersedes earlier picks in this area.
  // A later correction may mention a seller without repeating the area template.
  const updates=[];
  const skip=name=>seen.has(key(name)) || updates.some(note=>mentions(note,name));
  for (const [request,text,names,outcome] of outputs) {
    if (typeof outcome==="string") updates.push(outcome);
    if (typeof request!=="string") continue;
    const lines=request.split("\n").map(line=>line.trim());
    const scoped=line=>key(line).includes("| "+key(area)+" |");
    if (!lines.some(scoped)) {
      updates.push(request);
      continue;
    }
    if (typeof text!=="string") break;
    const evidence=lines.filter(line=>!scoped(line));
    if (Array.isArray(names)) {
      // Local models return names separately. Show the original owner wording
      // only when it identifies one unambiguous line in this market.
      for (const raw of names.slice(0,3)) {
        if (!valid(raw,340)) continue;
        const parts=raw.split(/[|｜]/u).map(x=>x.trim());
        const name=parts[0].replace(/^[?？]\s*/u,"");
        if (!valid(name,80) || skip(name) || !mentions(text,name)) continue;
        if (parts.length!==1 && (parts.length!==3 || key(parts[1])!==key(area))) continue;
        const row=support(evidence,name,area,parts[2]);
        if (!row) continue;
        seen.add(key(name));
        ideas.push({name,reason:row});
        if (ideas.length===3) break;
      }
      break;
    }
    for (const line of text.split("\n")) {
      const parts=/^\s*[-*•]?\s*[?？]\s*([^|｜]+)[|｜]([^|｜]+)[|｜]([^|｜]+)$/u.exec(line);
      if (!parts || key(parts[2])!==key(area)) continue;
      const name=parts[1].trim(),reason=parts[3].trim();
      if (!valid(name,80) || !valid(reason,240) || skip(name)) continue;
      if (!support(evidence,name,area,reason)) continue;
      seen.add(key(name));
      ideas.push({name,reason});
      if (ideas.length===3) break;
    }
    break;
  }
  if (!list.length && !ideas.length) return {};
  return {competitors:list.map(item=>{
    const at=item.observations[0]?.at;
    return {...item,due:item.observations[0]?.area!==area || !Number.isSafeInteger(at) || now<at || now-at>=7*86400000};
  }),competitorIdeas:ideas};
}
