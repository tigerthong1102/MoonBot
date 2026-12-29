// Same limited chat approval as iOS and Android. A gateway cannot choose
// the origin that receives the password or verification codes.
export const accountGateway = "https://startupbot-mobile-pilot.startupbot-pilot-038904.workers.dev";
export const accountIssuer = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev";

export function inAppSignIn({http, check, signal, language}) {
  let pending;
  const clear = () => { pending = undefined; };

  async function post(path, grant, fields, needsCheck) {
    const headers = {origin:accountIssuer, "content-type":"application/json",
      "x-inbox-language":language?.startsWith("vi") ? "vi" : "en"};
    if (needsCheck) {
      const proof = await check(signal);
      if (typeof proof !== "string" || !/^[!-~]{1,2048}$/.test(proof)) throw Error("verification");
      headers["x-startupbot-challenge"] = proof;
    }
    signal.throwIfAborted();
    const url = accountIssuer + "/api/auth/mobile/" + path;
    let response;
    try {
      response = await http(url, {
        method:"POST", redirect:"error", credentials:"omit", cache:"no-store", headers,
        signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),
        body:JSON.stringify({email:grant.email, device:grant.code, secret:grant.secret, ...fields}),
      });
    } catch {
      signal.throwIfAborted();
      // The server may have completed the request. Never send it twice.
      return null;
    }
    signal.throwIfAborted();
    if (response.redirected || response.url !== url) throw Error("verification");
    if (response.status === 410) { clear(); throw Error("deviceExpired"); }
    if (response.status === 429) throw Error("signInLimited");
    if (path === "send-code" && response.status !== 200) throw Error("verification");
    if ([400,401].includes(response.status)) throw Error(fields.password && !fields.code ? "credentials" : "code");
    if (response.status === 408 || response.status >= 500) return null;
    if (response.status !== 200 || Number(response.headers.get("content-length")) > 65536) throw Error("verification");
    const text = await response.text().catch(() => null);
    signal.throwIfAborted();
    if (text === null) return null;
    if (text.length > 65536) throw Error("verification");
    const reply = JSON.parse(text);
    if (!reply || typeof reply !== "object" || Array.isArray(reply)) throw Error("verification");
    return reply;
  }

  async function start(email, method, acquire) {
    clear();
    if (!["password","email"].includes(method)) throw Error("invalid");
    const grant = await acquire(email);
    signal.throwIfAborted();
    const next = {email,method,code:grant.code,secret:grant.secret};
    let uncertain = false;
    if (method === "email") {
      const reply = await post("send-code",next,{},true);
      if (reply !== null && reply?.success !== true) throw Error("verification");
      uncertain = !reply;
    }
    pending = next;
    return {step:method,uncertain};
  }

  async function resend() {
    const grant = pending;
    if (!grant || grant.method !== "email" || grant.poll || grant.factor) throw Error("deviceExpired");
    const reply = await post("send-code", grant, {}, true);
    if (reply !== null && reply?.success !== true) throw Error("verification");
    return reply ? "email" : "uncertain";
  }

  async function confirm(input) {
    const grant = pending;
    if (!grant) throw Error("deviceExpired");
    if (grant.poll) return grant;
    const password = grant.method === "password";
    const value = input.value;
    if (typeof value !== "string" || (password ? !value.length || value.length > 128 : !/^\d{8}$/.test(value)))
      throw Error("invalid");
    const fields = password ? {password:value} : {otp:value};
    if (grant.factor) {
      if (typeof input.factor !== "string" || !/^[!-~]{6,128}$/.test(input.factor)) throw Error("code");
      fields.code = input.factor;
    }
    const reply = await post(password ? "password" : "confirm",grant,fields,password);
    if (reply?.challenge === "totp" && reply.ok === undefined) {
      grant.factor = true;
      return null;
    }
    if (reply !== null && (reply?.ok !== true || reply.challenge !== undefined)) throw Error("verification");
    grant.approved = reply?.ok === true;
    grant.poll = true;
    return grant;
  }
  return {start,confirm,resend,clear};
}
