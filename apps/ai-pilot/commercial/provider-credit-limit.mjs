import { Fault } from "../ledger.mjs";

const patches = new WeakMap();

// Only an exact, durably staged grant and key can authorize a limit write.
// The object is consumed synchronously at the transport boundary.
export async function sendCreditLimit(s, api, grantId, hash, micros) {
  const path = "keys/" + hash;
  if (!Number.isSafeInteger(micros) || micros <= 0 || !/^[a-f0-9]{64}$/.test(hash) ||
      s.run(`UPDATE credit_caps SET dispatched=1
         WHERE grantId=? AND hash=? AND requested=? AND dispatched=0 AND EXISTS (
           SELECT 1 FROM ai_keys k JOIN grants g ON g.id=k.grantId
           WHERE k.grantId=credit_caps.grantId AND g.owner=credit_caps.owner AND g.end=credit_caps.expires
             AND k.hash=credit_caps.hash AND k.cap=credit_caps.cap AND k.workspace=credit_caps.workspace
             AND k.state='ready' AND g.end>? AND credit_caps.requested>=g.credits)`,
      grantId, hash, micros, Date.now()).changes !== 1)
    throw new Fault(409, "credit_cap_review");
  const body = Object.freeze({ limit: micros / 1000000 });
  patches.set(body, path);
  try { return await api(path, body, "PATCH"); }
  finally { patches.delete(body); }
}

export function consumeCreditLimit(path, body) {
  return patches.get(body) === path && patches.delete(body);
}
