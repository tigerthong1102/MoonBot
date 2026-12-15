import { validDeviceGrant } from "./control-plane-client.mjs";
import { cleanEmail } from "./cloud-signin.mjs";
import { personalInboxOrigin } from "./startupbot-identity.mjs";

export function sharedIssuer(value) {
  if (!value) return null;
  const origin = personalInboxOrigin(value);
  if (!origin || /(^|\.)openmausbot\.com\.?$/i.test(new URL(origin).hostname)) throw Error("Invalid StartupBot account origin");
  return origin;
}

// Keep cookies in an isolated main-process partition, never in a renderer.
export function sharedAccount(issuer, partition) {
  const origin = sharedIssuer(issuer);
  if (!origin) throw Error("Missing StartupBot account origin");
  let busy = false, pending;
  async function request(path, body) {
    return partition().fetch(origin + (path.startsWith("/") ? path : "/api/auth/" + path), {
      credentials: "include", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000),
      ...(body && { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
  }

  async function profile() {
    if (!(await partition().cookies.get({ url: origin })).length) return null;
    const response = await request("get-session");
    if (response.status === 401) return null;
    if (!response.ok) throw Error("Account unavailable");
    const data = await response.json();
    if (data === null) return null;
    const user = data?.user;
    const email = cleanEmail(user?.email);
    if (!email || user.emailVerified !== true || typeof user.id !== "string" ||
      !user.id || data.session?.userId !== user.id) throw Error("Invalid account session");
    return { email, username: null, usernameRequired: false };
  }

  async function verifySession(email) {
    if ((await profile().catch(() => null))?.email === email) return "ok";
    await partition().clearStorageData({ storages: ["cookies"] });
    return "invalid";
  }

  async function device(raw, code) {
    const email = cleanEmail(raw);
    if (!email || (code !== undefined && (!pending || pending.email !== email || pending.code !== code))) return "invalid";
    if (busy) return "limited";
    busy = true;
    try {
      if (await profile()) return "invalid";
      if (code === undefined) pending = undefined;
      const response = code === undefined
        ? await request("/v1/device/start", { email })
        : await request("/v1/device/poll", { code, secret: pending.secret });
      if (response.status === 429) return "limited";
      if (response.status === 202 && code !== undefined) return "pending";
      if (response.status !== 200) return response.status === 410 ? "invalid" : "unavailable";
      if (code === undefined) {
        const grant = await response.json();
        if (!validDeviceGrant(grant)) return "unavailable";
        pending = { code: grant.code, secret: grant.secret, email };
        return { code: grant.code };
      }
      pending = undefined;
      return await verifySession(email);
    } catch {
      return "unavailable";
    } finally {
      busy = false;
    }
  }

  function browserURL(code) {
    if (code === undefined) return origin + "/account";
    if (!pending || code !== pending.code) throw Error("Invalid device");
    return origin + "/account#code=" + code;
  }

  async function auth(raw, code) {
    const email = cleanEmail(raw);
    if (!email || (code !== undefined && (typeof code !== "string" || !/^\d{8}$/.test(code)))) return "invalid";
    if (busy) return "limited";
    busy = true;
    try {
      if (await profile()) return "invalid";
      pending = undefined;
      const response = code === undefined
        ? await request("email-otp/send-verification-otp", { email, type: "sign-in" })
        : await request("sign-in/email-otp", { email, otp: code });
      if (response.status === 429) return "limited";
      if (!response.ok) return response.status >= 500 ? "unavailable" : "invalid";
      return code === undefined ? "ok" : await verifySession(email);
    } catch {
      return "unavailable";
    } finally {
      busy = false;
    }
  }

  async function signOut() {
    if (busy) throw Error("Account busy");
    busy = true;
    try {
      pending = undefined;
      const response = await request("sign-out", {});
      if (!response.ok && response.status !== 401) throw Error("Sign-out failed");
      await partition().clearStorageData({ storages: ["cookies"] });
    } finally {
      busy = false;
    }
  }
  return { profile, auth, signOut, device, browserURL };
}
