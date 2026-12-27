// Only the sealed pending cookie selects the recipient and grant. This path
// neither forwards browser cookies nor accepts an issuer or URL from the UI.
export async function approveEmail(account, grant, input, json, fail) {
  const { method, value, factor, proof, language } = input;
  if (!["send-code","confirm","password"].includes(method)) return fail(400,"Invalid sign-in");
  const headers = {"x-inbox-language": language === "vi" ? "vi" : "en"};
  if (method !== "confirm") {
    if (typeof proof !== "string" || !/^[!-~]{1,2048}$/.test(proof)) return fail(403, "Verification required");
    headers["x-startupbot-challenge"] = proof;
  }
  const body = { email:grant.email,device:grant.code,secret:grant.secret };
  // Retain the same invitation for the email challenge, resend and confirmation.
  if (grant.ref && method !== "password") body.ref = grant.ref;
  if (method === "confirm") {
    if (typeof value !== "string" || !/^[0-9]{8}$/.test(value)) return fail(400,"Invalid code");
    body.otp = value;
  }
  if (method === "password") {
    if (typeof value !== "string" || !value || value.length > 128) return fail(400,"Invalid credentials");
    body.password = value;
  }
  if (method !== "send-code" && factor !== undefined) {
    if (typeof factor !== "string" || !/^[!-~]{6,128}$/.test(factor)) return fail(400,"Invalid code");
    body.code = factor;
  }
  try {
    const res = await account("/api/auth/mobile/" + method, body, null, headers);
    if (method === "send-code" && res.status === 503) return fail(503, "Verification unavailable");
    if (res.status !== 200 || res.redirected)
      return fail([400,401,403,410,429].includes(res.status) ? res.status : 502, "Sign-in unavailable");
    const reply = await res.json();
    if (method === "send-code") {
      if (reply?.success === true) return json({sent:true});
    } else {
      if (reply?.challenge === "totp" && reply.ok === undefined) return json({factor:true});
      if (reply?.ok === true && reply.challenge === undefined) return json({approved:true});
    }
  } catch { /* A request with an unknown result must not be sent twice. */ }
  return fail(502, "Sign-in unavailable");
}
