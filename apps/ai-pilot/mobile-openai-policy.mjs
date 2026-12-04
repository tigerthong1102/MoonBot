import { digest, Fault } from "./ledger.mjs";

const invalid = () => { throw new Fault(409, "openai_policy_unavailable"); };
const conflict = () => { throw new Fault(409, "openai_policy_conflict"); };
const identifier = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const scale = 1_000_000_000n;

function fields(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value,key))) invalid();
}

function tokens(value, limit) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,15}$/.test(value) || BigInt(value) > BigInt(limit)) invalid();
  return Number(value);
}

function rate(value) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,9})?$/.test(value)) invalid();
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * scale + BigInt(fraction.padEnd(9,"0"));
}

export function openAIPriceSnapshot(config, turn) {
  fields(config, ["enabled","revision","provider","model","tier","currency","maxInput","maxOutput","usdPerMillion"]);
  fields(config.usdPerMillion, ["input","cached","output"]);
  fields(turn, ["owner","thread","id","provider","payer","model","sessionProof","keyHash"]);
  if (config.enabled !== true || config.provider !== "openai-direct" || turn.provider !== config.provider ||
      turn.payer !== "personal" || config.currency !== "USD" || config.tier !== "default" ||
      config.model !== turn.model || ![config.revision,turn.model,turn.owner,turn.thread,turn.id].every(identifier) ||
      !hash(turn.sessionProof) || !hash(turn.keyHash)) invalid();
  const maxInput = tokens(config.maxInput, Number.MAX_SAFE_INTEGER);
  const maxOutput = tokens(config.maxOutput, 4096);
  const input = rate(config.usdPerMillion.input);
  const cached = rate(config.usdPerMillion.cached);
  const output = rate(config.usdPerMillion.output);
  if (!input || !output || cached > input) invalid();

  // USD per million tokens equals microUSD per token. Round up once, assuming no cache hits.
  const ceiling = (BigInt(maxInput)*input + BigInt(maxOutput)*output + scale-1n) / scale;
  if (ceiling > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
  const policy = JSON.stringify({
    schema:"openai-text-price-v1", revision:config.revision, provider:turn.provider, payer:turn.payer,
    owner:turn.owner, thread:turn.thread, id:turn.id, sessionProof:turn.sessionProof, keyHash:turn.keyHash,
    model:turn.model, tier:config.tier, currency:config.currency, maxInput, maxOutput,
    nanoUsdPerMillion:{input:String(input),cached:String(cached),output:String(output)}
  });
  return Object.freeze({policy,policyHash:digest(policy),ceilingMicros:Number(ceiling)});
}

export function requirePinnedOpenAIPrice(db, config, turn, expectedHash) {
  const snapshot = openAIPriceSnapshot(config,turn);
  if (!db.isTransaction || snapshot.policyHash !== expectedHash) conflict();
  const separateProof = db.prepare("PRAGMA table_info(mobile_byok_usage)").all().some(row => row.name === "sessionProof");
  const match = db.prepare(`SELECT 1 FROM mobile_byok_usage
    WHERE owner=? AND id=? AND provider=? AND model=? AND keyHash=? AND policy=? AND reserved=? AND cost IS NULL
    ${separateProof ? "AND sessionProof=?" : ""}`)
    .get(turn.owner,turn.id,turn.provider,turn.model,turn.keyHash,snapshot.policy,snapshot.ceilingMicros,
      ...(separateProof ? [turn.sessionProof] : []));
  if (!match) conflict();
  return snapshot;
}
