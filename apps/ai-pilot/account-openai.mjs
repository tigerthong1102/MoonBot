// Private account pilot. This configuration is never returned to the client.
import {createPublicKey, verify} from "node:crypto";
import {digest, Fault} from "./ledger.mjs";

export const hostedModel = "gpt-4o-mini-2024-07-18";
export const hostedRevision = "personal-4om-v1";
export const hostedContext = "current-and-up-to-four-recent-turns";
const hostedTerms = Object.freeze({
  enabled:true, revision:hostedRevision, provider:"openai-direct", model:hostedModel,
  tier:"default", currency:"USD", maxInput:"128000", maxOutput:"1536",
  usdPerMillion:Object.freeze({input:"0.15",cached:"0.075",output:"0.60"})
});

// An operator can bind a credential to one account and one server-created chat.
// The price registry is separate. Possession of a credential cannot enable a tariff.
export function accountOpenAI(secret, trustedPoints = []) {
  if (!secret) return;
  let binding;
  try { binding = JSON.parse(secret); }
  catch { throw new Error("Invalid personal provider binding"); }
  const {accountHash,thread,key,project,keyHash} = binding ?? {};
  if (![accountHash,keyHash].every(x=>typeof x==="string" && /^[a-f0-9]{64}$/.test(x)) ||
      typeof thread!=="string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(thread) ||
      typeof project!=="string" || !/^proj_[A-Za-z0-9_-]{1,100}$/.test(project) ||
      typeof key!=="string" || !/^sk-proj-[A-Za-z0-9_-]{1,500}$/.test(key) || digest(key)!==keyHash)
    throw new Error("Invalid personal provider binding");
  // Only the operator supplies these uncompressed P-256 points. No API can
  // enroll a signer. Empty pins preserve history but never allow a paid send.
  if (!Array.isArray(trustedPoints) || trustedPoints.length>8)
    throw new Error("Invalid personal approval configuration");
  const signers = trustedPoints.map(point=>{
    const bytes = typeof point==="string" && Buffer.from(point,"base64");
    if (!bytes || bytes.length!==65 || bytes[0]!==4 || bytes.toString("base64")!==point)
      throw new Error("Invalid personal approval key");
    return createPublicKey({format:"jwk",key:{kty:"EC",crv:"P-256",
      x:bytes.subarray(1,33).toString("base64url"),y:bytes.subarray(33).toString("base64url")}});
  });
  function approvedKey(approval,expected) {
    const {time,signature}=approval ?? {};
    const now=Math.floor(Date.now()/1000);
    if (typeof time==="string" && /^[0-9]{10}$/.test(time) && Number(time)<=now+10 && Number(time)>=now-90 &&
        typeof signature==="string" && signature.length<=100 && /^[A-Za-z0-9+/]+={0,2}$/.test(signature)) {
      const message=Buffer.from("startupbot-personal-v1:"+time+":"+expected);
      const proof=Buffer.from(signature,"base64");
      if (signers.some(signer=>verify("sha256",message,signer,proof))) return key;
    }
    throw new Fault(403,"device_approval_required");
  }
  const matches = (owner,id) => thread===id && typeof owner==="string" &&
    digest("startupbot-owner-v1:"+owner)===accountHash;
  return Object.freeze({
    matches,
    selection(owner,id) {
      if (matches(owner,id)) return {provider:"openai-direct",payer:"personal",modelReadOnly:true,
        modelSelection:{instanceId:"openai-personal",model:hostedModel}};
    },
    resolve(owner,id,body,send) {
      if (!matches(owner,id) || !body || Object.hasOwn(body,"key") || body.storedKey!==true)
        throw new Fault(404,"provider_disabled");
      const {storedKey:_storedKey,approval,...fields}=body;
      if (!signers.length || (!send && approval!==undefined)) throw new Fault(403,"device_approval_required");
      return {profile:{owner,project,keyHash,contextTokens:128000,policy:hostedTerms,hosted:true,
        approvedKey:expected=>approvedKey(approval,expected)},body:fields};
    }
  });
}

export function personalMessages(db, owner, thread, prompt) {
  const messages=[{role:"user",content:prompt}];
  let bytes=Buffer.byteLength(prompt);
  const rows=db.prepare(`SELECT t.prompt,t.answer FROM mobile_turns t
    JOIN mobile_byok_usage u ON u.owner=t.owner AND u.id=t.id
    WHERE t.owner=? AND t.thread=? AND u.provider='openai-direct' AND t.state='complete'
    ORDER BY t.created DESC,t.rowid DESC LIMIT 4`).all(owner,thread);
  for (const row of rows) {
    bytes+=Buffer.byteLength(row.prompt)+Buffer.byteLength(row.answer);
    if (bytes>16384) break;
    messages.unshift({role:"user",content:row.prompt},{role:"assistant",content:row.answer});
  }
  return messages;
}
