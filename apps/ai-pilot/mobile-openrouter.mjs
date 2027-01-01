import { personalCatalog } from "./personal-model-catalog.mjs";
import { withPhoneClock } from "./mobile-clock.mjs";
import { createHash, randomBytes } from "node:crypto";
import { migrateMobileProviders, personalUsage, personalDailyMicros } from "./mobile-byok-ledger.mjs";
import { parsePersonalJSON, personalCost } from "./mobile-byok-cost.mjs";
import { usageSession } from "./mobile-byok-reconcile.mjs";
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
    CREATE INDEX IF NOT EXISTS mobile_byok_usage_uuid_alias ON mobile_byok_usage(owner,id COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS mobile_byok_rejected_uuid_alias ON mobile_byok_rejections(owner,id COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS mobile_byok_rejected_time ON mobile_byok_rejections(owner,created);
    CREATE INDEX IF NOT EXISTS mobile_byok_rejected_request ON mobile_byok_rejections(owner,id);
    CREATE INDEX IF NOT EXISTS mobile_byok_time ON mobile_byok_usage(owner,created);
    CREATE TABLE IF NOT EXISTS mobile_byok_threads(owner TEXT NOT NULL,thread TEXT NOT NULL,keyHash TEXT NOT NULL,PRIMARY KEY(owner,thread),
      FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
  `);
  migrateMobileProviders(ledger);
  const personal = db.prepare("SELECT sealed,keyHash FROM mobile_provider_keys WHERE session=? AND provider='openrouter'");
  const catalog = personalCatalog(http,hash => settings.openRouterOAuth === true && personal.get(hash));
  function info(session) {
    const key = personal.get(session.hash);
    return { enabled:settings.openRouterOAuth === true, connected:Boolean(key), settingsURL:key ? "https://openrouter.ai/keys/" + key.keyHash : null };
  }
  function start(session,callbackPath="/mobile/callback") {
    if (!settings.openRouterOAuth) throw new Fault(404, "provider_disabled");
    const verifier = randomBytes(32).toString("base64url"), state = randomBytes(32).toString("base64url");
    db.prepare("INSERT OR REPLACE INTO mobile_pkce VALUES (?,?,?,?)")
      .run(session.hash, digest(state), session.seal("openrouter-verifier", verifier), Date.now() + expiresIn);
    const url = new URL("https://openrouter.ai/auth");
    url.search = new URLSearchParams({ callback_url:settings.mobileOrigin + callbackPath, state,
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
      if (settings.openRouterOAuth !== true || !db.prepare("DELETE FROM mobile_pkce WHERE session=? AND state=? AND expires=0").run(session.hash, digest(body.state)).changes)
        throw new Fault(409, "invalid_callback");
      const saved = db.prepare(`INSERT INTO mobile_provider_keys(session,sealed,keyHash,provider) VALUES (?,?,?,'openrouter')
        ON CONFLICT(session) DO UPDATE SET sealed=excluded.sealed,keyHash=excluded.keyHash
        WHERE mobile_provider_keys.provider=excluded.provider`)
        .run(session.hash, session.seal("openrouter-key", key), digest(key));
      if (!saved.changes) throw new Fault(409,"provider_conflict");
    });
    catalog.forget(session);
    return info(session);
  }
  function disconnect(session) {
    catalog.forget(session);
    db.prepare("DELETE FROM mobile_pkce WHERE session=?").run(session.hash);
    db.prepare("DELETE FROM mobile_provider_keys WHERE session=? AND provider='openrouter'").run(session.hash);
    return info(session);
  }
  async function run(session, id, body, config, stream, expectedKeyHash) {
    const original = boundedRequest(body, config, session.owner);
    const request = withPhoneClock(original, stream?.phoneClock), reserve = maximumCost(request, config);
    const fingerprint = digest(JSON.stringify(original));
    stream.signal.throwIfAborted();
    const {bearer,now} = ledger.tx(() => {
      stream.requireCurrentSession();
      const now = Date.now();
      ledger.requireOpen(session.owner);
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
      if (exposure + reserve > personalDailyMicros) throw new Fault(429, "provider_daily_limit");
      db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,provider,policy,sessionProof) VALUES (?,?,?,?,?,?,'openrouter',?,?)")
        .run(session.owner, id, now, config.model, key.keyHash, reserve, mobileModelPolicy(config),usageSession(session));
      return {bearer:session.open("openrouter-key",key.sealed),now};
    });
    try {
      stream.requireCurrentSession();
    } catch (error) {
      db.prepare(`DELETE FROM mobile_byok_usage WHERE owner=? AND id=? AND created=? AND keyHash=?
        AND provider='openrouter' AND cost IS NULL AND generation IS NULL`).run(session.owner,id,now,expectedKeyHash);
      throw error;
    }
    const response = await http(base + "chat/completions", { method:"POST", redirect:"error",
      signal:AbortSignal.any([stream.signal, AbortSignal.timeout(90000)]),
      headers:{ authorization:"Bearer " + bearer, "content-type":"application/json" },
      body:JSON.stringify({ ...request, stream:true }) });
    if (!response.ok) {
      if (response.status === 402 || response.status === 429) {
        ledger.tx(() => {
          if (!db.prepare("SELECT 1 FROM account_deletions WHERE owner=?").get(session.owner)) db.prepare("INSERT INTO mobile_byok_rejections(owner,id,created,keyHash,model,fingerprint,httpStatus,provider) VALUES (?,?,?,?,?,?,?,'openrouter')")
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
    const binding = {owner:session.owner,id,key:expectedKeyHash,proof:usageSession(session)};
    const bound = "owner=:owner AND id=:id AND provider='openrouter' AND keyHash=:key AND sessionProof=:proof AND cost IS NULL";
    const observe = db.prepare(`UPDATE mobile_byok_usage SET
      streamEvidence=CASE WHEN streamEvidence='conflict' OR :invalid OR (generation IS NOT NULL AND generation<>:generation)
        OR (streamUSD IS NOT NULL AND streamUSD<>:amount) THEN 'conflict' ELSE 'streaming' END,
      generation=coalesce(generation,:generation),streamUSD=coalesce(streamUSD,:amount),
      upstreamByok=CASE WHEN :upstream THEN 1 ELSE upstreamByok END WHERE ${bound}`);
    let recording = false;
    try {
      const result = await consumeMobileStream(response,stream,null,{
        parse:text => parsePersonalJSON(text,"cost"),
        observe(event,valid) {
          const usage = event?.usage, amount = personalCost(usage);
          recording = true;
          observe.run({...binding,generation:valid ? event.id : null,amount:valid ? amount?.decimal ?? null : null,
            invalid:Number(!valid || (usage?.cost != null && !amount)),upstream:Number(valid && usage?.is_byok === true)});
          recording = false;
        },
      });
      const usage = result.usage, amount = personalCost(usage);
      if (amount && usage.is_byok === false) ledger.tx(() => {
        if (ledger.generationConflict(session.owner,id,"openrouter",result.id)) return;
        const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
        db.prepare(`UPDATE mobile_byok_usage SET cost=:cost,input=:input,output=:output,upstreamByok=0,streamEvidence=NULL
          WHERE ${bound} AND generation=:generation AND streamUSD=:amount AND streamEvidence='streaming' AND upstreamByok IS NULL`)
          .run({...binding,generation:result.id,amount:amount.decimal,cost:amount.micros,
            input:count(usage.prompt_tokens),output:count(usage.completion_tokens)});
      });
      return result;
    } finally {
      if (!recording) db.prepare(`UPDATE mobile_byok_usage SET streamEvidence=NULL WHERE ${bound} AND streamEvidence='streaming'`).run(binding);
    }
  }
  return { info, start, complete, disconnect, run, listModels:catalog.list, keyHash:session => personal.get(session.hash)?.keyHash };
}
