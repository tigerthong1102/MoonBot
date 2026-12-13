import {Fault} from "./ledger.mjs";
import {requireFresh} from "./opc-work.mjs";
import {objectiveContract,specialistIds} from "./opc-objective.js";

const positive=n=>Number.isSafeInteger(n)&&n>0;
const check=(ok,reason="opc_changed")=>{if(!ok)throw new Fault(409,reason);};

// Server only. The commercial gateway owns entitlement, requests, holds and
// settlement. This index never issues credit or stores prompts or results.
export function objectiveAdmission(s) {
  const {db}=s;
  db.exec(`CREATE TABLE IF NOT EXISTS opc_attribution(
    owner TEXT NOT NULL, period TEXT NOT NULL, company TEXT NOT NULL,
    objective TEXT NOT NULL, task TEXT NOT NULL, parent TEXT, role TEXT NOT NULL,
    request TEXT NOT NULL, PRIMARY KEY(owner,request), UNIQUE(owner,task),
    FOREIGN KEY(owner,request) REFERENCES requests(owner,id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS opc_exposure ON opc_attribution(owner,period,company,objective);`);
  const get=(sql,...params)=>db.prepare(sql).get(...params);
  // resolve must synchronously re-read a trusted, approved server-side task
  // and current limits. Never take an approval or identity from the payload.
  return function bind(owner,request,model,resolve,verifySession) {
    function approved() {
      const a=resolve(owner,request);
      check(a?.approved===true && a.owner===owner && a.request===request && a.model===model);
      const g=s.active(owner);
      check(g.owner===owner && g.id===a.period);
      const row=get("SELECT revision,state FROM opc_companies WHERE owner=? AND id=?",owner,a.company);
      check(row && row.revision===a.revision);
      const state=JSON.parse(row.state);
      requireFresh(state,Date.now());
      check(a.role==="ken" || (specialistIds.includes(a.role) && objectiveContract(a.role,state.profile).ready));
      check([a.objective,a.task].every(id=>typeof id==="string" && id.length>0));
      check([a.companyLimit,a.objectiveLimit,a.taskLimit].every(positive) &&
        a.taskLimit<=a.objectiveLimit && a.objectiveLimit<=a.companyLimit && a.companyLimit<=g.credits,"opc_limit");
      return a;
    }
    const first=approved();
    const identity=JSON.stringify([first.period,first.company,first.revision,first.objective,first.task,first.parent,first.role]);
    function current() {
      const a=approved();
      check(JSON.stringify([a.period,a.company,a.revision,a.objective,a.task,a.parent,a.role])===identity);
      return a;
    }
    return {
      async authorize(){await verifySession();current();},
      record(amount) {
        check(db.isTransaction && positive(amount));
        const a=current();
        const {period,company,objective,task,parent,role}=a;
        const hold=get(`SELECT a.held FROM requests r JOIN allocations a ON a.owner=r.owner AND a.request=r.id
          JOIN usage_details d ON d.owner=r.owner AND d.requestId=r.id
          WHERE r.owner=? AND r.id=? AND r.state='held' AND r.fingerprint=? AND a.grantId=? AND d.model=?`,
          owner,request,period,period,model);
        check(hold?.held===amount);
        const scope=[owner,period,company,objective];
        if(parent===null) {
          check(role==="ken" && !get("SELECT 1 FROM opc_attribution WHERE owner=? AND objective=?",owner,objective));
        } else {
          check(parent!==task && get(`SELECT 1 FROM opc_attribution x JOIN requests r ON r.owner=x.owner AND r.id=x.request
            WHERE x.owner=? AND x.period=? AND x.company=? AND x.objective=? AND x.task=? AND x.parent IS NULL
            AND x.role='ken' AND r.state='settled'`,...scope,parent));
        }
        const usage=get(`SELECT coalesce(sum(r.cost),0) total,
          coalesce(sum(CASE WHEN x.objective=? THEN r.cost ELSE 0 END),0) used,
          count(*) FILTER(WHERE r.cost IS NULL OR NOT (r.state='settled' OR (r.state='retryable' AND r.cost=0))) pending
          FROM opc_attribution x JOIN requests r ON r.owner=x.owner AND r.id=x.request
          WHERE x.owner=? AND x.period=? AND x.company=?`,objective,owner,period,company);
        check(!usage.pending,"pending_reconciliation");
        check(amount<=a.taskLimit && amount<=a.objectiveLimit-usage.used &&
          amount<=a.companyLimit-usage.total,"opc_limit");
        db.prepare("INSERT INTO opc_attribution VALUES(?,?,?,?,?,?,?,?)").run(...scope,task,parent,role,request);
      },
    };
  };
}
