import { textForControlCheck } from "./opc-ken-turn.mjs";
import { Fault } from "./ledger.mjs";

const fields = { legalName: 160, number: 80, authority: 160, issuedOn: 10 };

function invalid() { throw new Fault(400, "opc_invalid"); }

function registrationOf(input) {
  if (input === null) return null;
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !Object.hasOwn(fields,key))) invalid();
  const value = {};
  for (const [field,limit] of Object.entries(fields)) {
    const raw = input[field];
    if (typeof raw !== "string" || raw.length > limit) invalid();
    const checked = field === "legalName" || field === "authority" ? textForControlCheck(raw) : raw;
    if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(checked)) invalid();
    value[field] = raw.trim();
  }
  if (!value.legalName) invalid();
  const date = value.issuedOn;
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000") ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date)) invalid();
  return value;
}

export function companyRegistrations(db) {
  db.exec('CREATE TABLE IF NOT EXISTS opc_registrations('+
    'owner TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,data TEXT,PRIMARY KEY(owner,id));'+
    'CREATE TRIGGER IF NOT EXISTS opc_registration_removed AFTER DELETE ON opc_companies BEGIN '+
    'DELETE FROM opc_registrations WHERE owner=OLD.owner AND id=OLD.id; END;'+
    "CREATE TRIGGER IF NOT EXISTS opc_registration_revoked AFTER UPDATE OF state ON opc_companies "+
    "WHEN json_extract(NEW.state,'$.profile.revoked')=1 BEGIN "+
    "UPDATE opc_registrations SET data=NULL,revision=revision+1 WHERE owner=NEW.owner AND id=NEW.id AND data IS NOT NULL; END;");
  const find = db.prepare("SELECT revision,data FROM opc_registrations WHERE owner=? AND id=?");
  const put = db.prepare("INSERT INTO opc_registrations(owner,id,revision,data) VALUES(?,?,?,?) "+
    "ON CONFLICT(owner,id) DO UPDATE SET revision=excluded.revision,data=excluded.data");
  return (owner, body, state) => {
    if (!db.isTransaction || state.profile.revoked) throw new Fault(403,"opc_disabled");
    const {id,action} = body;
    const row = find.get(owner,id);
    const revision = row?.revision ?? 0;
    if (action === "registrationRead") {
      return {id,revision,registration:row?.data ? registrationOf(JSON.parse(row.data)) : null};
    }
    if (action !== "registrationSave") invalid();
    if (state.paused) throw new Fault(409,"opc_paused");
    if (body.revision !== revision) throw new Fault(409,"opc_changed");
    const registration = registrationOf(body.registration);
    put.run(owner,id,revision+1,registration === null ? null : JSON.stringify(registration));
    return {id,revision:revision+1,registration};
  };
}
