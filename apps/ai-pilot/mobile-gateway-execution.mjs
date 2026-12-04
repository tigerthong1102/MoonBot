import { digest } from "./ledger.mjs";
import { gatewayMessages } from "./mobile-gateway-text.mjs";
import { gatewayCatalog } from "./mobile-gateway-catalog.mjs";

function check(ok) {
  if (!ok) throw new Error("gateway_execution_refused");
}
const hash = value => digest(JSON.stringify(value));
const proof = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const count = n => Number.isSafeInteger(n) && n >= 0;
const freeze = value => {
  for (const child of Object.values(value)) if (child && typeof child === "object") freeze(child);
  return Object.freeze(value);
};

export function gatewayExecution({ledger,scope,drivers,accounting,now=Date.now}) {
  const {db} = ledger;
  db.exec(`CREATE TABLE IF NOT EXISTS gateway_pins(
    owner TEXT, id TEXT, fingerprint TEXT NOT NULL, state TEXT NOT NULL, evidence TEXT,
    PRIMARY KEY(owner,id)); CREATE INDEX IF NOT EXISTS gateway_blocked_owner ON gateway_pins(owner) WHERE state='blocked';
    CREATE TABLE IF NOT EXISTS gateway_wire_v1(
      owner TEXT NOT NULL,id TEXT NOT NULL,wireHash TEXT NOT NULL,legacyFingerprint TEXT NOT NULL,
      PRIMARY KEY(owner,id),FOREIGN KEY(owner,id) REFERENCES gateway_pins(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS gateway_pending_evidence(
      ticket INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS gateway_pending_owner ON gateway_pending_evidence(owner)`);
  check(typeof accounting.blockOwner==="function");
  const read = (owner,id) => db.prepare("SELECT * FROM gateway_pins WHERE owner=? AND id=?").get(owner,id);
  function available(account) {
    check(!db.prepare(`SELECT 1 FROM gateway_pins WHERE owner=? AND state='blocked'
      UNION ALL SELECT 1 FROM gateway_pending_evidence WHERE owner=? LIMIT 1`).get(account,account));
  }
  function current(request,useAdmittedWire=false) {
    check(db.isTransaction);
    const {id,choice,prompt} = request;
    check(Object.keys(request).sort().join() === "choice,id,prompt" && typeof id === "string" &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) &&
      typeof prompt === "string" && prompt.trim() && prompt.isWellFormed() && Buffer.byteLength(prompt)<=8192);
    const {account,instances,sessionProof,historyGeneration,threadId,threadInstance,termsProof,skill,system} = scope(db);
    check(proof(sessionProof) && proof(termsProof) && count(historyGeneration) &&
      [threadId,threadInstance,skill,system].every(v=>typeof v==="string" && v.trim() && v.isWellFormed()));
    const review = freeze(gatewayCatalog(account,instances,drivers).review(choice));
    const driver = drivers.find(d=>d.driverKind===choice.driverKind);
    check(typeof driver.prepareExecution==="function");
    const {revision,credentialProof,tariffProof,validFrom,expiresAt,reserveMicros,start} =
      driver.prepareExecution(instances.find(i=>i.instanceId===choice.instanceId),review);
    check([revision,credentialProof,tariffProof].every(proof) && count(validFrom) && count(expiresAt) &&
      count(reserveMicros) && reserveMicros>0 && typeof start==="function");
    check(typeof driver.encodeText==="function");
    let wire,wireHash,legacyFingerprint;
    if(useAdmittedWire) {
      const stored=db.prepare("SELECT wireHash,legacyFingerprint FROM gateway_wire_v1 WHERE owner=? AND id=?").get(account,id);
      check(stored);
      ({wireHash,legacyFingerprint}=stored);
    } else {
      const messages=gatewayMessages(db,account,threadId,system,prompt);
      ({wire,legacyFingerprint}=driver.encodeText(review,freeze(messages)));
      check(typeof wire==="string" && wire.length && wire.isWellFormed());
      wireHash=digest(Buffer.from(wire,"utf8"));
    }
    check(proof(wireHash) && proof(legacyFingerprint));
    const pin = freeze({schema:"gateway-wire-v1",wireHash,legacyFingerprint,termsProof,skill,systemHash:digest(system),
      id,review,sessionProof,historyGeneration,threadId,threadInstance,promptHash:digest(prompt),
      revision,credentialProof,tariffProof,validFrom,expiresAt,reserveMicros});
    available(account);
    fresh(pin);
    return {pin,confirmation:hash(pin),start,wire};
  }
  function fresh(pin) {
    const time = now();
    check(count(time) && time>=pin.validFrom && time<pin.expiresAt);
  }
  function quote(request) {
    const input=structuredClone(request);
    const {pin,confirmation} = ledger.tx(()=>{
      const old=read(input.choice.account,input.id);
      const bound=current(input,old?.state==="observed");
      if(old) check(old.fingerprint===bound.confirmation);
      return bound;
    });
    fresh(pin);
    return {confirmation,choice:pin.review.choice,reserveMicros:pin.reserveMicros,expiresAt:pin.expiresAt};
  }
  async function send(input,confirmation,signal) {
    const request = structuredClone(input);
    const {id,choice:{account}} = request;
    const receipt = {id,status:"observed",settlement:"pending"};
    function match(useAdmittedWire=false) {
      const bound = current(request,useAdmittedWire);
      check(bound.confirmation===confirmation);
      return bound;
    }
    function transition(from,to) {
      check(db.prepare("UPDATE gateway_pins SET state=? WHERE owner=? AND id=? AND fingerprint=? AND state=?")
        .run(to,account,id,confirmation,from).changes===1);
    }
    const pin = ledger.tx(()=>{
      const old = read(account,id);
      const bound = match(old?.state==="observed");
      if (old) {
        check(old.fingerprint===confirmation && old.state==="observed");
        return null;
      }
      db.prepare("INSERT INTO gateway_pins VALUES(?,?,?,'held',NULL)").run(account,id,confirmation);
      db.prepare("INSERT INTO gateway_wire_v1 VALUES(?,?,?,?)").run(account,id,bound.pin.wireHash,bound.pin.legacyFingerprint);
      check(accounting.reserve(db,bound.pin)===true);
      match();
      return bound.pin;
    });
    if (!pin) return receipt;
    let attempted = false;
    let failed = false;
    let closed = false;
    function blockPin() {
      check(db.prepare("UPDATE gateway_pins SET state='blocked' WHERE owner=? AND id=? AND fingerprint=?")
        .run(account,id,confirmation).changes===1);
    }
    function blockOwner() {
      blockPin();
      db.exec("SAVEPOINT accounting_fence");
      try {
        check(accounting.blockOwner(db,pin,"invalid_evidence")===true);
      } catch {
        db.exec("ROLLBACK TO accounting_fence");
      } finally {
        db.exec("RELEASE accounting_fence");
      }
    }
    function observe(eventData) {
      let accepted;
      let ticket;
      let hookAttempted = false;
      function finish() {
        check(db.prepare("DELETE FROM gateway_pending_evidence WHERE ticket=? AND owner=? AND id=?")
          .run(ticket,account,id).changes===1);
      }
      try {
        // A full adapter rollback must leave an independently committed owner fence.
        ticket = ledger.tx(()=>db.prepare("INSERT INTO gateway_pending_evidence(owner,id) VALUES(?,?)")
          .run(account,id).lastInsertRowid);
        const {generation,inputTokens,outputTokens,model} = eventData;
        check(typeof generation==="string" && generation.isWellFormed() && generation.trim() && generation.length<=256 &&
          typeof model==="string" && model.isWellFormed() && count(inputTokens) && count(outputTokens));
        const event = freeze({generationHash:digest(generation),modelHash:digest(model),inputTokens,outputTokens});
        accepted = ledger.tx(()=>{
          const row = read(account,id);
          check(row?.fingerprint===confirmation);
          const valid = !closed && !failed && row.state==="attempted" && model===pin.review.choice.model &&
            outputTokens<=pin.review.model.maxOutput && (!row.evidence || row.evidence===hash(event));
          const permitted = accounting.record(db,pin,event,valid);
          check(typeof permitted==="boolean");
          db.prepare("UPDATE gateway_pins SET evidence=?,state=? WHERE owner=? AND id=?")
            .run(hash(event),valid && permitted ? "attempted":"blocked",account,id);
          if (!valid || !permitted) {
            hookAttempted = true;
            blockOwner();
          }
          finish();
          return valid && permitted;
        });
      } catch {
        failed = true;
        try {
          ledger.tx(()=>{
            if (hookAttempted) blockPin();
            else blockOwner();
            if (ticket!==undefined) finish();
          });
        } catch {
          ledger.tx(blockPin);
        }
      }
      if (!accepted) {
        failed = true;
        throw new Error("gateway_evidence_refused");
      }
    }
    try {
      ledger.tx(()=>{
        check(accounting.verifyHold(db,pin)===true);
        match();
        transition("held","attempted");
      });
      let final;
      db.exec("BEGIN");
      try {
        final=match();
        db.exec("COMMIT");
      } catch(error) {
        if(db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
      const {start,wire}=final;
      available(account);
      fresh(pin);
      signal?.throwIfAborted();
      attempted = true;
      const done = await start({wire,signal,observe});
      closed = true;
      ledger.tx(()=>{
        check(done===true && !failed && read(account,id)?.evidence);
        match(true);
        transition("attempted","observed");
      });
      return receipt;
    } catch {
      closed = true;
      db.prepare("UPDATE gateway_pins SET state=? WHERE owner=? AND id=? AND fingerprint=? AND state IN ('held','attempted')")
        .run(attempted?"uncertain":"unsent",account,id,confirmation);
      throw new Error("gateway_reconciliation_required");
    }
  }
  return {quote,send};
}
