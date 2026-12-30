import {Fault} from "./ledger.mjs";

const capacity=6;
function previousDraft(task) {
  if (!task?.ken || task.kind!=="ken" || task.incomplete || !["accepted","review"].includes(task.status) ||
      typeof task.output!=="string" || !task.output.trim()) return;
  const previous={question:task.question,draft:task.output};
  if (Buffer.byteLength(JSON.stringify(previous))<=3000) return previous;
}

export function reportFor(record) {
  const task=record.tasks.find(t=>t.ken);
  if (!record.plan && task?.kind==="ken" && task.status==="accepted" && !task.incomplete && !task.outcome)
    return task.id;
}

// For control checks only. Preserve the original spelling and count the full input against length limits.
export function textForControlCheck(value) {
  return value.replace(/(?<=\p{L})\u200c(?=\p{L})/gu,"");
}

function validText(value) {
  return typeof value==="string" && value.trim() && value.length<=600 &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(textForControlCheck(value).replaceAll("\n",""));
}

export function recordOutcome(record,{task,confirm,outcome}) {
  if (!task || task!==reportFor(record) || confirm!==task || !validText(outcome))
    throw new Fault(400,"opc_invalid");
  record.tasks.find(t=>t.id===task).outcome=outcome.trim();
}

function savedOutcome(task) {
  if (task?.ken && task.kind==="ken" && task.status==="accepted" && !task.incomplete && validText(task.outcome))
    return task.outcome;
}

export function kenWorkId(record,memory) {
  const prior=record.tasks.find(task=>task.ken);
  if (!prior || !kenSlot(record).slots) return;
  const task=prior.kind==="brief" && prior.ken===true ? {...prior,kind:"ken"} : prior;
  if ((previousDraft(task) || savedOutcome(task)) && currentContext(record,task,memory)) return task.id;
}

// "after" orders turns. Only an explicitly reused draft or outcome carries its
// ancestors' dependencies. Missing or cyclic ancestry cannot be verified.
function currentContext(record,task,memory) {
  for (let depth=0;task && depth<capacity;depth++) {
    if (!memory.current(task)) return false;
    const parent=task.contextFrom ?? task.outcomeFrom;
    if (!parent) return true;
    if (parent!==task.after || (task.outcomeFrom && task.outcomeFrom!==parent)) return false;
    task=record.tasks.find(t=>t.ken && t.id===parent);
  }
  return false;
}

export function kenSource(record,{contextFrom,outcomeFrom},memory) {
  const task=record.tasks.find(t=>t.ken);
  if ((contextFrom || outcomeFrom) && !currentContext(record,task,memory)) throw new Fault(409,"opc_changed");
  const previous=contextFrom && task?.id===contextFrom && previousDraft(task);
  if (contextFrom && !previous) throw new Fault(409,"opc_changed");
  const outcome=outcomeFrom && task?.id===outcomeFrom && savedOutcome(task);
  if (outcomeFrom && !outcome) throw new Fault(409,"opc_changed");
  return {profile:record.profile,previous,outcome,reportQuestion:outcome?task.question:undefined,
    memoryRevision:memory.memoryRevision,...memory.context(contextFrom ?? outcomeFrom)};
}

export function kenSlot(record) {
  const turns=record.tasks.filter(task=>task.ken);
  return {after:turns[0]?.id,slots:Math.max(0,capacity-turns.length)};
}

export function matchesKenTurn(record,{after,question}) {
  const slot=kenSlot(record);
  return slot.slots>0 && slot.after===after && (after===undefined || !!question);
}

export function kenTurn({action,after,question,contextFrom,outcomeFrom}) {
  const adapt=action==="kenAdapt";
  if (outcomeFrom!==undefined && (!adapt || contextFrom!==undefined || !outcomeFrom || outcomeFrom!==after))
    throw new Fault(400,"opc_invalid");
  if (adapt && !contextFrom && !outcomeFrom) throw new Fault(400,"opc_invalid");
  if (contextFrom!==undefined && ((!adapt && action!=="kenAsk") || !contextFrom || contextFrom!==after))
    throw new Fault(400,"opc_invalid");
  if (action==="kenPlan" && after===undefined && question===undefined) return {};
  if ((!adapt && action!=="kenAsk") || !validText(question) ||
      (after!==undefined && (typeof after!=="string" || !after)))
    throw new Fault(400,"opc_invalid");
  return {after,question:question.trim(),contextFrom,outcomeFrom:adapt?after:undefined};
}

export function includeKenOffer(view,record,ken,owner,memory) {
  view.kenReportFor=reportFor(record);
  const slot=kenSlot(record);
  if (!slot.slots) {
    view.kenFull=true;
    return;
  }
  const quote=ken.offer(owner,view.id,view.revision,record.tasks);
  if (quote) {
    const prior=record.tasks.find(t=>t.ken);
    const {memoryRevision}=memory;
    const current=currentContext(record,prior,memory);
    const contextFrom=current && previousDraft(prior)?prior.id:undefined;
    const outcomeFrom=current && savedOutcome(prior)?prior.id:undefined;
    view[slot.after?"kenNext":"ken"]={...quote,...slot,contextFrom,outcomeFrom,...(memoryRevision?{memoryRevision}:{})};
  }
}
