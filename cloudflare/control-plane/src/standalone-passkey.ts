import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import type { ControlPlaneAuth } from "./auth";
import { HTTPError, json, JSON_HEADERS, type JSONValue } from "./http";
import { issueSession } from "./standalone-session";

type Login = Awaited<ReturnType<ControlPlaneAuth["api"]["getSession"]>>;
const cookie = "__Host-sb-ceremony";
const encoder = new TextEncoder();
function reject(): never {
  throw new HTTPError(400, "invalid_passkey");
}

export async function passkey(
  request: Request,
  env: Env,
  auth: ControlPlaneAuth,
  session: Login,
  action: string,
  body: Record<string, JSONValue>,
) {
  const { hostname: rpID, origin } = new URL(env.BETTER_AUTH_URL);
  const owner = session?.user.id;
  const now = Date.now();
  const db = env.DB;
  if (action === "list" || action === "register-options") {
    if (!owner) return reject();
    const keys = await db
      .prepare("SELECT id,createdAt FROM sb_passkey WHERE userId=? ORDER BY createdAt DESC")
      .bind(owner)
      .all<{ id: string; createdAt: number }>();
    if (action === "list") return json({ passkeys: keys.results });
    if (keys.results.length >= 10) throw new HTTPError(409, "passkey_limit");
    const options = await generateRegistrationOptions({
      rpName: "StartupBot",
      rpID,
      userName: session.user.email,
      userID: encoder.encode(owner),
      excludeCredentials: keys.results.map(({ id }) => ({ id })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    return begin(db, options, session.session.id);
  }
  if (action === "remove") {
    if (!owner || typeof body.id !== "string") return reject();
    await db.prepare("DELETE FROM sb_passkey WHERE userId=? AND id=?").bind(owner, body.id).run();
    return json({ ok: true });
  }
  if (action === "login-options") {
    return begin(db, await generateAuthenticationOptions({ rpID, userVerification: "required" }), null);
  }
  // Select the HttpOnly nonce belonging to this challenge. The client data
  // is only a selector until the WebAuthn verifier checks it below.
  const responseData = body.response;
  if (!responseData || typeof responseData !== "object" || Array.isArray(responseData)) return reject();
  const clientData = responseData.clientDataJSON;
  if (typeof clientData !== "string" || clientData.length > 8192) return reject();
  let challenge: unknown;
  try {
    challenge = JSON.parse(atob(clientData.replaceAll("-", "+").replaceAll("_", "/"))).challenge;
  } catch {
    return reject();
  }
  if (typeof challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return reject();
  const prefix = cookie + "-" + challenge + "=";
  const nonce = request.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((s) => s.startsWith(prefix))
    ?.slice(prefix.length);
  if (!nonce || typeof body.id !== "string" || body.id.length > 1400) return reject();
  const state = await db
    .prepare("DELETE FROM sb_ceremony WHERE nonce=? AND challenge=? AND expires>? AND sessionId IS ? RETURNING challenge")
    .bind(nonce, challenge, now, session?.session.id ?? null)
    .first<{ challenge: string }>();
  if (!state) return reject();
  const expected = {
    expectedOrigin: origin,
    expectedRPID: rpID,
    expectedChallenge: state.challenge,
    requireUserVerification: true,
  };
  if (action === "register" && owner) {
    const result = await verifyRegistrationResponse({
      ...expected,
      response: body as unknown as RegistrationResponseJSON,
    }).catch(reject);
    if (!result.verified) return reject();
    const { id, publicKey, counter } = result.registrationInfo.credential;
    if (id !== body.id) return reject();
    const inserted = await db
      .prepare(
        `INSERT OR IGNORE INTO sb_passkey(id,userId,publicKey,counter,createdAt)
      SELECT ?,userId,?,?,? FROM session WHERE id=? AND userId=? AND (SELECT count(*) FROM sb_passkey WHERE userId=?)<10`,
      )
      .bind(id, publicKey, counter, now, session.session.id, owner, owner)
      .run();
    if (!inserted.meta.changes) return reject();
    return json({ ok: true });
  }
  if (action !== "login") return reject();
  const id = body.id;
  const key = await db
    .prepare("SELECT userId,publicKey,counter FROM sb_passkey WHERE id=?")
    .bind(id)
    .first<{ userId: string; publicKey: ArrayBuffer | number[]; counter: number }>();
  if (!key) return reject();
  const response = body as unknown as AuthenticationResponseJSON;
  if (
    response.response?.userHandle !== btoa(key.userId).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
  )
    return reject();
  const result = await verifyAuthenticationResponse({
    ...expected,
    response,
    credential: { id, publicKey: new Uint8Array(key.publicKey), counter: key.counter },
  }).catch(reject);
  if (!result.verified) return reject();
  return issueSession(request, auth, key.userId, {}, async () => {
    const update = await db
      .prepare("UPDATE sb_passkey SET counter=? WHERE id=? AND userId=? AND counter=? AND publicKey=?")
      .bind(result.authenticationInfo.newCounter, id, key.userId, key.counter, new Uint8Array(key.publicKey))
      .run();
    return update.meta.changes === 1;
  });
}

async function begin(db: D1Database, options: { challenge: string }, sessionId: string | null) {
  const nonce = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM sb_ceremony WHERE expires<=?").bind(now),
    db.prepare("DELETE FROM sb_auth_limit WHERE expires<=?").bind(now),
    db
      .prepare("INSERT INTO sb_ceremony(nonce,challenge,sessionId,expires) VALUES(?,?,?,?)")
      .bind(nonce, options.challenge, sessionId, now + 180000),
  ]);
  return new Response(JSON.stringify(options), {
    headers: {
      ...JSON_HEADERS,
      "set-cookie": cookie + "-" + options.challenge + "=" + nonce + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=180",
    },
  });
}
