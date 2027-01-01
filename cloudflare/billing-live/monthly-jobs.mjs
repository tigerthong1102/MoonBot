// An alarm is a wake-up, never payment evidence. Retry GETs, never checkout,
// key creation of unknown outcome or inference. Backlog continues in later alarms.
const hour = 3600000;
export const checkoutReview = Object.freeze({ automatic: 0, manual: 1, awaitingNotice: 2 });
const unresolvedNotice = `EXISTS (SELECT 1 FROM hosted_payment_notices n
  WHERE n.orderId=p.orderId OR (n.orderId IS NULL AND n.observed>=o.created))`;
const pending = `FROM monthly_pending p JOIN ai_contracts c ON c.orderId=p.orderId
  JOIN orders o ON o.id=p.orderId WHERE c.state='pending' AND c.retired=0 AND
  (p.review=${checkoutReview.automatic} OR
    (p.review=${checkoutReview.awaitingNotice} AND NOT ${unresolvedNotice}))`;
const eligible = `FROM grants g JOIN ai_contracts c ON c.orderId=g.orderId
  JOIN ai_periods p ON p.grantId=g.id LEFT JOIN ai_keys k ON k.grantId=g.id
  LEFT JOIN monthly_retry r ON r.grantId=g.id`;
const activate = `k.grantId IS NULL AND c.state='active' AND c.retired=0 AND p.frozen=0
  AND g.end>? AND coalesce(r.attempts,0)<8
  AND NOT EXISTS (SELECT 1 FROM ai_paid_upgrades u
    LEFT JOIN ai_keys old ON old.grantId=u.previousGrantId
    WHERE u.grantId=g.id AND old.state IS NOT 'disabled')`;
// A failed assignment can leave a live provider key on an active grant.
// Finish that cleanup on its own retry schedule, even before the period ends.
const disable = `(k.state='disabling' OR (k.state='ready' AND
  (p.frozen=1 OR c.state='canceled' OR c.retired=1 OR g.end<=?)))`;
const settlement = `FROM requests r JOIN ai_evidence e ON r.owner=e.owner AND r.id=e.request
  LEFT JOIN ai_retries q ON q.owner=r.owner AND q.request=r.id
  WHERE r.state='held' AND coalesce(q.attempts,0)<8`;
const allocated = `FROM requests r JOIN allocations a ON a.owner=r.owner AND a.request=r.id`;
const held = `WHERE r.owner=? AND a.grantId=? AND r.state='held'`;

export function monthlyJobs(s,payments,ai,resumeAt) {
  // A new paid period has its own key and concurrency limit. Keep all older
  // holds in the ledger and funding exposure until their receipts are verified.
  s.ledger.inFlight = (owner,grantId) =>
    s.get('SELECT count(*) n '+allocated+' '+held,owner,grantId).n;
  function receiptReview(g) {
    // Allow the provider's 45-second request to finish before flagging a
    // missing generation. Never release a hold or dispatch a replacement.
    return !!s.get(`SELECT 1 ${allocated}
      LEFT JOIN ai_evidence e ON e.owner=r.owner AND e.request=r.id
      LEFT JOIN ai_retries q ON q.owner=r.owner AND q.request=r.id
      ${held} AND ((e.generation IS NULL AND r.created<=?) OR q.attempts>=8) LIMIT 1`,
      g.owner,g.id,Date.now()-60000);
  }
  async function checkOrder(id) {
    const now = Date.now();
    const row = s.get('SELECT p.orderId,p.attempts,p.review,o.created,o.owner '+pending+' AND p.orderId=? AND p.nextAt<=?',id,now);
    if (!row) return;
    const c = s.contract(row.owner);
    if (!c?.url || !c.session) {
      if (now - row.created > 60000) {
        s.run('UPDATE monthly_pending SET review=? WHERE orderId=?',checkoutReview.manual,id);
        s.audit('checkout_review',id,{reason:'missing_session'});
      } else s.run('UPDATE monthly_pending SET nextAt=? WHERE orderId=?',now+60000,id);
      return;
    }
    if (resumeAt() > now) return;
    const delay = Math.min(6*hour,30000 * 2 ** Math.min(10,row.attempts));
    const expires = row.created + 25*hour + 60000;
    const next = now < expires ? Math.min(expires,now+delay) : now+hour;
    s.run('UPDATE monthly_pending SET attempts=attempts+1,nextAt=? WHERE orderId=?',next,id);
    let waiting=false;
    try {
      await payments.checkPending(c,async () => {
        const current = s.contract(row.owner);
        if (current?.orderId !== id || current.session !== c.session || current.state !== 'pending')
          throw Error('subscription_changed');
      });
    } catch (error) {
      if (error.message === 'checkout_expired') return;
      waiting=error.unboundNotice===true;
      if (error.status === 429 && Number.isSafeInteger(error.retryAt))
        s.run('UPDATE monthly_pending SET nextAt=max(nextAt,?) WHERE orderId=?',error.retryAt,id);
      // Processing, paid-but-not-yet-settled, or an unavailable provider all retain the reservation.
    }
    const retireAfter = s.get('SELECT retireAfter FROM hosted_checkout_windows WHERE orderId=?',id)?.retireAfter;
    if (row.attempts >= 23 && now >= expires && retireAfter > now) {
      s.run('UPDATE monthly_pending SET nextAt=max(nextAt,?) WHERE orderId=?',retireAfter+60000,id);
      return;
    }
    if (row.attempts >= 23 && now >= expires && s.contract(row.owner)?.state === 'pending') {
      if (s.run(`UPDATE monthly_pending SET review=? WHERE orderId=? AND attempts=? AND review=?`,
        waiting ? checkoutReview.awaitingNotice : checkoutReview.manual,id,row.attempts+1,row.review).changes)
        s.audit('checkout_review',id,{reason:waiting?'unbound_notice':'pending_readback'});
    }
  }

  async function keyJob(id,creating) {
    try {
      if (creating) {
        if (!s.availableModels().length) await ai.refreshRoutes();
        await ai.activate(id);
        if (!s.get("SELECT 1 FROM ai_keys WHERE grantId=? AND state='ready'",id)) throw Error('key_pending');
      } else await ai.disable(id);
      s.run('DELETE FROM monthly_retry WHERE grantId=?',id);
    } catch {
      // disable() can fail at its first metadata read, before it records
      // 'disabling'. Never retry a creation with an unknown provider identity.
      if (creating) s.run("UPDATE ai_keys SET state='disabling' WHERE grantId=? AND state='assigning'",id);
      const attempt = (s.get('SELECT attempts FROM monthly_retry WHERE grantId=?',id)?.attempts ?? 0)+1;
      s.run(`INSERT INTO monthly_retry VALUES(?,?,?) ON CONFLICT(grantId)
        DO UPDATE SET nextAt=excluded.nextAt,attempts=excluded.attempts`,
        id,Date.now()+Math.min(hour,15000*2**Math.min(8,attempt-1)),attempt);
      if (attempt === 8 || (creating && s.get('SELECT 1 FROM ai_keys WHERE grantId=?',id)))
        s.audit('monthly_key_review',id,{creating});
    }
  }

  function needsAI(now) {
    if (s.get('SELECT 1 FROM grants WHERE end>? LIMIT 1',now)) return true;
    // Expiry does not release held charges or revoke a provider key.
    if (!s.get('SELECT 1 FROM monthly_identity WHERE keyId IS NOT NULL')) return false;
    return !!(s.get("SELECT 1 FROM ai_keys WHERE state IN ('ready','disabling','assigning') AND hash IS NOT NULL LIMIT 1") ||
      s.get('SELECT 1 '+settlement+' LIMIT 1'));
  }

  function nextAlarm() {
    const now = Date.now();
    const resume = resumeAt();
    const dates = [
      s.get('SELECT min(p.nextAt) due '+pending).due,
      s.get("SELECT min(nextAt) due FROM hosted_events WHERE state IN ('queued','waiting_notice')").due,
    ].filter(Number.isSafeInteger).map(due => Math.max(due,resume));
    if (ai) dates.push(
      s.get('SELECT min(max(g.start,coalesce(r.nextAt,0))) due '+eligible+' WHERE '+activate,now).due,
      s.get('SELECT min(coalesce(r.nextAt,0)) due '+eligible+' WHERE '+disable,now).due,
      s.get("SELECT min(g.end) due FROM grants g JOIN ai_keys k ON k.grantId=g.id WHERE k.state='ready' AND g.end>?",now).due,
      s.get('SELECT min(max(r.created+8000,coalesce(q.nextAt,0))) due '+settlement).due,
    );
    if (!ai && needsAI(now)) dates.push(now+15*60000);
    const first = Math.min(...dates.filter(Number.isSafeInteger));
    return Number.isFinite(first) ? Math.max(now+500,first) : null;
  }

  async function tick() {
    const now = Date.now();
    const rows = s.all('SELECT p.orderId '+pending+' AND p.nextAt<=? ORDER BY p.nextAt LIMIT 3',now);
    for (const row of rows) await checkOrder(row.orderId);
    if (resumeAt() <= Date.now()) await payments.drain();
    if (ai) {
      const closing = s.all('SELECT g.id '+eligible+' WHERE '+disable+
        ' AND coalesce(r.nextAt,0)<=? ORDER BY g.end LIMIT 2',now,now);
      for (const row of closing) await keyJob(row.id,false);
      const fresh = s.all('SELECT g.id '+eligible+' WHERE '+activate+
        ' AND g.start<=? AND coalesce(r.nextAt,0)<=? ORDER BY g.start LIMIT 2',now,now,now);
      for (const row of fresh) await keyJob(row.id,true);
      await ai.drain();
    }
    s.run(`DELETE FROM monthly_pending WHERE orderId IN
      (SELECT orderId FROM ai_contracts WHERE state<>'pending' OR retired=1)`);
    return nextAlarm();
  }
  return {tick,checkOrder,receiptReview};
}
