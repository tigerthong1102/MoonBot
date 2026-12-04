import { digest, Fault } from "./ledger.mjs";
import { personalUsage } from "./mobile-byok-ledger.mjs";
import { openAIPriceSnapshot, requirePinnedOpenAIPrice } from "./mobile-openai-policy.mjs";
import { openAITextFingerprint } from "./mobile-openai-direct.mjs";
import { sendOpenAIText } from "./mobile-openai-transport.mjs";

const conflict = () => { throw new Fault(409,"openai_admission_conflict"); };

export function quoteOpenAI(policy,current,messages) {
  const price = openAIPriceSnapshot(policy,current);
  const config = {enabled:true,model:policy.model,maxOutput:Number(policy.maxOutput),policyHash:price.policyHash};
  const fingerprint = openAITextFingerprint(config,current,messages);
  return {price,config,fingerprint};
}

export async function dispatchOpenAI({ledger,policy,current,messages,fingerprint,key,project,signal,http,admit,onDelta}) {
  current = structuredClone(current);
  messages = structuredClone(messages);
  const {db} = ledger;
  const {owner,id,provider,keyHash,model,sessionProof} = current;
  const {price,config,fingerprint:expected} = quoteOpenAI(policy,current,messages);
  if (typeof project !== "string" || !/^proj_[A-Za-z0-9_-]{1,100}$/.test(project) || fingerprint !== expected || typeof key !== "string" || !/^[A-Za-z0-9_-]{1,512}$/.test(key) ||
      digest(key) !== keyHash || !(signal instanceof AbortSignal) || signal.aborted ||
      typeof http !== "function" || typeof onDelta !== "function") conflict();

  const record = usage => JSON.stringify({schema:"openai-unverified-v1",project,fingerprint,usage});
  ledger.tx(() => {
    ledger.assertRequestPayer(owner,id,provider);
    ledger.assertPersonalRetry(owner,id,provider,keyHash,fingerprint);
    const now = Date.now();
    const recent = db.prepare("SELECT count(*) AS n FROM mobile_byok_usage WHERE owner=? AND provider=? AND created>=?")
      .get(owner,provider,now-60000).n;
    if (recent >= 10) throw new Fault(429,"account_rate_limit");
    const {settled,pending,carried} = personalUsage(db,owner,provider,now);
    if (settled+pending+carried+price.ceilingMicros > 250000) throw new Fault(429,"provider_daily_limit");
    db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,provider,policy,sessionProof,streamEvidence) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(owner,id,now,model,keyHash,price.ceilingMicros,provider,price.policy,sessionProof,record(null));
    if (admit() !== true || signal.aborted) conflict();
    requirePinnedOpenAIPrice(db,policy,current,price.policyHash);
  });

  function evidence(generation,usage=null) {
    ledger.tx(() => {
      if (db.prepare("SELECT 1 FROM mobile_byok_usage WHERE provider=? AND generation=? AND (owner<>? OR id<>?)")
        .get(provider,generation,owner,id)) conflict();
      const saved = db.prepare(`UPDATE mobile_byok_usage SET generation=?,streamEvidence=?
        WHERE owner=? AND id=? AND provider=? AND policy=? AND cost IS NULL AND (generation IS NULL OR generation=?)`)
        .run(generation,record(usage),owner,id,provider,price.policy,generation);
      if (saved.changes !== 1) conflict();
    });
  }
  let recorded = false;
  const result = await sendOpenAIText({config,current,messages,admittedFingerprint:fingerprint,key,project,http,signal,
    onDelta(delta,abort) {
      if (!recorded) {
        evidence(delta.generation);
        recorded = true;
      }
      return onDelta(delta,abort);
    }});
  evidence(result.generation,result.usage);
  if (result.usage.input > JSON.parse(price.policy).maxInput) throw new Fault(503,"openai_direct_outcome_unknown");
  return result;
}
