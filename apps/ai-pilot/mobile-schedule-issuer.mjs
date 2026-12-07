import { Fault } from "./ledger.mjs";

export function mobileScheduleIssuer(origin, http) {
  const base = new URL(origin).origin;
  async function call(path, body, token) {
    let response;
    try {
      response = await http(base + path, { method:"POST", headers:{ "content-type":"application/json", ...(token ? { authorization:`Bearer ${token}` } : {}) },
        body:JSON.stringify(body), redirect:"error", signal:AbortSignal.timeout(15000) });
    } catch { throw new Fault(503,"account_unavailable"); }
    if (!response.ok) throw new Fault(response.status === 401 || response.status === 403 ? 401 : 503,"account_unavailable");
    const value = await response.json().catch(() => null);
    if (!value || typeof value !== "object") throw new Fault(503,"account_unavailable");
    return value;
  }
  return {
    async issue(token) {
      const {proof,expiresAt} = await call("/v1/mobile-schedule-proof",{},token);
      if (typeof proof !== "string" || !proof.length || proof.length > 4096 || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw new Fault(503,"account_unavailable");
      return {proof,expiresAt};
    },
    async check(proof,owner) {
      if (typeof proof !== "string" || !proof.length || proof.length > 4096) return false;
      const value = await call("/v1/mobile-schedule-proof/check",{proof});
      return value.owner === owner && value.active === true;
    }
  };
}
