import { once } from "node:events";
import { Fault } from "./fault.mjs";
import { readObject } from "./request-body.mjs";
import { accountIssuer } from "../../electron/account-sign-in.mjs";

export const mobilePlanRoute = path => /^\/api\/mobile-plan\/(status|draft|handoff)$/.exec(path)?.[1];

function validAttachments(files) {
  if (files === undefined) return true;
  if (!files || typeof files !== "object" || Object.keys(files).some(k => k !== "documents" && k !== "images")) return false;
  const {documents = [], images = []} = files;
  return Array.isArray(documents) && Array.isArray(images) && documents.length <= 10 && images.length <= 10 &&
    documents.length + images.length > 0 && Buffer.byteLength(JSON.stringify(documents)) <= 10000 &&
    documents.every(s => typeof s === "string" && s.trim() && !s.includes("\0")) &&
    images.every(s => typeof s === "string" && s.length <= 850000 && s.startsWith("data:image/jpeg;base64,/9j/") &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(s.slice(23)));
}

function validDraft(body) {
  if (typeof body.model !== "string" || !body.model.includes("/") || body.model.length > 256) return false;
  if (body.prepare === true) return Object.keys(body).length === 2;
  if (body.chatScope !== undefined && (typeof body.chatScope !== "string" || !/^[a-f0-9]{64}$/.test(body.chatScope))) return false;
  return validAttachments(body.attachments) && body.stream === true && typeof body.id === "string" && body.id.length > 0 &&
    typeof body.text === "string" && body.text.trim().length > 0 && body.text.length <= 1000 &&
    (body.history === undefined || (Array.isArray(body.history) && body.history.every(turn =>
      typeof turn?.question === "string" && typeof turn.answer === "string" && Object.keys(turn).length === 2)));
}

// The native credential stays on its gateway. Only the pinned account issuer's
// already verified grant can be sent to the first-party billing service.
export async function mobilePlan({ req, res, action, settings, http, session, generation, check }) {
  if (!settings.mobilePlus || settings.accountOrigin !== accountIssuer || settings.reviewAccounts || settings.zaloLive ||
      !["status", "draft", "handoff"].includes(action) || req.method !== "POST" || req.url !== "/api/mobile-plan/" + action)
    throw new Fault(404,"not_found");
  if (req.headers.origin !== undefined || req.headers.cookie !== undefined ||
      !/^application\/json(?:; *charset=utf-8)?$/i.test(req.headers["content-type"] ?? ""))
    throw new Fault(403,"origin_denied");
  if (req.headers["x-startupbot-history-generation"] !== String(generation)) throw new Fault(409,"history_changed");
  const maxBytes = action === "draft" ? 9_000_000 : 8192;
  const body = await readObject(req,maxBytes);
  if (action === "handoff" && (!["starter","plus","pro","super","max","ultra","credits","billing"].includes(body.target) ||
      !["vi","en"].includes(body.lang) || (body.intent !== undefined && (typeof body.intent !== "string" ||
        !/^(?:buy|upgrade:(?:starter|plus|pro|super|max):[0-9]{13})$/.test(body.intent))))) throw new Fault(400,"invalid_selection");
  const fields = action === "handoff" ? ["target","lang","intent"] : action === "status" ? [] : body.prepare === true ? ["prepare","model"] : ["id","model","text","history","stream","attachments","chatScope"];
  if (Object.keys(body).some(key => !fields.includes(key)) ||
    (action === "draft" && !validDraft(body)))
    throw new Fault(400,"invalid_request");
  const encoded = JSON.stringify(body);
  const ordinary = { ...body };
  delete ordinary.attachments;
  if (Buffer.byteLength(encoded) > maxBytes || Buffer.byteLength(JSON.stringify(ordinary)) > 65536) throw new Fault(413,"request_too_large");
  const stream = body.stream === true;
  const accept = stream ? "application/x-ndjson" : "application/json";
  const lifetime = new AbortController();
  const close = () => lifetime.abort();
  res.once("close",close);
  const signal = AbortSignal.any([lifetime.signal,AbortSignal.timeout(stream ? 145000 : 11500)]);
  try {
    check();
    if (res.destroyed) return;
    const response = await http("https://billing.startupbot.ai/v1/plan/"+action, {
      method:"POST", body:encoded, credentials:"omit", cache:"no-store", redirect:"error", signal,
      headers: { Authorization:"Bearer "+session.token, "Content-Type":"application/json", Accept:accept },
    });
    check();
    if (!response.ok || !response.body || response.headers.get("content-type")?.split(";")[0].trim() !== accept) {
      await response.body?.cancel().catch(()=>{});
      throw new Fault([403,409,429].includes(response.status) ? response.status : 503,"plan_unavailable");
    }
    let bytes = 0;
    for await (const chunk of response.body) {
      check();
      signal.throwIfAborted();
      if ((bytes += chunk.length) > 1024 * 1024) throw new Fault(503,"plan_unavailable");
      if (!res.headersSent) res.writeHead(200,{"content-type":accept+"; charset=utf-8","cache-control":"private, no-store, no-transform"});
      if (!res.write(chunk)) await once(res,"drain",{signal});
    }
    if (!bytes) throw new Fault(503,"plan_unavailable");
    res.end();
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    throw error instanceof Fault ? error : new Fault(503,"plan_unavailable");
  } finally {
    close();
    res.off("close",close);
  }
}
