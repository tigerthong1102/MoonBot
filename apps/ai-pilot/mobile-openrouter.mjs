import { createHash, randomBytes } from "node:crypto";
import { migrateMobileProviders, personalUsage } from "./mobile-byok-ledger.mjs";
import { mobileModelPolicy } from "./mobile-models.mjs";
import { digest, Fault } from "./ledger.mjs";
import { boundedRequest, maximumCost } from "./router.mjs";
import { consumeMobileStream } from "./mobile-stream.mjs";

const base = "https://openrouter.ai/api/v1/";
const expiresIn = 10 * 60000;

export function mobileOpenRouter(ledger, settings, http) {
  const db = ledger.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_pkce(session TEXT PRIMARY KEY REFERENCES mobile_sessions(handle) ON DELETE CASCADE,
      state TEXT NOT NULL,verifier BLOB NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mobile_provider_keys(session TEXT PRIMARY KEY REFERENCES mobile_sessions(handle) ON DELETE CASCADE,
      sealed BLOB NOT NULL,keyHash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mobile_byok_usage(owner TEXT NOT NULL,id TEXT NOT NULL,created INTEGER NOT NULL,
      model TEXT NOT NULL,keyHash TEXT NOT NULL,reserved INTEGER NOT NULL,cost INTEGER,generation TEXT,input INTEGER,output INTEGER,PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS mobile_byok_rejections(owner TEXT NOT NULL,id TEXT NOT NULL,created INTEGER NOT NULL,
      keyHash TEXT NOT NULL,model TEXT NOT NULL,fingerprint TEXT NOT NULL,httpStatus INTEGER NOT NULL CHECK(httpStatus IN (402,429)));
    CREATE INDEX IF NOT EXISTS mobile_byok_rejected_time ON mobile_byok_rejections(owner,created);
    CREATE INDEX IF NOT EXISTS mobile_byok_rejected_request ON mobile_byok_rejections(owner,id);
    CREATE INDEX IF NOT EXISTS mobile_byok_time ON mobile_byok_usage(owner,created);
    CREATE TABLE IF NOT EXISTS mobile_byok_threads(owner TEXT NOT NULL,thread TEXT NOT NULL,keyHash TEXT NOT NULL,PRIMARY KEY(owner,thread),
      FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
  `);
  migrateMobileProviders(ledger);
  const personal = db.prepare("SELECT sealed,keyHash FROM mobile_provider_keys WHERE session=? AND provider='openrouter'");
  function info(session) {
    const key = personal.get(session.hash);
    return { enabled:settings.openRouterOAuth === true, connected:Boolean(key), settingsURL:key ? "https://openrouter.ai/keys/" + key.keyHash : null };
  }
  function start(session) {
    if (!settings.openRouterOAuth) throw new Fault(404, "provider_disabled");
    const verifier = randomBytes(32).toString("base64url"), state = randomBytes(32).toString("base64url");
    db.prepare("INSERT OR REPLACE INTO mobile_pkce VALUES (?,?,?,?)")
      .run(session.hash, digest(state), session.seal("openrouter-verifier", verifier), Date.now() + expiresIn);
    const url = new URL("https://openrouter.ai/auth");
    url.search = new URLSearchParams({ callback_url:settings.mobileOrigin + "/mobile/callback", state,
      code_challenge:createHash("sha256").update(verifier).digest("base64url"), code_challenge_method:"S256",
      limit:"1.00", expiration:"1-day", key_label:"StartupBot Mobile" }).toString();
    return { url:url.href };
  }
  async function complete(session, body,withSession) {
    if (!settings.openRouterOAuth || typeof body.code !== "string" || !body.code || body.code.length > 1024 ||
        typeof body.state !== "string" || body.state.length !== 43) throw new Fault(400, "invalid_callback");
    const pending = withSession(() => db.prepare("UPDATE mobile_pkce SET expires=0 WHERE session=? AND state=? AND expires>? RETURNING verifier")
      .get(session.hash, digest(body.state), Date.now()));
    if (!pending) throw new Fault(409, "invalid_callback");
    const response = await http(base + "auth/keys", { method:"POST", redirect:"error", signal:AbortSignal.timeout(15000),
      headers:{ "content-type":"application/json" }, body:JSON.stringify({ code:body.code,
        code_verifier:session.open("openrouter-verifier", pending.verifier), code_challenge_method:"S256" }) });
    const key = response.ok && (await response.json()).key;
    if (typeof key !== "string" || !key || key.length > 8192) throw new Fault(400, "provider_connection_failed");
    const access = await http(base + "key", { headers:{ authorization:"Bearer " + key }, redirect:"error", signal:AbortSignal.timeout(15000) });
    const data = access.ok && (await access.json()).data;
    if (!Number.isFinite(data?.limit_remaining) || data.limit_remaining <= 0) throw new Fault(402, "provider_limit_required");
    withSession(() => {
      if (!db.prepare("DELETE FROM mobile_pkce WHERE session=? AND state=? AND expires=0").run(session.hash, digest(body.state)).changes)
        throw new Fault(409, "invalid_callback");
      const saved = db.prepare(`INSERT INTO mobile_provider_keys(session,sealed,keyHash,provider) VALUES (?,?,?,'openrouter')
        ON CONFLICT(session) DO UPDATE SET sealed=excluded.sealed,keyHash=excluded.keyHash
        WHERE mobile_provider_keys.provider=excluded.provider`)
        .run(session.hash, session.seal("openrouter-key", key), digest(key));
      if (!saved.changes) throw new Fault(409,"provider_conflict");
    });
    return info(session);
  }
  function disconnect(session) {
    db.prepare("DELETE FROM mobile_pkce WHERE session=?").run(session.hash);
    db.prepare("DELETE FROM mobile_provider_keys WHERE session=? AND provider='openrouter'").run(session.hash);
    return info(session);
  }
  async function run(session, id, body, config, stream, expectedKeyHash) {
    const request = boundedRequest(body, config, session.owner), reserve = maximumCost(request, config);
    const fingerprint = digest(JSON.stringify(request));
    stream.signal.throwIfAborted();
    const {bearer,now} = ledger.tx(() => {
      const now = Date.now();
      const key = settings.openRouterOAuth && personal.get(session.hash);
      if (!key) throw new Fault(409,"provider_disconnected");
      const pin = db.prepare("SELECT keyHash FROM mobile_byok_threads WHERE owner=? AND thread=? AND provider='openrouter'").get(session.owner,stream.mobileThread);
      if (key.keyHash !== expectedKeyHash || pin?.keyHash !== expectedKeyHash) throw new Fault(409,"provider_conflict");
      ledger.assertRequestPayer(session.owner,id,"openrouter");
      const {settled,pending,carried} = personalUsage(db,session.owner,"openrouter",now);
      const exposure = settled + pending + carried;
      ledger.assertPersonalRetry(session.owner,id,"openrouter",key.keyHash,fingerprint);
      const recent = db.prepare(`SELECT (SELECT count(*) FROM mobile_byok_usage WHERE owner=:owner AND provider='openrouter' AND created>=:since)
        + (SELECT count(*) FROM mobile_byok_rejections WHERE owner=:owner AND provider='openrouter' AND created>=:since) AS n`).get({ owner:session.owner, since:now-60000 }).n;
      if (recent >= 10) throw new Fault(429, "account_rate_limit");
      if (exposure + reserve > 250000) throw new Fault(429, "provider_daily_limit");
      db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,provider,policy) VALUES (?,?,?,?,?,?,'openrouter',?)")
        .run(session.owner, id, now, config.model, key.keyHash, reserve, mobileModelPolicy(config));
      return {bearer:session.open("openrouter-key",key.sealed),now};
    });
    const response = await http(base + "chat/completions", { method:"POST", redirect:"error",
      signal:AbortSignal.any([stream.signal, AbortSignal.timeout(90000)]),
      headers:{ authorization:"Bearer " + bearer, "content-type":"application/json" },
      body:JSON.stringify({ ...request, stream:true }) });
    if (!response.ok) {
      if (response.status === 402 || response.status === 429) {
        ledger.tx(() => {
          db.prepare("INSERT INTO mobile_byok_rejections(owner,id,created,keyHash,model,fingerprint,httpStatus,provider) VALUES (?,?,?,?,?,?,?,'openrouter')")
            .run(session.owner,id,now,expectedKeyHash,config.model,fingerprint,response.status);
          const removed = db.prepare("DELETE FROM mobile_byok_usage WHERE owner=? AND id=? AND provider='openrouter' AND keyHash=? AND cost IS NULL")
            .run(session.owner,id,expectedKeyHash);
          if (!removed.changes) throw new Fault(409,"request_conflict");
        });
        throw new Fault(response.status, "provider_connection_failed");
      }
      if ([400,401,403,404,413,422].includes(response.status))
        db.prepare("UPDATE mobile_byok_usage SET cost=0 WHERE owner=? AND id=? AND provider='openrouter' AND keyHash=? AND cost IS NULL").run(session.owner,id,expectedKeyHash);
      throw new Fault(503, "provider_connection_failed");
    }
    const result = await consumeMobileStream(response, stream, generation => {
      db.prepare("UPDATE mobile_byok_usage SET generation=? WHERE owner=? AND id=? AND provider='openrouter' AND keyHash=? AND cost IS NULL").run(generation, session.owner, id,expectedKeyHash);
    });
    const usage = result.usage;
    if (Number.isFinite(usage?.cost) && usage.cost >= 0 && Number.isSafeInteger(Math.ceil(usage.cost * 1000000))) {
      const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
      db.prepare("UPDATE mobile_byok_usage SET cost=?,input=?,output=? WHERE owner=? AND id=? AND provider='openrouter' AND keyHash=? AND cost IS NULL")
        .run(Math.ceil(usage.cost * 1000000), count(usage.prompt_tokens), count(usage.completion_tokens), session.owner, id,expectedKeyHash);
    }
    return result;
  }
  return { info, start, complete, disconnect, run, keyHash:session => personal.get(session.hash)?.keyHash };
}
