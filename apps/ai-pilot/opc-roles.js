function contract(role,kind,fields,approvalCheck) {
  return Object.freeze({
    version:1,role,kind,approvalCheck,
    fields:Object.freeze(["name","locale",...fields]),
    boundary:"current-company-record",tools:Object.freeze([]),model:"none",limitMicros:0,
    concurrencyPerCompany:1,deliverable:"internal-draft",approval:"owner",externalActions:false,
    recovery:"read-before-resuming",escalation:"owner-review",
  });
}

const contracts=Object.freeze({
  brief:contract("chief","brief",["source","updatedAt","goal","stage","priority","deadline","blocker","customer","question"],"checkPriority"),
  sales:contract("salesDesk","sales",["source","customer","question","consent","product","quote"],"checkContact"),
  cash:contract("finance","cash",["cashSource","updatedAt","cash"],"checkBalance"),
  marketing:contract("growth","marketing",["source","audience","goal","brand","product","performance"],"checkClaims"),
  week:contract("operations","week",["source","template","stage","goal","product","audience","priority","blocker"],"checkWeek"),
});

export const workKinds=Object.freeze(Object.keys(contracts));

export function isCompanyDraft(task) {
  return task.kind==="ken" ? task.ken===true : workKinds.includes(task.kind);
}

export function roleFor(kind) {
  if (typeof kind!=="string" || !Object.hasOwn(contracts,kind)) throw new TypeError("Unknown OPC draft kind");
  return contracts[kind];
}

export function allowedInputs(kind,record) {
  const result=Object.create(null);
  for (const field of roleFor(kind).fields) {
    if (!Object.hasOwn(record,field)) continue;
    const value=record[field];
    if (value!=null && !["boolean","number","string"].includes(typeof value)) throw new TypeError("Invalid OPC field");
    result[field]=value;
  }
  return Object.freeze(result);
}

export function readyFor(kind,record) {
  if (!workKinds.includes(kind)) return false;
  if (kind!=="sales" && kind!=="cash") return true;
  const fields=allowedInputs(kind,record);
  const present=value=>typeof value==="string" && !!value.trim();
  if (kind==="sales") return present(fields.customer) && present(fields.question) && fields.consent===true;
  return present(fields.cash) && present(fields.cashSource);
}
