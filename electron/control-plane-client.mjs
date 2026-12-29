// Modified for StartupBot.
const INSTALLATION_CREDENTIAL =
  /^omb_install_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
const INSTALLATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLIENT_INSTANCE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const stringValue = (value) => (typeof value === "string" ? value : null);

const isPlainRecord = (value) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  try {
    const constructor = value.constructor;
    if (constructor === undefined || typeof constructor !== "function") return true;
    const prototype = constructor.prototype;
    return (
      typeof prototype === "object" &&
      prototype !== null &&
      Object.prototype.hasOwnProperty.call(prototype, "isPrototypeOf")
    );
  } catch {
    return false;
  }
};

const plainObject = (value) => {
  if (!isPlainRecord(value)) return null;
  const record = {};
  try {
    for (const key of Reflect.ownKeys(value)) {
      if (!Object.prototype.propertyIsEnumerable.call(value, key)) continue;
      if (typeof key !== "string") return null;
      if (key === "__proto__") continue;
      record[key] = value[key];
    }
  } catch {
    return null;
  }
  return record;
};

const validClientInstance = (value) => {
  const input = stringValue(value);
  return input !== null && CLIENT_INSTANCE.test(input);
};

const boundedSecret = (value, maximum = 8_192) =>
  typeof value === "string" &&
  value.length >= 20 &&
  value.length <= maximum &&
  /^\S+$/.test(value)
    ? value
    : null;

const reportableAppVersion = (value) => {
  const version = stringValue(value)?.trim() ?? "";
  if (version.length < 1 || version.length > 64) return null;
  for (const character of version) {
    const point = character.codePointAt(0);
    if (point < 32 || point === 127) return null;
  }
  return version;
};

/** A self-hosted server says so; the control plane then never gives its tunnel to the relay. Sent only when given, since
 * a control plane older than the field refuses it. */
const installationKind = (kind) => (kind === "desktop" || kind === "server" ? { kind } : {});

/** `send(extra)` with the kind, and once more without it when the control plane refuses the request as invalid (400
 * invalid_request): one older than the field refuses it, as it does any field it does not know. */
async function withKind(kind, send) {
  const extra = installationKind(kind);
  try {
    return await send(extra);
  } catch (error) {
    if (!extra.kind || error?.code !== "invalid_request" || error?.status !== 400) throw error;
    return send({});
  }
}

const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1_000;

/** What `409 relay_capable` may say about the tunnel this computer goes without: old phone apps no longer get one
 * ("retired"), or every account is at its limit ("full"). */
const RELAY_ONLY_REASONS = new Set(["retired", "full"]);

export class ControlPlaneError extends Error {
  constructor(code, status = 0, requestId = "", retryAfterMs = 0, tunnel = null) {
    super(code);
    this.name = "ControlPlaneError";
    this.code = code;
    this.tunnel = code === "relay_capable" && RELAY_ONLY_REASONS.has(tunnel) ? tunnel : null;
    this.status = status;
    this.requestId = REQUEST_ID.test(requestId) ? requestId : "";
    this.retryAfterMs =
      Number.isSafeInteger(retryAfterMs) && retryAfterMs > 0
        ? Math.min(retryAfterMs, MAX_RETRY_AFTER_MS)
        : 0;
  }
}

/** Only the delay-seconds form is accepted; an HTTP date is ignored. */
function retryAfterMilliseconds(value) {
  const input = stringValue(value)?.trim() ?? "";
  if (!/^[0-9]{1,6}$/.test(input)) return 0;
  return Math.min(Number(input) * 1_000, MAX_RETRY_AFTER_MS);
}

const ENDPOINT_STATUSES = new Set([
  "pending",
  "provisioning",
  "ready",
  "deleting",
  "deleted",
  "error",
]);

function statusErrorCode(status) {
  if (status === 400 || status === 422) return "invalid_request";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 405) return "method_not_allowed";
  if (status === 409) return "conflict";
  if (status === 413) return "request_too_large";
  if (status === 415) return "unsupported_media_type";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "control_plane_unavailable";
  return "request_failed";
}

/** HTTPS only, or loopback HTTP for a configured dev Worker; no path, credentials or query, so every request stays under the audited API. */
export function normalizeControlPlaneURL(value) {
  const input = stringValue(value)?.trim() ?? "";
  if (!input) return "";
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return "";
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (
    (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    return "";
  }
  return parsed.origin;
}

export function normalizeAccountEmail(value) {
  const input = stringValue(value);
  const email = input !== null && input.length <= 254 ? input.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}

export function validDeviceGrant(value) {
  return typeof value?.code === "string" && /^[A-F0-9]{10}$/.test(value.code) &&
    typeof value.secret === "string" && /^[a-f0-9]{64}$/.test(value.secret);
}

function validatedUser(value) {
  const user = plainObject(value);
  const email = normalizeAccountEmail(user?.email);
  const idInput = stringValue(user?.id);
  const id = idInput !== null && idInput.length >= 1 && idInput.length <= 256
    ? idInput
    : null;
  if (!email || !id) return null;
  return { id, email };
}

function validatedInstallation(value) {
  const installation = plainObject(value);
  const id = stringValue(installation?.id);
  const clientInstanceId = stringValue(installation?.clientInstanceId);
  if (
    id === null ||
    !INSTALLATION_ID.test(id) ||
    clientInstanceId === null ||
    !validClientInstance(clientInstanceId)
  ) {
    return null;
  }
  return {
    id,
    clientInstanceId,
    name: stringValue(installation.name) ?? "This computer",
    platform: installation.platform,
    appVersion: stringValue(installation.appVersion),
  };
}

function validatedEndpoint(value) {
  const endpoint = plainObject(value);
  const endpointURL = stringValue(endpoint?.url);
  if (endpointURL === null) return null;
  let url;
  try {
    url = new URL(endpointURL);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return { url: url.origin };
}

export function createControlPlaneClient({
  baseURL,
  fetchImpl = globalThis.fetch,
  timeoutSignal = (milliseconds) => AbortSignal.timeout(milliseconds),
  timeoutMs = 15_000,
  healthTimeoutMs = 3_000,
  referralKey,
  inviteGatewayKey,
}) {
  const origin = normalizeControlPlaneURL(baseURL);
  if (!origin) throw new ControlPlaneError("control_plane_unavailable");

  const request = async (
    path,
    { method = "GET", token, body, idempotencyKey, allowEmpty = false, deadlineMs = timeoutMs, mailLanguage, referral = false, invitePeer } = {},
  ) => {
    const headers = new Headers({ accept: "application/json" });
    if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
    if (mailLanguage === "en" || mailLanguage === "vi") headers.set("x-inbox-language", mailLanguage);
    if (referral && referralKey) headers.set("x-startupbot-referral", referralKey);
    if (inviteGatewayKey && invitePeer && path === "/v1/friend-invites") {
      headers.set("x-startupbot-invite-gateway", inviteGatewayKey);
      headers.set("x-startupbot-invite-peer", invitePeer);
    }
    if (token) headers.set("authorization", `Bearer ${token}`);
    // Node's fetch sends `Sec-Fetch-Mode: cors`, which Better Auth 1.7 treats as a browser request needing a trusted Origin.
    if (path.startsWith("/api/auth/") || path.startsWith("/v1/device/") || path === "/v1/friend-invites" || path === "/v1/friend-referral") headers.set("origin", origin);
    if (body !== undefined) {
      headers.set("content-type", "application/json");
    }
    let response;
    try {
      const init = {
        method,
        headers,
        redirect: "error",
        signal: timeoutSignal(deadlineMs),
      };
      if (body !== undefined) init.body = JSON.stringify(body);
      response = await fetchImpl(`${origin}${path}`, init);
    } catch {
      throw new ControlPlaneError("network_unavailable");
    }

    let payload = null;
    if (response.status !== 204) {
      payload = await response.json().catch(() => null);
    }
    if (!response.ok) {
      const failure = plainObject(payload)?.error;
      // Only the counter's explicit pre-submission refusal can release the transfer preview.
      const transfer = path === "/v1/connections/business" && body?.action === "transfer";
      const stale = transfer && response.status === 409 && plainObject(failure)?.code === "refresh" &&
        Object.keys(payload).length === 1 && Object.keys(failure).length === 1;
      const rawCode = transfer ? (stale ? "refresh" : null)
        : stringValue(path === "/v1/connections/zalo" ? plainObject(failure)?.code : failure);
      const code = rawCode !== null && /^[a-z0-9_]{1,64}$/.test(rawCode)
        ? rawCode
        : null;
      throw new ControlPlaneError(
        code ?? statusErrorCode(response.status),
        response.status,
        response.headers.get("x-request-id") ?? "",
        retryAfterMilliseconds(response.headers.get("retry-after")),
        stringValue(plainObject(payload)?.tunnel),
      );
    }
    if (!allowEmpty && !plainObject(payload)) {
      throw new ControlPlaneError("invalid_response", response.status);
    }
    return { response, payload };
  };

  // Keep only a fingerprint and an ephemeral exchange key, never a bearer or raw poll secret.
  // A lost response or failed profile lookup can be retried on the same gateway.
  const exchanges = new Map();
  async function exchangeFor(email, code, secret) {
    const fingerprint = new Uint8Array(await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(JSON.stringify([email, code, secret])),
    )).join(".");
    const now = Date.now();
    for (const [id, entry] of exchanges) {
      if (entry.expires <= now) exchanges.delete(id);
    }
    if (!exchanges.has(fingerprint)) {
      if (exchanges.size >= 2048) exchanges.delete(exchanges.keys().next().value);
      exchanges.set(fingerprint, { idempotencyKey: crypto.randomUUID(), expires: now + 600_000, receipt: {} });
    }
    const entry = exchanges.get(fingerprint);
    return {
      idempotencyKey: entry.idempotencyKey,
      complete() {
        // The gateway response can be lost after the issuer has returned success.
        // Do not extend the recovery window on another successful delivery.
        entry.expires = Math.min(entry.expires, Date.now() + 30_000);
        return entry.receipt;
      },
      finish() {
        if (exchanges.get(fingerprint) === entry) exchanges.delete(fingerprint);
      },
    };
  }

  async function activeAccountSessions(token) {
    if (!boundedSecret(token)) throw new ControlPlaneError("signed_out", 401);
    const { payload } = await request("/api/auth/list-sessions", { token, allowEmpty: true });
    if (!Array.isArray(payload) || !payload.every(s =>
      typeof s?.id === "string" && s.id.length > 0 && s.id.length <= 256 &&
      typeof s.token === "string" && Number.isFinite(Date.parse(s.createdAt)) &&
      Number.isFinite(Date.parse(s.expiresAt)))) throw new ControlPlaneError("invalid_response");
    return payload;
  }

  async function currentAccountSessionId(token) {
    if (!boundedSecret(token)) throw new ControlPlaneError("signed_out", 401);
    const { payload } = await request("/api/auth/get-session", { token });
    const id = payload.session?.id;
    if (typeof id !== "string" || !id || id.length > 256) throw new ControlPlaneError("invalid_response");
    return id;
  }

  const accountInstallations = async (accountToken) => {
    if (!boundedSecret(accountToken)) throw new ControlPlaneError("signed_out", 401);
    const { payload } = await request("/v1/installations", { token: accountToken });
    if (!Array.isArray(payload.installations)) {
      throw new ControlPlaneError("invalid_response");
    }
    const installations = payload.installations.map(validatedInstallation);
    if (installations.some((installation) => !installation)) {
      throw new ControlPlaneError("invalid_response");
    }
    return installations;
  };

  return {
    origin,

    async health() {
      const { payload } = await request("/healthz", {
        deadlineMs: Math.min(timeoutMs, healthTimeoutMs),
      });
      if (
        payload.ok !== true ||
        payload.service !== "openmausbot-control-plane"
      ) {
        throw new ControlPlaneError("control_plane_unavailable");
      }
      return true;
    },

    async startDevice(rawEmail) {
      const email = normalizeAccountEmail(rawEmail);
      if (!email) throw new ControlPlaneError("invalid_email");
      const { response, payload } = await request("/v1/device/start", { method: "POST", body: { email } });
      if (response.status !== 200 || !validDeviceGrant(payload)) throw new ControlPlaneError("invalid_response");
      return { code: payload.code, secret: payload.secret };
    },

    async pollDevice({ email: rawEmail, code, secret }) {
      const email = normalizeAccountEmail(rawEmail);
      if (!email || !validDeviceGrant({ code, secret })) throw new ControlPlaneError("invalid_request");
      const { idempotencyKey, complete, finish } = await exchangeFor(email, code, secret);
      try {
        const poll = () => request("/v1/device/poll", {
          method: "POST", body: { code, secret }, allowEmpty: true, idempotencyKey,
        });
        const { response } = await poll().catch(error => {
          if (error.code !== "network_unavailable") throw error;
          return poll();
        });
        if (response.status === 202) return null;
        const accountToken = boundedSecret(response.headers.get("set-auth-token"));
        if (response.status !== 200 || !accountToken) throw new ControlPlaneError("invalid_response");
        const user = await this.me(accountToken, { requireVerifiedEmail: true });
        if (user.email !== email) throw new ControlPlaneError("signed_out", 401);
        return { accountToken, user, receipt: complete() };
      } catch (error) {
        if ([400, 401, 403, 410].includes(error.status)) finish();
        throw error;
      }
    },

    async requestDeletionCode(token, proof) {
      const { payload } = await request("/api/auth/account-deletion/request-code", {
        method: "POST", token, body: { proof },
      });
      if (payload.sent !== true) throw new ControlPlaneError("invalid_response");
    },

    async verifyDeletionCode(token, proof, otp) {
      if (typeof otp !== "string" || !/^\d{8}$/.test(otp)) throw new ControlPlaneError("invalid_otp");
      const { payload } = await request("/api/auth/account-deletion/verify-code", {
        method: "POST", token, body: { proof, otp },
      });
      if (payload.verified !== true || payload.proof !== proof) throw new ControlPlaneError("invalid_response");
      return { id:payload.id, email:payload.email };
    },

    async requestOTP(rawEmail, mailLanguage) {
      const email = normalizeAccountEmail(rawEmail);
      if (!email) throw new ControlPlaneError("invalid_email");
      await request("/api/auth/email-otp/send-verification-otp", {
        method: "POST",
        mailLanguage,
        body: { email, type: "sign-in" },
      });
      // The server answers known and unknown addresses alike; keep that enumeration-safe contract.
      return { email };
    },

    async verifyOTP(rawEmail, rawOTP) {
      const email = normalizeAccountEmail(rawEmail);
      const otpInput = stringValue(rawOTP);
      const otp = otpInput !== null && otpInput.length <= 32
        ? otpInput.replaceAll(/\s|-/g, "")
        : "";
      if (!email) throw new ControlPlaneError("invalid_email");
      if (!/^\d{8}$/.test(otp)) throw new ControlPlaneError("invalid_otp");
      const { response, payload } = await request("/api/auth/sign-in/email-otp", {
        method: "POST",
        body: { email, otp, name: email.split("@", 1)[0] },
      });
      // Better Auth's JSON carries its raw database token; only the signed bearer from this header may cross our API boundary.
      const accountToken = boundedSecret(response.headers.get("set-auth-token"));
      const user = validatedUser(payload.user);
      if (!accountToken || !user || user.email !== email) {
        throw new ControlPlaneError("invalid_response", response.status);
      }
      return { accountToken, user };
    },

    async me(accountToken, { requireVerifiedEmail = false, referral = false } = {}) {
      if (!boundedSecret(accountToken)) throw new ControlPlaneError("signed_out", 401);
      const { payload } = await request("/v1/me", { token: accountToken, referral });
      if (requireVerifiedEmail && payload.user?.emailVerified !== true) throw new ControlPlaneError("signed_out", 401);
      const user = validatedUser(payload.user);
      if (!user) throw new ControlPlaneError("invalid_response");
      if (referral && payload.user.emailVerified === true && payload.referral)
        return { ...user, referral: payload.referral };
      return user;
    },

    async friendProfile(token, locale) {
      if (!boundedSecret(token)) throw new ControlPlaneError("signed_out", 401);
      const { payload } = await request("/v1/friend-referral", { method: "POST", token, body: { locale } });
      return payload;
    },

    async inviteFriend(token, body, invitePeer) {
      if (!boundedSecret(token)) throw new ControlPlaneError("signed_out", 401);
      const { response, payload } = await request("/v1/friend-invites", { method: "POST", token, body, invitePeer });
      if (response.status !== 202 || payload.accepted !== true) throw new ControlPlaneError("invalid_response");
    },

    async zaloCounter(token, body) {
      if (!boundedSecret(token)) throw new ControlPlaneError("signed_out",401);
      if (!["identity","list","connect","disconnect","catalog","details","prices","applyPrices","preview","transfer","posPrint","posMode"].includes(body.action)) throw new ControlPlaneError("invalid_request",400);
      const { payload } = await request("/v1/connections/business", {method:"POST",token,body,deadlineMs:55000});
      return payload;
    },

    async zaloConnection(token, body) {
      if (!boundedSecret(token)) throw new ControlPlaneError("signed_out",401);
      const { payload } = await request("/v1/connections/zalo", {method:"POST",token,body,deadlineMs:30000});
      return payload;
    },

    async discovery(token, body) {
      if (!boundedSecret(token)) throw new ControlPlaneError("signed_out",401);
      const { payload } = await request("/v1/discovery",{method:"POST",token,body});
      return payload;
    },

    async mobileDesktopDraft(token, body, operation) {
      if (!boundedSecret(token)) throw new ControlPlaneError("signed_out", 401);
      const path = { arm:"/v1/mobile-drafts/arm", offer:"/v1/mobile-drafts", targets:"/v1/mobile-drafts/targets", status:"/v1/mobile-drafts/status", device:"/v1/installations/self/mobile-drafts" }[operation];
      if (!path) throw new ControlPlaneError("invalid_request", 400);
      return (await request(path, { token, method:"POST", body })).payload;
    },
    async listInstallations(accountToken) {
      return accountInstallations(accountToken);
    },

    async ensureInstallation({ accountToken, currentCredential, clientInstanceId, name, platform, appVersion, kind }) {
      if (
        !validClientInstance(clientInstanceId)
      ) {
        throw new ControlPlaneError("invalid_client_identity");
      }

      if (
        typeof currentCredential === "string" &&
        INSTALLATION_CREDENTIAL.test(currentCredential)
      ) {
        try {
          const { payload } = await request("/v1/installations/self", { token: currentCredential });
          const installation = validatedInstallation(payload.installation);
          if (installation?.clientInstanceId === clientInstanceId) {
            return {
              installation,
              credential: currentCredential,
              credentialExpiresAt:
                Number.isSafeInteger(payload.credentialExpiresAt) ? payload.credentialExpiresAt : null,
            };
          }
        } catch (error) {
          // A transient outage must not rotate a usable identity; only a definitive 401 falls through to recovery.
          if (!(error instanceof ControlPlaneError) || error.status !== 401) throw error;
        }
      }

      if (!boundedSecret(accountToken)) throw new ControlPlaneError("signed_out", 401);
      const installations = await accountInstallations(accountToken);
      const existing = installations.find((item) => item.clientInstanceId === clientInstanceId);
      const result = existing
        ? await request(`/v1/installations/${encodeURIComponent(existing.id)}/credentials/rotate`, {
            method: "POST",
            token: accountToken,
          })
        : await withKind(kind, (extra) => request("/v1/installations", {
            method: "POST",
            token: accountToken,
            body: { clientInstanceId, name, platform, appVersion, ...extra },
          }));
      const installation = existing ?? validatedInstallation(result.payload.installation);
      const credential = stringValue(result.payload.credential);
      if (!installation || credential === null || !INSTALLATION_CREDENTIAL.test(credential)) {
        throw new ControlPlaneError("invalid_response");
      }
      return {
        installation,
        credential,
        credentialExpiresAt:
          Number.isSafeInteger(result.payload.credentialExpiresAt)
            ? result.payload.credentialExpiresAt
            : null,
      };
    },

    /** `legacyDevices`: paired phones that can't use the encrypted connection; a relay-capable desktop with none gets
     * `409 relay_capable` instead of a new tunnel. The error's `tunnel` is "retired" when old phone apps no longer
     * get one and "full" when every account is at its limit; otherwise null. */
    async ensureEndpoint(installationCredential, { appVersion, legacyDevices, kind } = {}) {
      if (
        typeof installationCredential !== "string" ||
        !INSTALLATION_CREDENTIAL.test(installationCredential)
      ) {
        throw new ControlPlaneError("signed_out", 401);
      }
      const version = reportableAppVersion(appVersion);
      const legacy = Number.isSafeInteger(legacyDevices) && legacyDevices >= 0 && legacyDevices <= 100 ? legacyDevices : null;
      const { payload } = await withKind(kind, (extra) => {
        const body = { ...(version === null ? {} : { appVersion: version }), ...(legacy === null ? {} : { legacyDevices: legacy }), ...extra };
        return request("/v1/installations/self/endpoint", {
          method: "POST",
          token: installationCredential,
          ...(Object.keys(body).length ? { body } : {}),
        });
      });
      const endpoint = validatedEndpoint(payload.endpoint);
      const connectorToken = boundedSecret(payload.connectorToken, 16_384);
      if (!endpoint || !connectorToken) throw new ControlPlaneError("invalid_response");
      return { endpoint, connectorToken };
    },

    /** MausBot Relay: `{token, hostId, nodes, expiresAt, refreshAfter}`, or `relay_unavailable` (503) while this
     * computer is outside the rollout. */
    async relayToken(installationCredential, { appVersion, devices, kind }) {
      if (typeof installationCredential !== "string" || !INSTALLATION_CREDENTIAL.test(installationCredential)) {
        throw new ControlPlaneError("signed_out", 401);
      }
      const version = reportableAppVersion(appVersion);
      if (version === null) throw new ControlPlaneError("invalid_request");
      const { payload } = await withKind(kind, (extra) => request("/v1/installations/self/relay-token", {
        method: "POST",
        token: installationCredential,
        body: { appVersion: version, devices: { e2e: devices.e2e, legacy: devices.legacy }, ...extra },
      }));
      return payload;
    },

    /** Never returns or requests a connector token. */
    async getEndpoint(installationCredential) {
      if (
        typeof installationCredential !== "string" ||
        !INSTALLATION_CREDENTIAL.test(installationCredential)
      ) {
        throw new ControlPlaneError("signed_out", 401);
      }
      const { payload } = await request("/v1/installations/self/endpoint", {
        token: installationCredential,
      });
      if (payload.endpoint === null) return null;
      const endpoint = validatedEndpoint(payload.endpoint);
      if (!endpoint) throw new ControlPlaneError("invalid_response");
      const status = stringValue(plainObject(payload.endpoint)?.status);
      return {
        url: endpoint.url,
        status: status !== null && ENDPOINT_STATUSES.has(status) ? status : "unknown",
      };
    },

    async deleteEndpoint(installationCredential) {
      if (
        typeof installationCredential !== "string" ||
        !INSTALLATION_CREDENTIAL.test(installationCredential)
      ) {
        throw new ControlPlaneError("signed_out", 401);
      }
      await request("/v1/installations/self/endpoint", {
        method: "DELETE",
        token: installationCredential,
        allowEmpty: true,
      });
    },

    async revokeInstallation(accountToken, installationId) {
      if (
        !boundedSecret(accountToken) ||
        typeof installationId !== "string" ||
        !INSTALLATION_ID.test(installationId)
      ) {
        throw new ControlPlaneError("signed_out", 401);
      }
      await request(`/v1/installations/${encodeURIComponent(installationId)}`, {
        method: "DELETE",
        token: accountToken,
        allowEmpty: true,
      });
    },

    currentAccountSessionId,

    async listAccountSessions(accountToken) {
      const [sessions, current] = await Promise.all([
        activeAccountSessions(accountToken), currentAccountSessionId(accountToken),
      ]);
      return sessions.map(({ id, createdAt, expiresAt }) => ({ id, createdAt, expiresAt, current: id === current }));
    },

    async revokeAccountSessions(accountToken, sessionId = null, beforeRevoke = () => {}) {
      if (!boundedSecret(accountToken)) throw new ControlPlaneError("signed_out", 401);
      let path = "/api/auth/revoke-sessions", body = {};
      if (sessionId !== null) {
        const target = (await activeAccountSessions(accountToken)).find(s => s.id === sessionId);
        if (!target) throw new ControlPlaneError("session_not_found", 404);
        path = "/api/auth/revoke-session";
        body = { token: target.token };
      }
      beforeRevoke();
      const { payload } = await request(path, { method: "POST", token: accountToken, body });
      if (payload.status !== true) throw new ControlPlaneError("invalid_response");
    },

    async signOut(accountToken) {
      if (!boundedSecret(accountToken)) return;
      await request("/api/auth/sign-out", {
        method: "POST",
        body: {},
        token: accountToken,
      });
    },
  };
}
