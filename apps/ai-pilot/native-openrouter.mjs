import { randomUUID } from "node:crypto";
import { digest, Fault } from "./ledger.mjs";
import { needsDesktop } from "./mobile-desktop-task.mjs";

export const nativeReturnPath = "/mobile/openrouter-return";

// The browser returns only the short-lived authorization response. The originating
// companion session still has to finish the existing S256 flow at the gateway.
export function returnToCompanion(req,res,origin,db) {
  const query = new URL(req.url,origin).searchParams;
  const target = new URL("startupbot-openrouter://oauth/complete");
  const code = query.get("code"), state = query.get("state");
  if (query.getAll("state").length !== 1 || !/^[a-zA-Z0-9_-]{43}$/.test(state ?? "") ||
      query.getAll("code").length !== 1 || !code || code.length > 1024 || /[\p{Cc}]/u.test(code) || query.has("error"))
    throw new Fault(400,"invalid_callback");
  if (!db.prepare("SELECT 1 FROM mobile_pkce WHERE state=? AND expires>?").get(digest(state),Date.now()))
    throw new Fault(409,"invalid_callback");
  target.search = new URLSearchParams({state,code}).toString();
  res.writeHead(303,{location:target.href});
  res.end();
}

// A personal request always starts a new saved text conversation. Never infer
// a payer, send a previous conversation, or run a desktop action from here.
export async function nativeOpenRouter({session,body,personalAI,withSession,models,generation}) {
  const account = session.owner;
  if (body.account !== account) throw new Fault(409,"account_changed");
  const shape = (...fields) => {
    if (Object.keys(body).some(k => !["action","account",...fields].includes(k))) throw new Fault(400,"invalid_request");
  };
  const base = {account,provider:"openrouter",payer:"personal"};
  const status = () => {
    const {enabled,connected}=personalAI.info(session);
    return {...base,enabled,connected};
  };
  if (body.action === "status") { shape(); return status(); }
  if (body.action === "disconnect") {
    shape();
    withSession(()=>personalAI.disconnect(session));
    return status();
  }
  if (!status().enabled) throw new Fault(404,"provider_disabled");
  if (body.action === "start") {
    shape();
    if (status().connected) throw new Fault(409,"provider_conflict");
    return {...base,...withSession(()=>personalAI.start(session,nativeReturnPath))};
  }
  if (body.action === "complete") {
    shape("code","state");
    await personalAI.complete(session,body,withSession);
    return withSession(status);
  }
  if (body.action === "models") {
    shape();
    const rows=await personalAI.listModels(session,models.readCatalog().maxOutput);
    return withSession(()=>({...status(),models:rows,historyGeneration:generation}));
  }
  if (body.action !== "ask") throw new Fault(400,"invalid_request");
  shape("provider","payer","save","model","modelQuote","prompt","historyGeneration","id");
  if (body.provider !== base.provider || body.payer !== base.payer || body.save !== true ||
      typeof body.model !== "string" || typeof body.modelQuote !== "string" ||
      typeof body.id !== "string" || typeof body.prompt !== "string") throw new Fault(400,"invalid_request");
  if (body.historyGeneration !== generation) throw new Fault(409,"history_changed");
  if (needsDesktop(body.prompt,"text")) throw new Fault(409,"desktop_required");
  return {send:{...body,thread:randomUUID()}};
}
