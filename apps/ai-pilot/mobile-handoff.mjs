import { randomUUID } from "node:crypto";
import { Fault } from "./ledger.mjs";
import { sealDraft } from "../../electron/mobile-desktop-envelope.mjs";
import { ControlPlaneError } from "../../electron/control-plane-client.mjs";

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const uncertain = () => new Fault(409,"desktopUnconfirmed");

export function mobileHandoff(db,accounts) {
  db.exec(`CREATE TABLE IF NOT EXISTS mobile_handoff_sources(
    owner TEXT NOT NULL,source TEXT NOT NULL,revision TEXT NOT NULL,
    PRIMARY KEY(owner,source),FOREIGN KEY(owner,source) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_handoff_attempts(
    owner TEXT NOT NULL,source TEXT NOT NULL,id TEXT NOT NULL,session TEXT NOT NULL,received INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(owner,source),FOREIGN KEY(owner,source) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE)`);
  const sourceRow = db.prepare("SELECT id,prompt FROM mobile_turns WHERE owner=? AND thread=? AND id=? AND state='computer_needed'");
  const prior = db.prepare("SELECT id,session,received FROM mobile_handoff_attempts WHERE owner=? AND source=?");
  async function call(session,body,operation) {
    try { return await accounts.mobileDesktopDraft(session.token,body,operation); }
    catch (error) {
      if (!(error instanceof ControlPlaneError)) throw error;
      if (error.status === 401) throw new Fault(401,"signed_out");
      throw uncertain();
    }
  }
  async function transfer(session,body,write,authorize,receivedText,generation,validateChoice) {
    const {owner} = session;
    const {thread,source} = body;
    if (!uuid.test(thread) || !uuid.test(source)) throw new Fault(400,"invalid_message");
    let revision;
    const check = () => {
      authorize();
      const turn=sourceRow.get(owner,thread,source);
      if (!turn) throw new Fault(404,"not_found");
      if (body.choiceRevision && body.prompt !== turn.prompt) throw uncertain();
      const current=db.prepare("SELECT revision FROM mobile_handoff_sources WHERE owner=? AND source=?").get(owner,source);
      if (revision && revision !== current?.revision) throw uncertain();
      revision = current?.revision ?? randomUUID();
      if (!current) db.prepare("INSERT INTO mobile_handoff_sources VALUES (?,?,?)").run(owner,source,revision);
      return turn;
    };
    const row = write(check);
    const existing = prior.get(owner,source);
    const markReceived = id => write(() => {
      check();
      const updated=db.prepare("UPDATE mobile_handoff_attempts SET received=1 WHERE owner=? AND source=? AND id=?").run(owner,source,id);
      if (!updated.changes) throw uncertain();
      db.prepare("UPDATE mobile_turns SET answer=? WHERE owner=? AND id=?").run(receivedText,owner,source);
      return {state:"received"};
    });
    const track = async attempt => {
      if (attempt.received) return {state:"received"};
      if (attempt.session !== session.hash) throw uncertain();
      const status = await call(session,{id:attempt.id},"status");
      if (status.state === "received") return markReceived(attempt.id);
      write(check);
      return {state:status.state};
    };
    if (existing) return track(existing);
    if (body.statusOnly) throw uncertain();
    const purpose = JSON.stringify(["transfer",thread,source,generation,revision,session.draftFingerprint(source,row.prompt)]);
    if (body.selection == null) {
      const id = randomUUID();
      const targets = await call(session,{id, fingerprint:session.draftFingerprint(id,row.prompt),selectOnly:true},"targets");
      try {
        const user = await accounts.me(session.token,{requireVerifiedEmail:true});
        if (user.id !== owner) throw new Fault(401,"signed_out");
      } catch (error) {
        if (!(error instanceof ControlPlaneError)) throw error;
        throw error.status === 401 || error.status === 403 ? new Fault(401,"signed_out") : new Fault(503,"account_unavailable");
      }
      write(() => { check(); validateChoice(); });
      if (targets.state !== "choose" || !Array.isArray(targets.devices)) return {state:"offline"};
      const expires = Date.now()+120000;
      const devices = targets.devices.filter(d=>uuid.test(d.id) && uuid.test(d.listener) && typeof d.name==="string").map(d=>({
        label:d.name+" · "+d.listener.slice(0,8),
        selection:session.seal(purpose,JSON.stringify({id,target:d.id,listener:d.listener,expires})).toString("base64url"),
      }));
      return {state:devices.length ? "choose" : "offline",devices};
    }
    let selected;
    try {
      if (typeof body.selection !== "string" || body.selection.length>2048) throw Error();
      selected=JSON.parse(session.open(purpose,Buffer.from(body.selection,"base64url")));
    } catch { throw new Fault(409,"invalid_target"); }
    if (selected.expires<=Date.now()) throw new Fault(409,"desktopSelectionExpired");
    const {id,target,listener}=selected;
    const route={id,target,fingerprint:session.draftFingerprint(id,row.prompt)};
    const ready=await call(session,route,"targets");
    if (ready.state!=="ready" || ready.id!==target || ready.listener!==listener) throw new Fault(409,"desktopSelectionExpired");
    const envelope=await sealDraft(row.prompt,ready.publicKey,id,listener);
    const claimed = write(() => {
      check();
      validateChoice();
      if (selected.expires<=Date.now()) throw new Fault(409,"desktopSelectionExpired");
      return db.prepare("INSERT OR IGNORE INTO mobile_handoff_attempts(owner,source,id,session) VALUES (?,?,?,?)").run(owner,source,id,session.hash).changes;
    });
    if (!claimed) return track(prior.get(owner,source));
    const result=await call(session,{...route,installation:target,listener,envelope},"offer");
    write(check);
    if (["offline","busy","choose"].includes(result.state)) {
      write(() => db.prepare("DELETE FROM mobile_handoff_attempts WHERE owner=? AND source=? AND id=? AND received=0").run(owner,source,id));
      return {state:result.state === "choose" ? "offline" : result.state};
    }
    if (result.state==="received") return markReceived(id);
    return {state:result.state};
  }
  return {transfer};
}
