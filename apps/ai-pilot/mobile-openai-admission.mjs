import { digest, Fault } from "./ledger.mjs";
import { personalUsage, personalDailyMicros } from "./mobile-byok-ledger.mjs";
import { openAIPriceSnapshot, requirePinnedOpenAIPrice } from "./mobile-openai-policy.mjs";
import { openAITextFingerprint } from "./mobile-openai-direct.mjs";
import { reviewedOpenAISpec } from "./mobile-openai-specs.mjs";
import { sendOpenAIText } from "./mobile-openai-transport.mjs";

const conflict = () => { throw new Fault(409,"openai_admission_conflict"); };

export function quoteOpenAI(policy,current,messages,project) {
  const price = openAIPriceSnapshot(policy,current);
  const spec = reviewedOpenAISpec(policy.model,policy.revision,project);
  const now = Date.now();
  if (!spec || typeof project !== "string" || !/^proj_[A-Za-z0-9_-]{1,100}$/.test(project) ||
      spec.project !== project || typeof spec.tariff !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(spec.tariff) ||
      spec.model !== policy.model || spec.revision !== policy.revision ||
      spec.tier !== policy.tier || spec.currency !== policy.currency ||
      !Number.isSafeInteger(spec.validFrom) || !Number.isSafeInteger(spec.expiresAt) ||
      now < spec.validFrom || now >= spec.expiresAt ||
      !Number.isSafeInteger(spec.contextTokens) || String(spec.contextTokens) !== policy.maxInput ||
      !Number.isSafeInteger(spec.maxOutput) || Number(policy.maxOutput) > spec.maxOutput ||
      !["input","cached","output"].every(k => spec.usdPerMillion?.[k] === policy.usdPerMillion[k]))
    throw new Fault(409,"openai_snapshot_unverified");
  const specHash = digest(JSON.stringify(spec));
  const config = {enabled:true,model:policy.model,maxOutput:Number(policy.maxOutput),
    policyHash:digest(JSON.stringify([price.policyHash,specHash]))};
  const fingerprint = openAITextFingerprint(config,current,messages);
  const tariff = {id:spec.tariff,validFrom:spec.validFrom,expiresAt:spec.expiresAt};
  return {price,config,fingerprint,specHash,tariff};
}

export function checkOpenAIExposure(ledger,current,fingerprint,reserve) {
  const {owner,id,provider,keyHash} = current;
  const {db} = ledger;
  if (!db.isTransaction) conflict();
  ledger.assertRequestPayer(owner,id,provider);
  ledger.assertPersonalRetry(owner,id,provider,keyHash,fingerprint);
  if (db.prepare(`SELECT 1 FROM mobile_byok_usage WHERE owner=? AND provider=? AND cost IS NULL AND
    (json_extract(streamEvidence,'$.schema') IS NOT 'openai-unverified-v3' OR
     json_extract(streamEvidence,'$.specHash') IS NULL OR json_extract(streamEvidence,'$.blocked')=1 OR
     json_extract(streamEvidence,'$.usage.input')>json_extract(policy,'$.maxInput') OR
     json_extract(streamEvidence,'$.usage.output')>json_extract(policy,'$.maxOutput')) LIMIT 1`)
    .get(owner,provider)) throw new Fault(409,"provider_review_required");
  const now = Date.now();
  const recent = db.prepare("SELECT count(*) AS n FROM mobile_byok_usage WHERE owner=? AND provider=? AND created>=?")
    .get(owner,provider,now-60000).n;
  if (recent >= 10) throw new Fault(429,"account_rate_limit");
  const {settled,pending,carried} = personalUsage(db,owner,provider,now);
  if (settled+pending+carried+reserve > personalDailyMicros) throw new Fault(429,"provider_daily_limit");
  return now;
}

export async function dispatchOpenAI({ledger,policy,current,messages,fingerprint,key,project,signal,http,admit,beforeDispatch,onDelta}) {
  current = structuredClone(current);
  messages = structuredClone(messages);
  const {db} = ledger;
  const {owner,id,provider,keyHash,model,sessionProof} = current;
  const {price,config,specHash,tariff,fingerprint:expected} = quoteOpenAI(policy,current,messages,project);
  if (typeof project !== "string" || !/^proj_[A-Za-z0-9_-]{1,100}$/.test(project) || fingerprint !== expected || typeof key !== "string" || !/^[A-Za-z0-9_-]{1,512}$/.test(key) ||
      digest(key) !== keyHash || !(signal instanceof AbortSignal) || signal.aborted ||
      typeof http !== "function" || typeof onDelta !== "function") conflict();

  const evidence = {schema:"openai-unverified-v3",specHash,project,tariff,fingerprint,usage:null,observations:[]};
  const limits = JSON.parse(price.policy);
  ledger.tx(() => {
    const now = checkOpenAIExposure(ledger,current,fingerprint,price.ceilingMicros);
    db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,provider,policy,sessionProof,streamEvidence) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(owner,id,now,model,keyHash,price.ceilingMicros,provider,price.policy,sessionProof,JSON.stringify(evidence));
    if (admit() !== true || signal.aborted) conflict();
    requirePinnedOpenAIPrice(db,policy,current,price.policyHash);
    if (quoteOpenAI(policy,current,messages,project).fingerprint !== expected) conflict();
  });

  function persist(generation,observation) {
    ledger.tx(() => {
      const collision = generation && db.prepare("SELECT 1 FROM mobile_byok_usage WHERE provider=? AND generation=? AND (owner<>? OR id<>?)")
        .get(provider,generation,owner,id);
      if (observation) {
        evidence.observations.push(observation);
        if (observation.usage) evidence.usage=observation.usage;
        if (observation.invalid || observation.input>limits.maxInput || observation.output>limits.maxOutput)
          evidence.blocked=true;
      }
      if (collision) {
        evidence.blocked=true;
        evidence.conflictingGeneration=generation;
      }
      const saved = db.prepare(`UPDATE mobile_byok_usage SET generation=coalesce(generation,?),streamEvidence=?
        WHERE owner=? AND id=? AND provider=? AND policy=? AND cost IS NULL`)
        .run(collision ? null : generation ?? null,JSON.stringify(evidence),owner,id,provider,price.policy);
      if (saved.changes !== 1) conflict();
    });
    if (evidence.blocked) conflict();
  }
  let recorded = false, attempted = false;
  try {
    return await sendOpenAIText({config,current,messages,admittedFingerprint:fingerprint,key,project,signal,
      http(url,init) {
        if (beforeDispatch && beforeDispatch() !== true) conflict();
        if (quoteOpenAI(policy,current,messages,project).fingerprint !== expected ||
            signal.aborted || init.signal.aborted || Date.now() >= tariff.expiresAt) conflict();
        attempted = true;
        return http(url,init);
      },
      observeEvidence(observation) { persist(observation.generation,observation); },
      onDelta(delta,abort) {
        if (!recorded) {
          persist(delta.generation);
          recorded = true;
        }
        return onDelta(delta,abort);
      }});
  } catch (error) {
    if (attempted) throw error;
    const proof = JSON.stringify({...evidence,outcome:"not-dispatched"});
    ledger.tx(() => {
      const saved = db.prepare(`UPDATE mobile_byok_usage SET cost=0,streamEvidence=?,evidenceSource='local-not-dispatched',
        evidenceHash=?,reconciledAt=? WHERE owner=? AND id=? AND provider=? AND policy=? AND streamEvidence=?
        AND cost IS NULL AND generation IS NULL`)
        .run(proof,digest(proof),Date.now(),owner,id,provider,price.policy,JSON.stringify(evidence));
      if (saved.changes !== 1) conflict();
    });
    throw new Fault(409,"openai_not_dispatched");
  }
}
