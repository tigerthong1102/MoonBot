import { cleanEmail } from "./cloud-signin.mjs";
import { personalInboxOrigin } from "./startupbot-identity.mjs";

export function sharedIssuer(value) {
  if (!value) return null;
  const origin = personalInboxOrigin(value);
  if (!origin || /(^|\.)openmausbot\.com\.?$/i.test(new URL(origin).hostname)) throw Error("Invalid StartupBot account origin");
  return origin;
}

// The mobile gateway and desktop use the same issuer, with independent sessions.
// Keep cookies in an isolated main-process partition, never in a renderer.
export function sharedAccount(issuer, partition) {
  const origin = sharedIssuer(issuer);
  if (!origin) throw Error("Missing StartupBot account origin");
  let busy = false;
  async function request(path, body) {
    return partition().fetch(origin + "/api/auth/" + path, {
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

  async function auth(raw, code) {
    const email = cleanEmail(raw);
    if (!email || (code !== undefined && (typeof code !== "string" || !/^\d{8}$/.test(code)))) return "invalid";
    if (busy) return "limited";
    busy = true;
    try {
      if (await profile()) return "invalid";
      const response = code === undefined
        ? await request("email-otp/send-verification-otp", { email, type: "sign-in" })
        : await request("sign-in/email-otp", { email, otp: code });
      if (response.status === 429) return "limited";
      if (!response.ok) return response.status >= 500 ? "unavailable" : "invalid";
      if (code !== undefined && (await profile().catch(() => null))?.email !== email) {
        await partition().clearStorageData({ storages: ["cookies"] });
        return "invalid";
      }
      return "ok";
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
      const response = await request("sign-out", {});
      if (!response.ok && response.status !== 401) throw Error("Sign-out failed");
      await partition().clearStorageData({ storages: ["cookies"] });
    } finally {
      busy = false;
    }
  }
  return { profile, auth, signOut };
}
