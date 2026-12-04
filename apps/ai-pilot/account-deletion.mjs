import {randomBytes,randomUUID} from "node:crypto";
import {digest,Fault} from "./ledger.mjs";

const pending=["issuer-and-devices","shared-inbox-and-files","connected-apps","provider-keys","backups","financial-retention-review"];
const confirmation="erase-personal-gateway-data-and-request-account-review";

function proof(value) {
  if (typeof value!=="string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Fault(400,"invalid_receipt");
  return digest(value);
}

export function deletionQueue(db) {
  return db.prepare("SELECT id,owner,requested FROM account_deletions ORDER BY requested").all()
    .map(row=>({...row,state:"external_review_required",pending}));
}

export function accountDeletion(ledger,accounts) {
  const {db}=ledger;
  db.exec(`CREATE TABLE IF NOT EXISTS deletion_challenges(
      owner TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES mobile_sessions(handle) ON DELETE CASCADE,
      emailHash TEXT NOT NULL,proof TEXT UNIQUE NOT NULL,expires INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS deleted_mobile_login BEFORE INSERT ON mobile_sessions
      WHEN EXISTS(SELECT 1 FROM account_deletions WHERE owner=NEW.owner)
      BEGIN SELECT RAISE(ABORT,'account_closed'); END;`);
  for (const event of ["DELETE","UPDATE"]) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS retired_request_${event} AFTER ${event} ON requests
      WHEN EXISTS(SELECT 1 FROM account_deletions WHERE owner=OLD.owner)
      BEGIN
        DELETE FROM ai_schedule_runs WHERE owner=OLD.owner AND id=OLD.id
          AND NOT EXISTS(SELECT 1 FROM requests WHERE owner=OLD.owner AND id=OLD.id AND state='held');
        UPDATE users SET secret=NULL WHERE id=OLD.owner
          AND NOT EXISTS(SELECT 1 FROM requests WHERE owner=OLD.owner AND state='held');
      END;`);
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS retired_provider_secret AFTER UPDATE OF secret ON users
    WHEN NEW.secret IS NOT NULL AND EXISTS(SELECT 1 FROM account_deletions WHERE owner=NEW.id)
      AND NOT EXISTS(SELECT 1 FROM requests WHERE owner=NEW.id AND state='held')
    BEGIN UPDATE users SET secret=NULL WHERE id=NEW.id; END;`);
  function receipt(value) {
    const row=db.prepare("SELECT id,requested FROM account_deletions WHERE proof=?").get(proof(value));
    if (!row) throw new Fault(404,"receipt_not_found");
    return {...row,state:"external_review_required",gateway:"access_revoked_active_chat_removed",pending};
  }
  function eligible(owner) {
    if (db.prepare("SELECT 1 FROM mobile_byok_usage WHERE owner=? AND cost IS NULL LIMIT 1").get(owner))
      throw new Fault(409,"deletion_usage_pending");
    if (ledger.recurringOrder(owner) || db.prepare("SELECT 1 FROM orders WHERE owner=? AND state='pending'").get(owner))
      throw new Fault(409,"deletion_billing_pending");
  }
  function requireChallenge(user,session,value) {
    if (!db.prepare("SELECT 1 FROM deletion_challenges WHERE owner=? AND session=? AND emailHash=? AND proof=? AND expires>?")
      .get(session.owner,session.hash,digest(user.email),proof(value),Date.now())) throw new Fault(409,"deletion_expired");
  }
  async function start(user,session,authorize) {
    eligible(user.id);
    await accounts.requestOTP(user.email);
    const token=randomBytes(32).toString("base64url");
    ledger.tx(()=>{
      authorize();
      eligible(user.id);
      db.prepare("INSERT OR REPLACE INTO deletion_challenges VALUES (?,?,?,?,?)").run(user.id,session.hash,digest(user.email),proof(token),Date.now()+300000);
    });
    return {receipt:token};
  }
  function retire(owner,value) {
    eligible(owner);
    db.prepare("INSERT INTO account_deletions VALUES (?,?,?,?)").run(owner,randomUUID(),proof(value),Date.now());
    db.prepare("INSERT OR IGNORE INTO managed_suspensions SELECT id FROM users WHERE id=?").run(owner);
    db.prepare("UPDATE users SET token=?,secret=secret,engineToken=NULL,spendExtras=0 WHERE id=?").run(randomUUID(),owner);
    db.prepare(`INSERT INTO mobile_history_generations VALUES (?,1)
      ON CONFLICT(owner) DO UPDATE SET generation=generation+1`).run(owner);
    for (const table of ["mobile_sessions","wallet_sessions","invites","mobile_threads","mobile_reminders",
      "mobile_bot_models","mobile_excerpt_versions","mobile_reminder_versions","mobile_byok_rejections",
      "ai_schedule_quotes","ai_schedules","managed_rate"]) {
      db.prepare("DELETE FROM "+table+" WHERE owner=?").run(owner);
    }
    // A provider may still report usage. Retain only the job reference needed for reconciliation.
    db.prepare(`DELETE FROM ai_schedule_runs WHERE owner=? AND NOT EXISTS
      (SELECT 1 FROM requests r WHERE r.owner=ai_schedule_runs.owner AND r.id=ai_schedule_runs.id AND r.state='held')`).run(owner);
    db.prepare("UPDATE ai_schedule_runs SET output=NULL,status='retired' WHERE owner=?").run(owner);
    db.prepare("UPDATE orders SET url=NULL WHERE owner=?").run(owner);
    return receipt(value);
  }
  async function confirm(user,session,body,authorize) {
    if (body.confirm!==confirmation) throw new Fault(400,"invalid_confirmation");
    requireChallenge(user,session,body.receipt);
    const fresh=await accounts.verifyOTP(user.email,body.otp);
    try {
      const verified=await accounts.me(fresh.accountToken,{requireVerifiedEmail:true});
      const original=await accounts.me(session.token,{requireVerifiedEmail:true});
      if ([verified,original,fresh.user].some(x=>x.id!==user.id || x.email!==user.email))
        throw new Fault(409,"account_changed");
      return ledger.tx(()=>{
        authorize();
        requireChallenge(user,session,body.receipt);
        return retire(user.id,body.receipt);
      });
    } finally {
      // Issuer-wide revocation is still a separate pending task even if the temporary sign-in ends.
      await accounts.signOut(fresh.accountToken).catch(()=>{});
    }
  }
  return {start,confirm,receipt};
}

export function deletionPreflight(email) {
  const unavailable=()=>new Fault(409,"deletion_identity_unavailable");
  if (typeof email!=="string" || email.length>254) throw unavailable();
  const parts=email.split("@");
  const [local,domain]=parts;
  if (parts.length!==2 || local.length<2 || local.length>64 || !/^[a-z0-9][a-z0-9._+-]*$/i.test(local) ||
      local.endsWith(".") || local.includes("..")) throw unavailable();
  const labels=domain.split(".");
  if (labels.length<2 || labels[0].length<2 ||
      labels.some(label=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) throw unavailable();
  return {version:1,acceptanceState:"external_review_required",maskedEmail:local[0]+"***@"+domain[0]+"***"};
}
