import { desktopEmailLogin } from "./desktop-email-login.mjs";
import { accountIssuer } from "./account-sign-in.mjs";
import { createPaidPlanSession } from "./paid-plan-session.mjs";
import { createHash, randomUUID } from "node:crypto";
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
export function sharedAccount(issuer, partition, planCredentials) {
  const origin = sharedIssuer(issuer);
  if (!origin) throw Error("Missing StartupBot account origin");
  let busy = false, changingAccount = false, pending, sessionRevision = 0;
  const planSession = origin === accountIssuer && planCredentials ? createPaidPlanSession({
    store: planCredentials, readSession: () => readSession("plan"), fetchImpl: planCredentials.fetchImpl,
    revision: () => changingAccount || pending ? null : sessionRevision,
  }) : undefined;
  async function request(path, body, idempotencyKey, signal, locale) {
    const timeout = AbortSignal.timeout(path === "/v1/connections/business" ? 60000 : 20000);
    return partition().fetch(origin + (path.startsWith("/") ? path : "/api/auth/" + path), {
      credentials: "include", redirect: "error", cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(body && {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json", ...(idempotencyKey && { "Idempotency-Key": idempotencyKey }),
          ...(locale && { "x-inbox-language": locale }) },
        body: JSON.stringify(body),
      }),
    });
  }

  async function readIdentity(signal) {
    if (!(await partition().cookies.get({ url: origin })).length) return null;
    signal?.throwIfAborted();
    const response = await request("get-session", undefined, undefined, signal);
    if (response.status === 401) return null;
    if (!response.ok) throw Error("Account unavailable");
    const data = await response.json();
    if (data === null) return null;
    const user = data?.user;
    const email = cleanEmail(user?.email);
    if (!email || user.emailVerified !== true || typeof user.id !== "string" ||
      !user.id || data.session?.userId !== user.id) return false;
    return { email, userId: user.id, sessionId: data.session.id, expiresAt: data.session.expiresAt };
  }

  async function readSession(identity = false, signal) {
    const version = sessionRevision;
    const session = await readIdentity(signal);
    if (version === sessionRevision) planSession?.observe(session);
    if (identity === "plan") return session;
    if (!session) return identity ? session : null;
    if (identity) return createHash("sha256").update(JSON.stringify([origin,session.userId])).digest("hex");
    return { email: session.email, username: null, usernameRequired: false };
  }

  async function profile(signal) {
    const session = await readSession(false, signal);
    if (pending?.issued && session?.email !== pending.email) return null;
    return session;
  }

  async function verifySession() {
    const session = await readSession(planSession ? "plan" : false);
    const matches = session?.email === pending.email;
    if (!matches) await partition().clearStorageData({ storages: ["cookies"] });
    else if (planSession) await planSession.remember(session, pending.bearer);
    pending = undefined;
    return matches ? "ok" : "invalid";
  }

  async function device(raw, code, internal = false, signal) {
    const email = cleanEmail(raw);
    if (!email || (code !== undefined && (!pending || pending.email !== email || pending.code !== code))) return "invalid";
    if (code !== undefined && !!pending.direct !== internal) return "invalid";
    if (busy) return "limited";
    sessionRevision++;
    changingAccount = busy = true;
    try {
      if (code !== undefined && pending.issued) return await verifySession();
      const signedIn = await profile();
      if (signedIn) {
        const resumed = code !== undefined && pending?.attempted && signedIn.email === email;
        pending = undefined;
        return resumed ? "ok" : "invalid";
      }
      signal?.throwIfAborted();
      const unresolvedPoll = pending?.attempted;
      if (code === undefined) pending = undefined;
      else pending.attempted = true;
      const response = code === undefined
        ? await request("/v1/device/start", { email }, undefined, signal)
        : await request("/v1/device/poll", { code, secret: pending.secret }, pending.key, signal);
      if (response.status === 429 || (response.status === 202 && code !== undefined)) {
        // Neither status issues a cookie. An earlier lost poll may still have issued one.
        if (internal && code !== undefined && !unresolvedPoll) {
          pending.attempted = false;
          if (signal.aborted) pending = undefined;
        }
        return response.status === 429 ? "limited" : "pending";
      }
      if (response.status === 401 || response.status === 410) {
        pending = undefined;
        return "invalid";
      }
      if (response.status !== 200) return "unavailable";
      if (code === undefined) {
        const grant = await response.json();
        if (!validDeviceGrant(grant)) return "unavailable";
        signal?.throwIfAborted();
        const entry = { code: grant.code, secret: grant.secret, email, key: randomUUID(), direct: internal };
        pending = entry;
        signal?.addEventListener("abort", () => {
          // A poll can set a cookie even when its response is lost.
          if (pending === entry && !entry.attempted) pending = undefined;
        }, { once: true });
        return internal ? grant : { code: grant.code };
      }
      pending = { code, email, issued: true, direct: internal, bearer: planSession && response.headers.get("set-auth-token") };
      return await verifySession();
    } catch {
      if (signal?.aborted && code !== undefined && (pending?.attempted || pending?.issued)) {
        const session = await readSession().catch(() => null);
        if (session?.email === email) {
          pending = undefined;
          return "ok";
        }
      }
      return "unavailable";
    } finally {
      changingAccount = busy = false;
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
    sessionRevision++;
    changingAccount = busy = true;
    try {
      if (code !== undefined && pending?.otp && pending.email === email) return await verifySession();
      if (await profile()) return "invalid";
      pending = undefined;
      const response = code === undefined
        ? await request("email-otp/send-verification-otp", { email, type: "sign-in" })
        : await request("sign-in/email-otp", { email, otp: code });
      if (response.status === 429) return "limited";
      if (!response.ok) return response.status >= 500 ? "unavailable" : "invalid";
      if (code === undefined) return "ok";
      pending = { email, issued: true, otp: true, bearer: planSession && response.headers.get("set-auth-token") };
      return await verifySession();
    } catch {
      return "unavailable";
    } finally {
      changingAccount = busy = false;
    }
  }

  async function signOut() {
    if (busy) throw Error("Account busy");
    sessionRevision++;
    changingAccount = busy = true;
    try {
      pending = undefined;
      const response = await request("sign-out", {});
      if (!response.ok && response.status !== 401) throw Error("Sign-out failed");
      await planSession?.remember(null);
      await partition().clearStorageData({ storages: ["cookies"] });
    } finally {
      changingAccount = busy = false;
    }
  }
  async function discovery(body) {
    if (!body || typeof body !== "object" || JSON.stringify(body).length > 2048) return null;
    const writing = ["save", "later", "clear", "disable"].includes(body.action);
    const deadline = Date.now() + 14000;
    const signal = writing ? AbortSignal.timeout(14000) : undefined;
    if (!await profile(signal)) return null;
    if (writing && (signal.aborted || Date.now() >= deadline)) throw Error("Refresh updates");
    const response = await request("/v1/discovery", body, undefined, signal);
    if (!response.ok) throw Error("Refresh updates");
    return response.json();
  }
  async function friendCode(sender, locale) {
    if (busy || !cleanEmail(sender) || (await profile())?.email !== sender) return null;
    const response = await request("/v1/friend-referral", { locale });
    if (!response.ok) return null;
    const data = await response.json();
    if (data.sender !== sender || !/^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/.test(data.code)) return null;
    return typeof data.title === "string" ? { code: data.code, title: data.title } : data.code;
  }
  async function inviteFriend(sender, email, lang, locale) {
    if (typeof lang !== "string" || lang.length > 16 || !cleanEmail(email) || !cleanEmail(sender)) return 400;
    if (busy) return 429;
    busy = true;
    try {
      if ((await profile())?.email !== sender) return 401;
      const response = await request("/v1/friend-invites", { sender, email, lang }, undefined, undefined, locale);
      if (response.status === 202 && (await response.json())?.accepted === true) return 202;
      return [400, 401, 403, 429].includes(response.status) ? response.status : 503;
    } catch {
      return 503;
    } finally {
      busy = false;
    }
  }
  async function business(body){
    if(busy || !body || typeof body.action!=="string" || Buffer.byteLength(JSON.stringify(body))>65536)return {status:400};
    const response=await request("/v1/connections/business",body);
    return {status:response.status,data:await response.json()};
  }
  async function zaloShop(body) {
    if (busy || !body || typeof body.action !== "string" || Buffer.byteLength(JSON.stringify(body))>65536)
      return { status:400 };
    const response = await request("/v1/connections/zalo",body);
    return { status:response.status, data:await response.json() };
  }

  async function localOwner() {
    if (busy || pending) return null;
    const revision = sessionRevision;
    const changed = () => revision !== sessionRevision || busy || pending;
    try {
      const key = await readSession(true);
      return changed() || key === false ? null : key ?? "device";
    } catch (error) {
      if (changed()) return null;
      throw error;
    }
  }

  const direct = desktopEmailLogin(origin, {
    begin: (email, signal) => device(email, undefined, true, signal),
    exchange: (email, code, signal) => device(email, code, true, signal),
  });
  return { localOwner, direct, profile: () => profile(), auth, signOut, device: (email, code) => device(email, code), browserURL, discovery, inviteFriend, friendCode, zaloShop, business, planSession };
}
