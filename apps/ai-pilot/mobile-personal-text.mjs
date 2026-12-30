import { personalMessages, hostedContext } from "./account-openai.mjs";
import { randomUUID } from "node:crypto";
import { digest, Fault } from "./ledger.mjs";
import { usageSession } from "./mobile-byok-reconcile.mjs";
import { checkOpenAIExposure, dispatchOpenAI, quoteOpenAI } from "./mobile-openai-admission.mjs";

export async function personalText({ledger,profile,session,scope,body,send,http,native,check,verifyIssuer,recordCompletion}) {
  const {db}=ledger, owner=session.owner, thread=scope.threadId;
  const {provider,payer,model,id,key,prompt,confirmation}=body;
  const {policy,project,contextTokens}=profile ?? {};
  if (!policy?.enabled || provider!=="openai-direct") throw new Fault(404,"provider_disabled");
  const allowed=["provider","payer","model","id","prompt","account","historyGeneration","threadId","threadInstance"];
  if (send) allowed.push("confirmation","key");
  if (Object.keys(body).some(k=>!allowed.includes(k)) || payer!=="personal" ||
      typeof id!=="string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id) ||
      (send && !profile.hosted && (typeof key!=="string" || !/^[A-Za-z0-9_-]{1,512}$/.test(key))) ||
      typeof prompt!=="string" || !prompt.trim() || Buffer.byteLength(prompt)>8192) throw new Fault(400,"invalid_request");
  const current={owner,thread,id,provider,payer,model,keyHash:send && !profile.hosted ? digest(key) : profile.keyHash,sessionProof:usageSession(session)};
  if (profile.owner!==owner || profile.keyHash!==current.keyHash ||
      typeof project!=="string" || !/^proj_[A-Za-z0-9_-]{1,100}$/.test(project) ||
      !Number.isSafeInteger(contextTokens) || contextTokens<1 || Number(policy.maxInput)!==contextTokens)
    throw new Fault(409,"provider_conflict");
  const context=profile.hosted ? hostedContext : "current-prompt-only";
  const messages=profile.hosted ? personalMessages(db,owner,thread,prompt) : [{role:"user",content:prompt}];
  const {price,fingerprint,tariff}=quoteOpenAI(policy,current,messages,project);
  const expected=digest(JSON.stringify([scope,project,fingerprint,context]));
  function eligible() {
    check();
    if (db.prepare("SELECT 1 FROM mobile_history_writers WHERE owner=? AND expires>?").get(owner,Date.now()))
      throw new Fault(409,"turn_in_progress");
    const pin=db.prepare("SELECT provider,keyHash FROM mobile_byok_threads WHERE owner=? AND thread=?").get(owner,thread);
    const turns=db.prepare("SELECT state FROM mobile_turns WHERE owner=? AND thread=?").all(owner,thread);
    if (pin ? pin.provider!==provider || pin.keyHash!==current.keyHash : turns.length) throw new Fault(409,"provider_conflict");
    if (turns.length>=80) throw new Fault(409,"thread_full");
    if (turns.some(t=>["running","stopping"].includes(t.state))) throw new Fault(409,"turn_in_progress");
    if (db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND id=?").get(owner,id)) throw new Fault(409,"request_exists");
  }
  if (!send) {
    ledger.tx(()=>{ eligible(); checkOpenAIExposure(ledger,current,fingerprint,price.ceilingMicros); });
    if (quoteOpenAI(policy,current,messages,project).fingerprint!==fingerprint) throw new Fault(409,"confirmation_changed");
    return {provider,payer,model,...(profile.hosted ? {} : {project}),tariff,terms:policy,reservedMicros:price.ceilingMicros,confirmation:expected,
      context,billing:"requires-reconciliation"};
  }
  if (confirmation!==expected) throw new Fault(409,"confirmation_changed");
  // The expected digest also binds the session and unique turn ID. Admission
  // consumes that ID atomically before any outbound provider request.
  const credential=profile.hosted ? profile.approvedKey(expected) : key;
  const controller=new AbortController(), instance=randomUUID();
  let active,answer="";
  const finish=db.prepare(`UPDATE mobile_turns SET state=CASE WHEN state='stopping' THEN 'stopped' ELSE ? END,
    answer=CASE WHEN state='stopping' THEN '' ELSE ? END WHERE owner=? AND id=? AND state IN ('running','stopping')
    AND EXISTS(SELECT 1 FROM mobile_native_turn_instances WHERE owner=? AND id=? AND instance=?) RETURNING state`);
  try {
    const result=await dispatchOpenAI({ledger,policy,current,messages,fingerprint,key:credential,project,http,signal:controller.signal,
      admit() {
        eligible();
        db.prepare("INSERT OR IGNORE INTO mobile_byok_threads(owner,thread,keyHash,provider) VALUES (?,?,?,?)").run(owner,thread,current.keyHash,provider);
        native.preserveFirstTurnName(owner,thread,prompt);
        db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,state,created) VALUES (?,?,?,?,'running',?)").run(owner,thread,id,prompt,Date.now());
        db.prepare("INSERT INTO mobile_native_turn_instances VALUES (?,?,?)").run(owner,id,instance);
        db.prepare("UPDATE mobile_threads SET updated=? WHERE owner=? AND id=?").run(Date.now(),owner,thread);
        return true;
      },
      beforeDispatch() {
        active=native.startTurn(owner,thread,id,controller,instance,scope.historyGeneration);
        check();
        return true;
      },
      onDelta({text}) {
        check();
        answer+=text;
        active.append(text);
      }});
    if (!answer.trim()) throw new Fault(503,"openai_direct_outcome_unknown");
    await verifyIssuer();
    const state=result.finish==="stop"?"complete":"limited";
    ledger.tx(()=>{
      check();
      if (finish.get(state,answer,owner,id,owner,id,instance)?.state!==state) throw new Fault(409,"turn_interrupted");
      if (state==="complete") recordCompletion(owner,id,Date.now());
    });
    return {ok:true,threadId:thread,id,provider,payer,model,billing:"unverified"};
  } catch(error) {
    finish.get("interrupted","",owner,id,owner,id,instance);
    throw error;
  } finally {
    db.prepare("DELETE FROM mobile_native_turn_instances WHERE owner=? AND id=? AND instance=?").run(owner,id,instance);
    active?.end();
  }
}
