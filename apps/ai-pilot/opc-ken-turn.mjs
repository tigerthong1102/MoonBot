import {Fault} from "./ledger.mjs";

const capacity=6;
// Leave space in the work engine's 6000-byte envelope for the goal and
// question. Never truncate a draft or implicitly include earlier turns.
function previousDraft(task) {
  if (!task?.ken || task.kind!=="ken" || task.incomplete || !["accepted","review"].includes(task.status) ||
      typeof task.output!=="string" || !task.output.trim()) return;
  const previous={question:task.question,draft:task.output};
  if (Buffer.byteLength(JSON.stringify(previous))<=3000) return previous;
}

export function kenSource(record,{contextFrom}) {
  const task=record.tasks.find(t=>t.ken);
  const previous=contextFrom && task?.id===contextFrom && previousDraft(task);
  if (contextFrom && !previous) throw new Fault(409,"opc_changed");
  return {profile:record.profile,previous};
}

export function kenSlot(record) {
  const turns=record.tasks.filter(task=>task.ken);
  return {after:turns[0]?.id,slots:Math.max(0,capacity-turns.length)};
}

export function matchesKenTurn(record,{after,question}) {
  const slot=kenSlot(record);
  return slot.slots>0 && slot.after===after && (after===undefined || !!question);
}

export function kenTurn({action,after,question,contextFrom}) {
  if (contextFrom!==undefined && (action!=="kenAsk" || !contextFrom || contextFrom!==after))
    throw new Fault(400,"opc_invalid");
  if (action==="kenPlan" && after===undefined && question===undefined) return {};
  if (action!=="kenAsk" || typeof question!=="string" || !question.trim() ||
      question.length>600 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(question.replaceAll("\n","")) ||
      (after!==undefined && (typeof after!=="string" || !after)))
    throw new Fault(400,"opc_invalid");
  return {after,question:question.trim(),contextFrom};
}

export function includeKenOffer(view,record,ken,owner) {
  const slot=kenSlot(record);
  if (!slot.slots) {
    view.kenFull=true;
    return;
  }
  const quote=ken.offer(owner,view.id,view.revision);
  if (quote) {
    const prior=record.tasks.find(t=>t.ken);
    const contextFrom=previousDraft(prior)?prior.id:undefined;
    view[slot.after?"kenNext":"ken"]={...quote,...slot,contextFrom};
  }
}
