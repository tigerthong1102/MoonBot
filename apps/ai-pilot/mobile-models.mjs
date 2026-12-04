import { Fault } from "./ledger.mjs";

const instanceId = "startupbot-text";
const driverKind = "openrouter";

export const mobileModelPolicy = p => JSON.stringify([p.model,p.maxOutput,p.maxPromptUsdPerMillion,p.maxOutputUsdPerMillion]);

export function mobileModels(db, readCatalog) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_thread_models(owner TEXT NOT NULL,thread TEXT NOT NULL,model TEXT NOT NULL,
      PRIMARY KEY(owner,thread),FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_turn_models(owner TEXT NOT NULL,id TEXT NOT NULL,model TEXT NOT NULL,policy TEXT NOT NULL,
      PRIMARY KEY(owner,id),FOREIGN KEY(owner,id) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE);
  `);
  const stored = db.prepare("SELECT model FROM mobile_thread_models WHERE owner=? AND thread=?");
  const previouslyUsed = db.prepare(`SELECT coalesce(b.model,d.model) model FROM mobile_turns t
    LEFT JOIN mobile_byok_usage b ON b.owner=t.owner AND b.id=t.id AND b.provider='openrouter'
    LEFT JOIN requests r ON r.owner=t.owner AND r.id=t.id AND r.state<>'retryable'
    LEFT JOIN usage_details d ON d.owner=r.owner AND d.requestId=r.id
    WHERE t.owner=? AND t.thread=? AND t.state NOT IN ('desktop','computer_needed')
      AND NOT EXISTS (SELECT 1 FROM mobile_turn_models m WHERE m.owner=t.owner AND m.id=t.id)
      AND coalesce(b.model,d.model) IS NOT NULL ORDER BY t.created DESC,t.rowid DESC LIMIT 1`);
  const save = db.prepare("INSERT INTO mobile_thread_models VALUES (?,?,?) ON CONFLICT(owner,thread) DO UPDATE SET model=excluded.model");
  function selected(owner,thread,config) {
    return stored.get(owner,thread)?.model ?? previouslyUsed.get(owner,thread)?.model ?? config.model;
  }
  function resolve(config,model) {
    if (model === config.model) return config;
    const policy = config.mobileModels?.find(item => item.model === model);
    if (!policy) throw new Fault(409,"model_unavailable");
    return {...config,model,maxOutput:policy.maxOutput,maxPromptUsdPerMillion:policy.maxPromptUsdPerMillion,
      maxOutputUsdPerMillion:policy.maxOutputUsdPerMillion};
  }
  function selection(owner,thread,config) { return {instanceId,model:selected(owner,thread,config)}; }
  function validate(input,config) {
    if (!input || input.instanceId !== instanceId || Object.keys(input).some(k => !["instanceId","model"].includes(k)))
      throw new Fault(400,"invalid_model");
    resolve(config,input.model);
  }
  function change(owner,thread,input,config) {
    validate(input,config);
    if (db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND thread=? AND state IN ('running','stopping')").get(owner,thread))
      throw new Fault(409,"turn_in_progress");
    save.run(owner,thread,input.model);
    db.prepare("UPDATE mobile_handoff_guards SET valid=0 WHERE owner=? AND thread=?").run(owner,thread);
    db.prepare("DELETE FROM mobile_new_thread_marks WHERE owner=? AND thread=?").run(owner,thread);
  }
  function policies(config) {
    return [config,...(config.mobileModels ?? [])];
  }
  function providerCatalog(account,config,managedConfigured,personal) {
    const routes = [{
      provider:"managed", payer:"accountWallet", credentialScope:"account",
      state:!config.managedLimits?.enabled ? "paused" : managedConfigured ? "configured" : "unconfigured",
    }];
    if (personal?.enabled) routes.push({
      provider:"openrouter", payer:"personal", credentialScope:"session",
      state:personal.connected ? "connected" : "connectionRequired",
    });
    const models = policies(config).map(({model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion}) =>
      ({model,maxOutput,maxPromptUsdPerMillion,maxOutputUsdPerMillion}));
    return {version:1,account,engines:[{
      instanceId,driverKind,execution:"gateway",capabilities:["textChat"],
      defaultModel:config.model,models,routes,
    }]};
  }
  function instances(config) {
    const options = policies(config).map(({model}) => ({id:model,label:model}));
    return [{instanceId,driverKind,displayName:"StartupBot",snapshot:{state:"available"},models:{default:config.model,options}}];
  }
  const turn = db.prepare("SELECT model,policy FROM mobile_turn_models WHERE owner=? AND id=?");
  const record = db.prepare("INSERT INTO mobile_turn_models VALUES (?,?,?,?)");
  return {readCatalog,providerCatalog,instanceId,validate,selected,selection,resolve,change,instances,turn,record,save,signature:mobileModelPolicy};
}
