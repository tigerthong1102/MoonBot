import { digest, Fault } from "./ledger.mjs";

const unavailable = () => { throw new Fault(503,"model_unavailable"); };

function price(source) {
  if (typeof source !== "string" || !/^(0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(source)) return null;
  const [coefficient,exponent = 0] = source.toLowerCase().split("e");
  const rate = Number(coefficient + "e" + (Number(exponent) + 6));
  if (!Number.isFinite(rate) || rate > 1e6 || (!rate && /[1-9]/.test(coefficient))) return null;
  return rate;
}

function policy(row, maxOutput) {
  const { pricing, architecture, top_provider:limits } = row;
  if (row.id.endsWith(":batch") || ![architecture?.input_modalities,architecture?.output_modalities]
      .every(modes => Array.isArray(modes) && modes.includes("text"))) return;
  const input = price(pricing?.prompt), output = price(pricing?.completion);
  const reasoning = price(pricing?.internal_reasoning ?? "0");
  if (input === null || output === null || reasoning === null || reasoning > output || price(pricing.request ?? "0") !== 0) return;
  const limit = limits?.max_completion_tokens ?? maxOutput;
  if (!Number.isSafeInteger(limit) || limit < 1) return;
  return {model:row.id,maxOutput:Math.min(limit,maxOutput),maxPromptUsdPerMillion:input,maxOutputUsdPerMillion:output};
}

export function personalModelRows(rows,maxOutput) {
  if (!Array.isArray(rows) || rows.length > 8192) unavailable();
  const unique = new Map();
  for (const row of rows) {
    if (typeof row?.id !== "string" || !/^[a-z0-9_.~:+/-]{1,256}$/i.test(row.id)) continue;
    const model = row.id;
    if (unique.has(model)) { unique.set(model,{model,unavailable:true}); continue; }
    unique.set(model,policy(row,maxOutput) ?? {model,unavailable:true});
  }
  return [...unique.values()];
}

export function personalCatalog(http,readKey) {
  const snapshots = new Map();
  async function list(session,maxOutput) {
    const key = readKey(session.hash);
    if (!key) throw new Fault(409,"provider_disconnected");
    const scope = digest(JSON.stringify([session.hash,key.keyHash,digest(key.sealed),maxOutput]));
    let snapshot = snapshots.get(session.hash);
    if (snapshot?.scope !== scope || snapshot.expires <= Date.now()) {
      const load = async () => {
        const response = await http("https://openrouter.ai/api/v1/models/user", {
          headers:{authorization:"Bearer " + session.open("openrouter-key",key.sealed)},
          redirect:"error",signal:AbortSignal.timeout(8000),
        });
        if (!response.ok) unavailable();
        const rows = personalModelRows((await response.json()).data,maxOutput);
        return rows.map(row => row.unavailable ? row : {...row,quote:digest(JSON.stringify([scope,row]))});
      };
      for (const [id,entry] of snapshots) if (entry.expires <= Date.now()) snapshots.delete(id);
      if (snapshots.size >= 128) snapshots.delete(snapshots.keys().next().value);
      snapshot = {scope,expires:Date.now()+60000,rows:load()};
      snapshots.set(session.hash,snapshot);
    }
    let rows;
    try { rows = await snapshot.rows; } catch {
      if (snapshot === snapshots.get(session.hash)) snapshots.delete(session.hash);
      unavailable();
    }
    if (snapshots.get(session.hash) !== snapshot || readKey(session.hash)?.keyHash !== key.keyHash)
      throw new Fault(409,"provider_conflict");
    return rows;
  }
  return {list,forget:session => snapshots.delete(session.hash)};
}
