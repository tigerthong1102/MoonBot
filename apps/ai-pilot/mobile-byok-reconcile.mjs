import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { parsePersonalJSON, personalCost } from "./mobile-byok-cost.mjs";
import { digest, Fault } from "./ledger.mjs";

const source = "openrouter-generation-v1";
const pending = () => new Fault(409,"byokUnconfirmed");
const count = n => Number.isSafeInteger(n) && n >= 0;
export const usageSession = session => digest(JSON.stringify(["byok-usage",session.hash]));

async function metadata(http, generation, bearer) {
  const url = "https://openrouter.ai/api/v1/generation?id=" + encodeURIComponent(generation);
  try {
    const response = await http(url,{method:"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000),
      headers:{authorization:"Bearer " + bearer,accept:"application/json"}});
    if (response.status !== 200 || response.redirected || (response.url && response.url !== url) ||
        response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      await response.body?.cancel();
      throw pending();
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 65536) throw pending();
      chunks.push(chunk);
    }
    return parsePersonalJSON(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)),"total_cost").data;
  } catch {
    throw pending();
  }
}

function evidence(data,row,owner) {
  const input = data?.native_tokens_prompt ?? data?.tokens_prompt;
  const output = data?.native_tokens_completion ?? data?.tokens_completion;
  const amount = personalCost(data);
  if (data?.id !== row.generation || data.external_user !== digest(owner) || data.model !== row.model ||
      data.is_byok !== false || data.streamed !== true || data.cancelled !== false || !["stop","length"].includes(data.finish_reason) ||
      !count(input) || !count(output) || !amount || amount.micros <= 0 ||
      (row.streamUSD !== null && row.streamUSD !== amount.decimal)) throw pending();
  const cost = amount.micros;
  const hash = digest(JSON.stringify([source,row.id,row.keyHash,data.external_user,data.id,data.model,
    data.is_byok,data.finish_reason,amount.decimal,input,output]));
  return {cost,input,output,hash};
}

export function personalReconciliation(db,settings,http) {
  const eligible = `FROM mobile_byok_usage u JOIN mobile_provider_keys k
    ON k.session=:session AND k.provider=u.provider AND k.keyHash=u.keyHash
    WHERE u.owner=:owner AND u.provider='openrouter' AND u.sessionProof=:proof
    AND length(u.generation) BETWEEN 1 AND 256
    AND (u.cost IS NOT NULL OR (u.upstreamByok IS NULL AND u.streamEvidence IS NULL
    AND NOT EXISTS (SELECT 1 FROM mobile_byok_usage other WHERE other.provider=u.provider AND other.generation=u.generation
      AND (other.owner<>u.owner OR other.id<>u.id))
    AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.generation=u.generation)
    AND NOT EXISTS (SELECT 1 FROM mobile_turns t WHERE t.owner=u.owner AND t.id=u.id AND t.state IN ('running','stopping'))))`;
  const candidates = db.prepare(`SELECT u.id,u.created,u.model,u.reserved ${eligible} AND u.cost IS NULL
    AND (u.reviewToken IS NULL OR u.reviewUntil<=:now) ORDER BY u.created,u.id`);
  const unresolved = db.prepare(`SELECT 1 ${eligible} AND u.id=:id AND u.cost IS NULL`);
  const lookup = db.prepare(`SELECT u.*,k.sealed ${eligible} AND u.id=:id`);
  const bound = `owner=:owner AND id=:id AND provider='openrouter' AND keyHash=:key AND sessionProof=:proof
    AND generation=:generation AND model=:model AND cost IS NULL`;
  // A stalled metadata read could still report an upstream key. Only the later issuer check may expire.
  const claim = db.prepare(`UPDATE mobile_byok_usage SET reviewToken=:token,reviewUntil=NULL WHERE ${bound}
    AND (reviewToken IS NULL OR reviewUntil<=:now)`);
  const validating = db.prepare(`UPDATE mobile_byok_usage SET reviewUntil=:until WHERE ${bound} AND reviewToken=:token`);
  const release = db.prepare("UPDATE mobile_byok_usage SET reviewToken=NULL,reviewUntil=NULL WHERE owner=? AND id=? AND reviewToken=?");
  const upstream = db.prepare(`UPDATE mobile_byok_usage SET upstreamByok=1,reviewToken=NULL,reviewUntil=NULL
    WHERE ${bound} AND reviewToken=:token`);
  const update = db.prepare(`UPDATE mobile_byok_usage SET cost=:cost,input=:input,output=:output,upstreamByok=0,
    reconciledAt=:now,evidenceSource=:source,evidenceHash=:hash WHERE ${bound} AND reviewToken=:token AND reviewUntil>:now
    AND upstreamByok IS NULL AND streamEvidence IS NULL`);
  const scope = session => ({owner:session.owner,session:session.hash,proof:usageSession(session)});
  const enabled = () => settings.openRouterOAuth === true;
  function list(session) {
    return enabled() ? candidates.all({...scope(session),now:Date.now()}) : [];
  }
  function current(session,id) {
    const row = enabled() && lookup.get({...scope(session),id});
    if (!row) throw pending();
    const bearer = session.open("openrouter-key",row.sealed);
    if (digest(bearer) !== row.keyHash) throw pending();
    return {row,bearer};
  }
  function receipt(row) {
    if (row.evidenceSource !== source || !row.evidenceHash || !row.reconciledAt || !count(row.cost)) throw pending();
    return {id:row.id,costMicros:row.cost,reconciledAt:row.reconciledAt};
  }
  async function reconcile(session,id,withSession,verifyIssuer) {
    const token = randomUUID();
    const {row,bearer,binding} = withSession(() => {
      const {row,bearer} = current(session,id);
      if (row.cost !== null) return {row};
      const binding = {owner:session.owner,id,key:row.keyHash,proof:row.sessionProof,generation:row.generation,model:row.model};
      if (!claim.run({...binding,token,now:Date.now()}).changes) throw pending();
      return {row,bearer,binding};
    });
    if (row.cost !== null) return receipt(row);
    let releaseClaim = true;
    try {
      const data = await metadata(http,row.generation,bearer);
      // A provider warning only blocks settlement. Persist it even if the issuer has gone offline.
      if (data?.id === row.generation && data.is_byok === true) {
        releaseClaim = false;
        upstream.run({...binding,token});
        throw pending();
      }
      const proof = evidence(data,row,session.owner);
      if (!validating.run({...binding,token,until:Date.now()+60000}).changes) throw pending();
      await verifyIssuer();
      return withSession(() => {
        const fresh = current(session,id).row;
        if (fresh.created !== row.created || fresh.reserved !== row.reserved || fresh.policy !== row.policy ||
            fresh.streamUSD !== row.streamUSD) throw pending();
        if (update.run({...binding,...proof,token,source,now:Date.now()}).changes !== 1) throw pending();
        return receipt(current(session,id).row);
      });
    } finally {
      if (releaseClaim) release.run(session.owner,id,token);
    }
  }
  let background = 0;
  async function afterCompletion(session,id,withSession,verifyIssuer) {
    if (background >= 4 || !enabled()) return;
    const ready = () => enabled() && withSession(() => unresolved.get({...scope(session),id}));
    if (!ready()) return;
    background++;
    try {
      await delay(1000,undefined,{ref:false});
      if (!ready()) return;
      await verifyIssuer();
      await reconcile(session,id,withSession,verifyIssuer);
    } finally {
      background--;
    }
  }
  return {list,reconcile,afterCompletion};
}
