import { personalDailyMicros, personalUsage } from "./mobile-byok-ledger.mjs";
import { Fault } from "./ledger.mjs";

function amount(value) {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 0) throw new Fault(503,"account_unavailable");
  return value;
}

function metrics(cost, input, output) {
  return {cost:amount(cost),input:amount(input),output:amount(output),
    tokens:input == null || output == null ? null : amount(input + output)};
}

function section(source, rows) {
  const models = rows.map(({model,cost,input,output}) => ({model,...metrics(cost,input,output)}));
  const sum = key => models.some(row => row[key] == null) ? null : models.reduce((n,row) => n + row[key],0);
  return {source, ...metrics(sum("cost"),sum("input"),sum("output")),models};
}

const totals = `model,sum(cost) cost,
  CASE WHEN count(input)=count(*) THEN sum(input) END input,
  CASE WHEN count(output)=count(*) THEN sum(output) END output`;

export function settledUsage(db, owner, period) {
  const filter = period ? `AND EXISTS(SELECT 1 FROM allocations a
    WHERE a.owner=r.owner AND a.request=r.id AND a.grantId=?)` : "";
  const rows = db.prepare(`SELECT ${totals} FROM (
    SELECT d.model,d.input,d.output,CASE WHEN c.cap IS NULL THEN r.cost ELSE min(c.cap,r.cost) END cost
    FROM requests r LEFT JOIN usage_details d ON d.owner=r.owner AND d.requestId=r.id
    LEFT JOIN managed_routine_charges c ON c.owner=r.owner AND c.id=r.id
    WHERE r.owner=? AND r.state='settled' ${filter}
  ) GROUP BY model ORDER BY cost DESC,model`).all(owner,...(period ? [period] : []));
  return section(period ? "plan" : "wallet", rows);
}

export function personalBreakdown(db, owner, now) {
  const start = Math.floor(now / 86400000) * 86400000;
  const statement = db.prepare(`SELECT ${totals} FROM mobile_byok_usage
    WHERE owner=? AND provider=? AND created>=? AND cost IS NOT NULL
    GROUP BY model ORDER BY cost DESC,model`);
  return ["openrouter","openai-direct"].map(provider => section(provider,statement.all(owner,provider,start)))
    .filter(part => part.models.length);
}

// A provider's stream is evidence of tokens, never an invoice. Unresolved
// reservations survive UTC rollover and do not belong in settled usage.
export function openAIPending(db, owner) {
  const rows = db.prepare(`WITH holds AS (
    SELECT model,reserved,CASE WHEN json_valid(streamEvidence) THEN streamEvidence END AS evidence
    FROM mobile_byok_usage WHERE owner=? AND provider='openai-direct' AND cost IS NULL
  ), observed AS (
    SELECT model,reserved,CASE WHEN json_extract(evidence,'$.schema')='openai-unverified-v3'
      AND coalesce(json_extract(evidence,'$.blocked'),0)=0
      AND json_type(evidence,'$.usage.input')='integer' AND json_type(evidence,'$.usage.output')='integer'
      AND json_extract(evidence,'$.usage.input')>=0 AND json_extract(evidence,'$.usage.output')>=0
      THEN json_extract(evidence,'$.usage') END AS usage FROM holds
  )
  SELECT model,sum(reserved) reserved,
    CASE WHEN count(usage)=count(*) THEN sum(json_extract(usage,'$.input')) END input,
    CASE WHEN count(usage)=count(*) THEN sum(json_extract(usage,'$.output')) END output
  FROM observed GROUP BY model ORDER BY reserved DESC,model`).all(owner);
  if (!rows.length) return undefined;
  return rows.map(({model,reserved,input,output}) => ({
    model,reserved:amount(reserved),input:amount(input),output:amount(output),
    tokens:input == null || output == null ? null : amount(input + output),
  }));
}

// Only the per-provider StartupBot admission ceiling, never prepaid credit or tokens.
export function personalQuota(db, owner, checkedAt, disabled) {
  const resetsAt = (Math.floor(checkedAt / 86400000) + 1) * 86400000;
  // Only complete pairs contribute to the token lower bound. A settled refusal can have no usage.
  const totals = disabled ? [] : db.prepare(`WITH calls AS (
    SELECT provider,input,output,
      (typeof(input)='integer' AND input>=0 AND typeof(output)='integer' AND output>=0) AS measured
    FROM mobile_byok_usage WHERE owner=? AND provider IN ('openrouter','openai-direct')
      AND created>=? AND created<? AND cost IS NOT NULL
  ) SELECT provider,count(*) AS calls,sum(measured) AS measured,
    sum(input) FILTER (WHERE measured) AS input,sum(output) FILTER (WHERE measured) AS output
    FROM calls GROUP BY provider`).all(owner, resetsAt - 86400000, resetsAt);
  const engines = disabled ? [] : ["openrouter", "openai-direct"].flatMap(engine => {
    const {settled, pending, carried} = personalUsage(db, owner, engine, checkedAt);
    const row = totals.find(part => part.provider === engine);
    if (!row && !pending && !carried) return [];
    const {input, output} = metrics(null, row?.input, row?.output);
    const reserved = pending + carried;
    const available = Math.max(0, personalDailyMicros - settled - reserved);
    return [{
      engine, name: engine === "openrouter" ? "OpenRouter" : "OpenAI", driver: "byok",
      window: "utc", resetsAt, blocked: available === 0, usedPercent: Math.min(100, 100 * (settled + reserved) / personalDailyMicros),
      available, cap: personalDailyMicros, reserved, input, output,
      partial: !!row && row.measured > 0 && row.measured < row.calls,
    }];
  });
  return {account: owner, unit: "microUSD", checkedAt, engines};
}
