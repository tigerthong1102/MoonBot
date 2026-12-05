import { accountDeletion, deletionPreflight } from "./account-deletion.mjs";
import { mobileExcerpts } from "./mobile-excerpts.mjs";
import { mobileModels } from "./mobile-models.mjs";
import { nativeChat, nativePath } from "./native-chat.mjs";
import { needsDesktop } from "./mobile-desktop-task.mjs";
import { sealDraft } from "../../electron/mobile-desktop-envelope.mjs";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { createControlPlaneClient, ControlPlaneError } from "../../electron/control-plane-client.mjs";
import { revokeWalletSessions } from "./accounts.mjs";
import { inboxSkinCSS } from "../../cloudflare/control-plane/inbox/skin-css.mjs";
import { mobileOpenRouter } from "./mobile-openrouter.mjs";
import { mobileTextSkills } from "./mobile-text-skills.mjs";
import { mobileCatalog, preferredMobileLanguage, renderMobilePage } from "./mobile-catalog.mjs";
import { mobileHandoff } from "./mobile-handoff.mjs";
import { mobileSessions } from "./mobile-sessions.mjs";
import { catalog, digest, Fault } from "./ledger.mjs";


const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const inboxPublic = "../../cloudflare/control-plane/inbox/public/";
const assets = new Map([
  ["/mobile/mobile-account-deletion-ui.js", ["./mobile-account-deletion-ui.js", "application/javascript"]],
  ["/mobile/inbox.css", [inboxPublic + "inbox.css", "text/css"]],
  ["/mobile/callback", ["./mobile.html", "text/html"]],
  ["/mobile", ["./mobile.html", "text/html"]],
  ["/mobile/mobile-ai-routine-ui.js", ["./mobile-ai-routine-ui.js", "application/javascript"]],
  ["/mobile/mobile-excerpt-ui.js", ["./mobile-excerpt-ui.js", "application/javascript"]],
  ["/mobile/mobile-reminder-ui.js", ["./mobile-reminder-ui.js", "application/javascript"]],
  ["/mobile/app.js", ["./mobile-ui.js", "application/javascript"]],
  ["/mobile/inbox-select.js", [inboxPublic + "inbox-select.js", "application/javascript"]],
  ["/mobile/inbox-select-template.js", [inboxPublic + "inbox-select-template.js", "application/javascript"]],
  ["/mobile/inbox-select.css", [inboxPublic + "inbox-select.css", "text/css"]],
]);
const instructions = "You are StartupBot on a phone. Answer in the user's language. You can write, translate and explain text. You have no access to a computer, local files, apps, cloud agent or tools. If a request needs them, explain that it needs a connected computer. Never state that an external action was performed.";

export function mobileService(ledger, settings, gateway, http, readObject, reminders,routines) {
  if (!settings.mobileOrigin) return null;
  const canEdit = settings.mobileReminderEditing === true;
  const origin = new URL(settings.mobileOrigin);
  if (origin.origin !== settings.mobileOrigin || origin.protocol !== "https:") throw new Error("Invalid mobile HTTPS origin");
  const skin = inboxSkinCSS(readFileSync(new URL("../../src/styles.css", import.meta.url), "utf8"));
  const accounts = createControlPlaneClient({ baseURL: settings.accountOrigin, fetchImpl: http });
  const db = ledger.db;
  const clipboard = stripTypeScriptTypes(readFileSync(new URL("../../src/lib/clipboard-write.ts", import.meta.url), "utf8"));
  const sessions = mobileSessions(db);
  function issueSession(res,owner,...args) {
    return ledger.tx(()=>{
      ledger.requireOpen(owner);
      return sessions.issue(res,owner,...args);
    });
  }
  const deletion=accountDeletion(ledger,accounts);
  const textSkills = mobileTextSkills();
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_history_generations(owner TEXT PRIMARY KEY,generation INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mobile_history_writers(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS mobile_history_writer_owner ON mobile_history_writers(owner,expires);
    CREATE TABLE IF NOT EXISTS mobile_threads(owner TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,updated INTEGER NOT NULL,
      PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS mobile_turns(owner TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,prompt TEXT NOT NULL,
      answer TEXT NOT NULL DEFAULT '',state TEXT NOT NULL,created INTEGER NOT NULL,
      PRIMARY KEY(owner,id), FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS mobile_turn_order ON mobile_turns(owner,thread,created);
    CREATE INDEX IF NOT EXISTS mobile_thread_order ON mobile_threads(owner,updated);
  `);
  db.exec("CREATE TABLE IF NOT EXISTS mobile_identity_authority(singleton INTEGER PRIMARY KEY CHECK(singleton=1),origin TEXT NOT NULL)");
  db.prepare("INSERT OR IGNORE INTO mobile_identity_authority VALUES (1,?)").run(accounts.origin);
  if (db.prepare("SELECT origin FROM mobile_identity_authority WHERE singleton=1").get().origin !== accounts.origin)
    throw new Error("Mobile account issuer differs from the existing database");
  const handoff = mobileHandoff(db,accounts);
  const personalAI = mobileOpenRouter(ledger, settings, http);
  const lists = db.prepare(`SELECT t.id,t.title,t.updated,CASE WHEN b.thread IS NULL THEN 'managed' ELSE 'openrouter' END AS provider
    FROM mobile_threads t LEFT JOIN mobile_byok_threads b ON b.owner=t.owner AND b.thread=t.id
    WHERE t.owner=? ORDER BY t.updated DESC,t.id LIMIT 50`);
  const excerpts = mobileExcerpts(db);
  const history = db.prepare(`SELECT id,prompt,answer,EXISTS(SELECT 1 FROM mobile_handoff_attempts a WHERE a.owner=mobile_turns.owner AND a.source=mobile_turns.id AND a.received=1) AS draftReceived,CASE WHEN state IN ('stopping','stopped') THEN 'interrupted' ELSE state END AS state,created FROM mobile_turns WHERE owner=? AND thread=?
    AND (created,id)<(?,?) ORDER BY created DESC,id DESC LIMIT 13`);
  const lookup = db.prepare("SELECT id FROM mobile_threads WHERE owner=? AND id=?");
  const finish = db.prepare("UPDATE mobile_turns SET state=?,answer=? WHERE owner=? AND id=? AND state='running'");
  function useWallet(owner,thread) {
    if (db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND thread=? AND state IN ('running','stopping')").get(owner,thread)) throw new Fault(409,"turn_in_progress");
    db.prepare("DELETE FROM mobile_byok_threads WHERE owner=? AND thread=?").run(owner,thread);
  }
  async function desktopDraft(session, body, operation, authorize) {
    try {
      if (operation === "status") {
        authorize();
        const result=await accounts.mobileDesktopDraft(session.token, body, operation);
        authorize();
        return result;
      }
      const {prompt,...routing}=body;
      routing.fingerprint=session.draftFingerprint(routing.id,prompt);
      const ready=await accounts.mobileDesktopDraft(session.token,routing,"targets");
      authorize();
      if (ready.state!=="ready") return ready;
      const envelope=await sealDraft(prompt,ready.publicKey,routing.id,ready.listener);
      authorize();
      const result=await accounts.mobileDesktopDraft(session.token,{...routing,envelope,installation:ready.id,listener:ready.listener},"offer");
      authorize();
      return result;
    }
    catch (error) {
      if (!(error instanceof ControlPlaneError)) throw error;
      if (error.status === 401) throw new Fault(401,"signed_out");
      if (error.status === 409) throw new Fault(409,"request_conflict");
      throw new Fault(503,"desktopUnconfirmed");
    }
  }
  const historyGeneration = owner => db.prepare("SELECT generation FROM mobile_history_generations WHERE owner=?").get(owner)?.generation ?? 0;
  const models = mobileModels(db,() => catalog(settings.catalog));
  const native = nativeChat(ledger, lists, origin.origin, historyGeneration, models);
  const releaseWriter = db.prepare("DELETE FROM mobile_history_writers WHERE id=?");
  function accountUsage(owner) {
    const policy = catalog(settings.catalog);
    const now = Date.now();
    const extras = db.prepare("SELECT spendExtras FROM users WHERE id=?").get(owner)?.spendExtras;
    const buckets = ledger.balances(owner,now,policy.managedLimits?.trialPaused)
      .filter(b => b.end || extras || b.available < 0);
    const start = Math.floor(now / 86400000) * 86400000;
    const hasProvider = db.prepare("SELECT 1 FROM pragma_table_xinfo('mobile_byok_usage') WHERE name='provider' COLLATE NOCASE").get();
    if (hasProvider && db.prepare(`SELECT 1 FROM mobile_byok_usage WHERE owner=?
      AND (provider IS NULL OR provider COLLATE BINARY NOT IN ('openrouter','openai-direct')) LIMIT 1`).get(owner))
      throw new Fault(503,"account_unavailable");
    const providerFilter = hasProvider ? "AND provider COLLATE BINARY='openrouter'" : "";
    const {settled,pending,carried} = db.prepare(`SELECT
      coalesce(sum(cost) FILTER (WHERE created>=:start),0) AS settled,
      coalesce(sum(reserved) FILTER (WHERE created>=:start AND cost IS NULL),0) AS pending,
      coalesce(sum(reserved) FILTER (WHERE created<:start AND cost IS NULL),0) AS carried
      FROM mobile_byok_usage WHERE owner=:owner AND (created>=:start OR cost IS NULL) ${providerFilter}`).get({owner,start});
    if (![settled,pending,carried].every(n => Number.isSafeInteger(n) && n>=0))
      throw new Fault(503,"account_unavailable");
    return {unit:"microUSD",available:buckets.reduce((sum,b) => sum+b.available,0),
      expires:buckets.find(b => b.end && b.available > 0)?.end ?? null,
      byokTodayUTC:{settled,pending},byokPendingBeforeTodayUTC:carried};
  }
  function recover(owner) {
    ledger.recoverPreparing(owner);
    db.prepare(`UPDATE mobile_turns SET state='interrupted' WHERE owner=? AND state='running' AND created<?
      AND NOT EXISTS (SELECT 1 FROM inference_attempts a WHERE a.owner=mobile_turns.owner AND a.id=mobile_turns.id
        AND a.mobileThread=mobile_turns.thread AND a.preparing=1)`)
      .run(owner, Date.now() - 5 * 60000);
  }
  async function handle(req, res, path, json, request) {
    const method = req.method;
    const companion = nativePath(path);
    if (method === "GET" && path === "/.well-known/openmausbot/environment") return json(200, native.environment);
    if (companion && req.headers.origin && req.headers.origin !== origin.origin) throw new Fault(403, "origin_denied");
    if (!companion && method === "POST" && (req.headers.origin !== origin.origin || !req.headers["content-type"]?.startsWith("application/json")))
      throw new Fault(403, "origin_denied");
    if (method === "GET" && path === "/mobile/clipboard-write.js") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      return res.end(clipboard);
    }
    if (method === "GET" && path === "/mobile/messages") {
      return json(200, mobileCatalog(new URL(req.url, origin).searchParams.get("lang")));
    }
    if (method === "GET" && path === "/mobile/skin.css") {
      res.writeHead(200, { "content-type":"text/css; charset=utf-8" });
      return res.end(skin);
    }
    if (assets.has(path) && method === "GET") {
      const [file, type] = assets.get(path);
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      if (type === "text/html") {
        const tag = new URL(req.url, origin).searchParams.get("lang") || preferredMobileLanguage(req.headers["accept-language"]);
        const receipts=settings.accountDeletionReview===true || db.prepare("SELECT 1 FROM account_deletions LIMIT 1").get();
        const page = renderMobilePage(receipts ? source.replace('id="receiptPanel" hidden','id="receiptPanel"') : source, mobileCatalog(tag));
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", vary: "Accept-Language" });
        return res.end(page);
      }
      res.writeHead(200, { "content-type": type + "; charset=utf-8" });
      return res.end(source);
    }
    const preflight=path==="/api/account-deletion/preflight";
    const deletionRoute=/^\/(?:mobile|api)\/account-deletion\/(start|confirm|receipt)$/.exec(path);
    const aiRoutineRoute=/^\/(?:mobile|api)\/ai-routines\/(list|quote|enable|revoke|receipt)$/.exec(path);
    const excerptRoute = /^\/(?:api|mobile)\/excerpts\/(list|citation|prepare|save|forget)$/.exec(path);
    const nativeReminderEdit = path === "/api/reminders/update" || path === "/api/reminders/create" || path === "/api/reminders/remove";
    const scopedSend = method === "POST" && /^\/api\/bots\/([\da-fA-F-]{36})\/scoped-messages$/.exec(path);
    if (scopedSend) path = path.replace(/scoped-messages$/, "messages");
    const hasBody = method === "PATCH" || (method === "POST" && (!companion || preflight || deletionRoute || aiRoutineRoute || excerptRoute || nativeReminderEdit || path === "/api/mobile-history/erase" || /\/(messages|tasks|respond|interrupt)$/.test(path)));
    let body = hasBody ? await readObject(req) : {};
    const scope = scopedSend ? {account:body?.account,historyGeneration:body?.historyGeneration,
      threadId:body?.threadId,threadInstance:body?.threadInstance,bot:scopedSend[1]} : null;
    let owner, session, initialGeneration;
    function unadmitted(code) {
      const error = new Fault(409, code);
      if (scope) error.unadmitted = {sendId:body.id,threadId:scope.threadId,scope:{
        account:scope.account,historyGeneration:scope.historyGeneration,threadInstance:scope.threadInstance,
      }};
      return error;
    }
    function requireThreadScope() {
      if (scope) native.requireThreadScope(owner,scope);
    }
    function requireCurrentSession() {
      if (sessions.read(req, companion).hash !== session.hash) throw new Fault(401,"signed_out");
    }
    function withSession(work) {
      return ledger.tx(() => { requireCurrentSession(); return work(); });
    }
    function admitHistory(work) {
      return writeHistory(() => { requireCurrentSession(); return work(); });
    }
    function writeHistory(work) {
      return ledger.tx(() => {
        if (initialGeneration !== historyGeneration(owner)) throw new Fault(409,"history_changed");
        requireThreadScope();
        return work();
      });
    }
    try {
      if (method === "POST" && path === "/mobile/code") {
        await accounts.requestOTP(body.email);
        return json(200, body.client === "companion" ? { desktopHandoff:settings.mobileDesktopHandoff === true } : { ok:true });
      }
      if (method === "POST" && path === "/mobile/login") {
        if (body.client === "desktop-account" && settings.mobileAccountChat === true) {
          const bearer = /^Bearer (\S{1,8192})$/.exec(req.headers.authorization ?? "")?.[1];
          if (!bearer) throw new Fault(401, "signed_out");
          const user = await accounts.me(bearer, { requireVerifiedEmail:true });
          if (!body.email || user.email !== body.email || user.id !== body.account) throw new Fault(401, "signed_out");
          issueSession(res, user.id, bearer);
          return json(200, { ok:true });
        }
        const { accountToken, user } = await accounts.verifyOTP(body.email, body.otp);
        if (body.client === "companion") {
          const token = issueSession(res, user.id, accountToken, true, settings.mobileDesktopHandoff && body.desktopDrafts === "allow");
          return json(200, { token, connectionId:"mobile-" + digest(JSON.stringify([origin.origin,user.id])), environment: native.environment });
        }
        issueSession(res, user.id, accountToken);
        return json(200, { ok: true });
      }
      if (method==="POST" && deletionRoute) {
        if (deletionRoute[1]==="receipt") return json(200,deletion.receipt(body.receipt));
        if (settings.accountDeletionReview!==true) throw new Fault(404,"not_found");
      }
      if (preflight && (method!=="POST" || settings.accountDeletionReview!==true)) throw new Fault(404,"not_found");
      session = sessions.read(req, companion);
      if (method === "POST" && (path === "/mobile/logout" || path === "/api/auth/logout")) {
        sessions.revoke(res, session.hash);
        try { await accounts.signOut(session.token); } catch (error) {
          if (!(error instanceof ControlPlaneError)) throw error;
        }
        return json(200, { ok: true });
      }
      initialGeneration = historyGeneration(session.owner);
      const user = await accounts.me(session.token, { requireVerifiedEmail: true });
      requireCurrentSession();
      if (initialGeneration !== historyGeneration(session.owner)) throw new Fault(409, "history_changed");
      if (user.id !== session.owner) throw new Fault(401, "signed_out");
      owner = user.id;
      if (scopedSend) {
        if (typeof scope.account !== "string" || !Number.isSafeInteger(scope.historyGeneration) || scope.historyGeneration < 0 ||
            typeof scope.threadId !== "string" || !uuid.test(scope.threadId) ||
            typeof scope.threadInstance !== "string" || !uuid.test(scope.threadInstance)) throw new Fault(400,"invalid_request");
        requireThreadScope();
      }
      if (preflight) {
        const result=withSession(()=>{
          if (settings.accountDeletionReview!==true) throw new Fault(404,"not_found");
          if (Object.keys(body).length!==1 || typeof body.account!=="string") throw new Fault(400,"invalid_request");
          if (body.account!==owner) throw new Fault(409,"account_changed");
          ledger.requireOpen(owner);
          return deletionPreflight(user.email);
        });
        return json(200,result);
      }
      if (method==="POST" && deletionRoute) {
        if (body.account!==owner) throw new Fault(409,"account_changed");
        if (deletionRoute[1]==="start") return json(200,await deletion.start(user,session,requireCurrentSession));
        const accepted=await deletion.confirm(user,session,body,requireCurrentSession);
        native.changed(owner);
        return json(202,accepted);
      }
      if (method === "POST" && ["/mobile/sessions", "/mobile/sessions/revoke", "/mobile/sessions/logout-all"].includes(path)) {
        if (body.account !== owner) throw new Fault(409, "account_changed");
        if (path === "/mobile/sessions") {
          const active = await accounts.listAccountSessions(session.token);
          requireCurrentSession();
          return json(200, { sessions:active });
        }
        const all = path === "/mobile/sessions/logout-all";
        const target = all ? null : body.sessionId;
        if (!all && (typeof target !== "string" || !target || target.length > 256)) throw new Fault(400, "invalid_session");
        let dispatched = false;
        const retire = () => revokeWalletSessions(ledger, owner, target);
        try {
          await accounts.revokeAccountSessions(session.token, target, () => {
            revokeWalletSessions(ledger,owner,target,requireCurrentSession);
            dispatched = true;
          });
        } finally {
          // Also protect against wallet verification racing an issuer response, including a lost response.
          if (dispatched) retire();
        }
        if (all) {
          db.prepare("DELETE FROM mobile_sessions WHERE owner=?").run(owner);
          sessions.revoke(res, session.hash);
        }
        return json(200, { ok: true });
      }
      if (method === "POST" && path === "/mobile/devices") {
        if (body.account !== owner) throw new Fault(409, "account_changed");
        const installations = await accounts.listInstallations(session.token);
        requireCurrentSession();
        return json(200, { devices:installations.map(({ name, platform, appVersion }) => ({ name, platform, appVersion })) });
      }
    } catch (error) {
      if (!(error instanceof ControlPlaneError)) throw error;
      if (path.startsWith("/mobile/sessions") && error.status === 403) throw new Fault(403, "reauthenticate");
      if (error.code === "session_not_found") throw new Fault(404, "session_not_found");
      if (error.status === 429) throw new Fault(429, "account_rate_limit");
      if (error.status >= 500 || ["network_unavailable", "control_plane_unavailable", "invalid_response"].includes(error.code)) throw new Fault(503, "account_unavailable");
      throw new Fault(401, "signed_out");
    }
    if (method === "GET" && (path === "/api/mobile-providers" || path === "/mobile/providers")) {
      return json(200,withSession(() => models.providerCatalog(owner,models.readCatalog(),gateway.configured(),
        companion ? null : personalAI.info(session))));
    }
    if (method === "POST" && excerptRoute) {
      if (body.account !== owner) throw new Fault(409,"account_changed");
      return json(200,admitHistory(() => {
        if (body.historyGeneration!==initialGeneration) throw new Fault(409,"history_changed");
        return excerpts(owner,excerptRoute[1],body);
      }));
    }
    if (method==="POST" && aiRoutineRoute) {
      if (body.account!==owner) throw new Fault(409,"account_changed");
      return json(200,withSession(()=>routines.edit(owner,aiRoutineRoute[1],body)));
    }
    const today = since => admitHistory(() => {
      native.roster(owner);
      const result=reminders.today(owner,since);
      const activity=routines.today(owner,result.since,result.until);
      if (activity.runs.length) result.aiRoutineRuns=activity.runs;
      result.routines.ok=activity.ok;
      result.routineCount=activity.count;
      return result;
    });
    if (path === "/api/account-usage") {
      if (method !== "GET") throw new Fault(404,"not_found");
      return json(200,withSession(() => ({account:owner,...accountUsage(owner)})));
    }
    if (method === "GET" && path === "/api/today")
      return json(200,today(new URL(req.url,origin).searchParams.get("since")));
    if (method === "GET" && path === "/api/reminders") return json(200,{account:owner,canEdit,...withSession(() => reminders.listing(owner))});
    if (method === "POST" && (path === "/mobile/today" || path === "/mobile/reminders")) {
      if (body.account !== owner) throw new Fault(409,"account_changed");
      return json(200,path.endsWith("/today") ? today(body.since) : withSession(() => reminders.listing(owner)));
    }
    if (method === "POST" && (nativeReminderEdit || path === "/mobile/reminders/create" || path === "/mobile/reminders/remove")) {
      if (body.account !== owner) throw new Fault(409,"account_changed");
      if (path === "/api/reminders/update" && !canEdit) throw new Fault(501,"reminder_edit_unavailable");
      const result = reminders.edit(owner,body,path.split("/").pop(),requireCurrentSession);
      return json(200,nativeReminderEdit ? {account:owner,canEdit,...result} : result);
    }
    if (path === "/api/routines" || path.startsWith("/api/routines/")) throw new Fault(501,"ai_routines_unavailable");
    if (method === "GET" && path === "/api/mobile-history") return json(200,{account:owner,historyGeneration:historyGeneration(owner),savedExcerpts:true});
    if (method === "POST" && (path === "/mobile/history/erase" || path === "/api/mobile-history/erase")) {
      if (body.account !== owner) throw new Fault(409,"account_changed");
      if (body.confirm !== "erase-standalone-history" || !Number.isSafeInteger(body.historyGeneration) || body.historyGeneration < 0)
        throw new Fault(400,"invalid_confirmation");
      recover(owner);
      const generation = withSession(() => {
        const current = historyGeneration(owner);
        if (body.historyGeneration < current) return current;
        if (body.historyGeneration !== current) throw new Fault(409,"history_changed");
        if (db.prepare("SELECT 1 FROM mobile_history_writers WHERE owner=? AND expires>?").get(owner,Date.now()) || db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND state IN ('running','stopping')").get(owner))
          throw new Fault(409,"turn_in_progress");
        db.prepare("DELETE FROM mobile_threads WHERE owner=?").run(owner);
        db.prepare("INSERT OR REPLACE INTO mobile_history_generations VALUES (?,?)").run(owner,current+1);
        return current+1;
      });
      native.changed(owner);
      return json(200,{historyGeneration:generation});
    }
    recover(owner);
    if (path === "/mobile/send" || path === "/mobile/desktop-draft" || (companion && method === "POST" && /\/(messages|respond)$/.test(path))) {
      request.writer = randomUUID();
      admitHistory(() => {
        db.prepare("DELETE FROM mobile_history_writers WHERE expires<=?").run(Date.now());
        db.prepare("INSERT INTO mobile_history_writers VALUES (?,?,?)").run(request.writer,owner,Date.now()+5*60000);
      });
    }
    if (companion) {
      // A hello frame contains no account data; a batch of generated text requires a still-valid session.
      const authorizePreview = async () => {
        const current = sessions.read(req,true);
        const user = await accounts.me(current.token, {requireVerifiedEmail:true});
        return user.id === owner && sessions.read(req,true).hash === session.hash && initialGeneration === historyGeneration(owner);
      };
      const route = () => native.route({ req, res, json, path, body, owner, session, authorizePreview });
      const input = path === "/api/events" ? route() : admitHistory(route);
      if (!input || input.events) return input?.events;
      if (scope && (input.thread !== scope.threadId || input.account !== scope.account || input.source))
        throw new Fault(409,"thread_changed");
      body = input;
      path = input.source ? "/mobile/desktop-draft" : "/mobile/send";
    }
    const threadList = () => {
      const disabledSkills = catalog(settings.catalog).disabledMobileSkills ?? [];
      const desktopHandoff = settings.mobileDesktopHandoff === true && !disabledSkills.includes("desktop");
      return {account:owner,historyGeneration:historyGeneration(owner),desktopHandoff,...(settings.accountDeletionReview===true?{accountDeletionReview:true}:{}),
        transferFromHistory:settings.mobileAccountChat === true && desktopHandoff,
        provider:personalAI.info(session),threads:lists.all(owner),disabledSkills};
    };
    if (method === "GET" && path === "/mobile/threads") return json(200, threadList());
    if (method !== "POST") throw new Fault(404, "not_found");
    if (body.account !== owner) throw new Fault(409, "account_changed");
    if (path === "/mobile/desktop-draft") {
      const messages = mobileCatalog(body.language || preferredMobileLanguage(req.headers["accept-language"])).messages;
      const authorize = () => {
        if (!companion && (body.historyGeneration ?? 0) !== initialGeneration) throw new Fault(409,"history_changed");
        if (!settings.mobileAccountChat || !settings.mobileDesktopHandoff || (companion && !native.allowsDrafts(session.hash))) throw new Fault(403,"desktop_required");
        if (catalog(settings.catalog).disabledMobileSkills?.includes("desktop")) throw new Fault(409,"skill_paused");
        if (sessions.read(req,companion).hash !== session.hash) throw new Fault(401,"signed_out");
      };
      const validateChoice = () => { if (companion) native.requireCurrentTransfer(session,body); };
      const send = () => handoff.transfer(session,body,admitHistory,authorize,messages.desktopReceived,initialGeneration,validateChoice);
      let desktop = await send();
      if (!companion) return json(200,{desktop});
      if (desktop.state === "choose") {
        admitHistory(() => {
          authorize();
          validateChoice();
          native.offerTransfer(session,{...body,id:body.source},messages,desktop.devices);
        });
        return json(200,{ok:true,threadId:body.thread});
      }
      for (let attempt=0; desktop.state==="waiting" && attempt<7 && !res.destroyed; attempt++) {
        await new Promise(resolve => setTimeout(resolve,1000));
        desktop = await send();
      }
      if (desktop.state !== "received") throw new Fault(409,["waiting","expired"].includes(desktop.state) ? "desktopUnconfirmed" : "desktop_unavailable");
      admitHistory(() => native.clearChoice(session,body.thread,body.source));
      native.changed(owner);
      return json(200,{ok:true,threadId:body.thread});
    }
    if (settings.mobileDesktopHandoff && path === "/mobile/desktop-status" && uuid.test(body.id))
      return json(200, await desktopDraft(session, {id:body.id}, "status",requireCurrentSession));
    if (path === "/mobile/provider/start") return json(200, withSession(() => personalAI.start(session)));
    if (path === "/mobile/provider/complete") return json(200, await personalAI.complete(session, body,withSession));
    if (path === "/mobile/provider/disconnect") return json(200, withSession(() => personalAI.disconnect(session)));
    if (path === "/mobile/account-usage") return json(200,withSession(() => accountUsage(owner)));
    if (!companion && path === "/mobile/send" && (body.historyGeneration ?? 0) !== historyGeneration(owner))
      throw new Fault(409,"history_changed");
    const thread = body.thread;
    if (!uuid.test(thread)) throw new Fault(400, "invalid_thread");
    if (path === "/mobile/sync") {
      const data = threadList();
      const page = history.all(owner, thread, Number.MAX_SAFE_INTEGER, "");
      const revision = digest(JSON.stringify([data, page.map(turn => [turn.id, turn.state, turn.answer.length, turn.draftReceived])]));
      if (body.revision === revision) return json(200, { unchanged:true });
      const turns = page.slice(0,12).reverse();
      const next = page.length > 12 ? {created:turns[0].created,id:turns[0].id} : null;
      return json(200, { ...data, revision, turns, next });
    }
    if (path !== "/mobile/send" && !lookup.get(owner, thread)) throw new Fault(404, "not_found");
    if (path === "/mobile/provider/use-wallet") {
      admitHistory(() => useWallet(owner,thread));
      native.changed(owner);
      return json(200,{ok:true});
    }
    if (path === "/mobile/history") {
      const before = body.before;
      if (before != null && (!Number.isSafeInteger(before.created) || !uuid.test(before.id))) throw new Fault(400, "invalid_cursor");
      const page = history.all(owner, thread, before?.created ?? Number.MAX_SAFE_INTEGER, before?.id ?? "");
      const turns = page.slice(0, 12).reverse();
      const next = page.length > 12 ? { id:turns[0].id, created:turns[0].created } : null;
      return json(200, { turns, next });
    }
    if (path === "/mobile/delete" || path === "/mobile/rename") {
      if (path.endsWith("delete")) {
        if (db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND thread=? AND state IN ('running','stopping')").get(owner,thread))
          throw new Fault(409,"turn_in_progress");
        admitHistory(() => db.prepare("DELETE FROM mobile_threads WHERE owner=? AND id=?").run(owner, thread));
      } else {
        if (typeof body.title !== "string" || !body.title.trim() || body.title.length > 100) throw new Fault(400, "invalid_title");
        admitHistory(() => db.prepare("UPDATE mobile_threads SET title=? WHERE owner=? AND id=?").run(body.title.trim(), owner, thread));
      }
      return json(200, { ok: true });
    }
    if (path !== "/mobile/send") throw new Fault(404, "not_found");
    if (!uuid.test(body.id) || typeof body.prompt !== "string" || !body.prompt.trim() ||
        Buffer.byteLength(body.prompt) > 8192 || body.save !== true) throw new Fault(400, "invalid_message");
    const skill = body.skill ?? "chat";
    const config = catalog(settings.catalog);
    if (!["desktop","text"].includes(body.runtime ?? "text")) throw new Fault(409,"runtime_unavailable");
    if (needsDesktop(body.prompt, body.runtime)) {
      if (settings.mobileAccountChat === true) {
        if (config.disabledMobileSkills?.includes("desktop")) throw new Fault(409, "skill_paused");
        const notice = mobileCatalog(body.language || preferredMobileLanguage(req.headers["accept-language"])).messages.computerNeeded;
        const answer = admitHistory(() => {
          const saved = db.prepare("SELECT thread,prompt,answer,state FROM mobile_turns WHERE owner=? AND id=?").get(owner,body.id);
          if (saved) {
            if (saved.thread !== thread || saved.prompt !== body.prompt || saved.state !== "computer_needed") throw new Fault(409, "request_exists");
            if (body.model !== undefined && models.turn.get(owner,body.id)?.model !== body.model) throw new Fault(409,"request_conflict");
            return saved.answer;
          }
          const now = Date.now();
          if (!lookup.get(owner,thread)) {
            if (lists.all(owner).length >= 50) throw new Fault(409,"history_full");
            db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run(owner,thread,body.prompt.trim().slice(0,80),now);
            if (body.provider === "openrouter") {
              const key = personalAI.keyHash(session);
              if (!key) throw new Fault(409,"provider_disconnected");
              db.prepare("INSERT INTO mobile_byok_threads VALUES (?,?,?)").run(owner,thread,key);
            }
          }
          if (db.prepare("SELECT count(*) n FROM mobile_turns WHERE owner=? AND thread=?").get(owner,thread).n >= 80) throw new Fault(409,"thread_full");
          db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,answer,state,created) VALUES (?,?,?,?,?,'computer_needed',?)").run(owner,thread,body.id,body.prompt,notice,now);
          if (body.model !== undefined) {
            const policy = models.resolve(config,body.model);
            models.record.run(owner,body.id,policy.model,models.signature(policy));
          }
          db.prepare("UPDATE mobile_threads SET updated=? WHERE owner=? AND id=?").run(now,owner,thread);
          if (companion && settings.mobileDesktopHandoff && native.allowsDrafts(session.hash)) {
            native.offerTransfer(session,body,mobileCatalog(preferredMobileLanguage(req.headers["accept-language"])).messages);
          }
          return notice;
        });
        native.changed(owner);
        if (companion) return json(200, {ok:true,threadId:thread});
        res.writeHead(200, {"content-type":"application/x-ndjson"});
        return res.end(JSON.stringify({text:answer})+"\n"+JSON.stringify({state:"complete",computerNeeded:true})+"\n");
      }
      if (scopedSend || !settings.mobileDesktopHandoff) throw new Fault(409, "desktop_required");
      if (config.disabledMobileSkills?.some(value => value === "desktop" || value === skill)) throw new Fault(409,"skill_paused");
      const input = { id:body.id, prompt:body.prompt };
      if (body.target != null) {
        if (!uuid.test(body.target)) throw new Fault(400,"invalid_target");
        input.target = body.target;
      }
      if (companion) {
        if (!native.allowsDrafts(session.hash)) throw new Fault(409, "desktop_required");
        let draft = await desktopDraft(session,input,"offer",requireCurrentSession);
        const messages = mobileCatalog(preferredMobileLanguage(req.headers["accept-language"])).messages;
        if (draft.state === "choose") {
          admitHistory(() => native.choose(session,body,draft.devices,messages.desktopChoose));
          throw new Fault(409,"desktopChoose");
        }
        for (let attempt=0; draft.state === "waiting" && attempt<7 && !res.destroyed; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          draft = await desktopDraft(session,{id:input.id},"status",requireCurrentSession);
        }
        if (draft.state !== "received") {
          const message = ["waiting","expired"].includes(draft.state) ? "desktopUnconfirmed" : "desktop_unavailable";
          throw new Fault(409, message);
        }
        admitHistory(() => native.received(owner, body, messages, session));
        return json(200, {ok:true,threadId:body.thread});
      }
      return json(200,{desktop:await desktopDraft(session,input,"offer",requireCurrentSession)});
    }
    if ((body.runtime ?? "text") !== "text" || /^(?:(?:hãy|vui lòng|please)\s+)?(?:chạy|run)\s+.{1,80}(?:khi máy tính tắt|when (?:my |the )?computer is off)/iu.test(body.prompt.trim()))
      throw new Fault(409, "runtime_unavailable");
    if (!textSkills.has(skill)) throw new Fault(400, "unsupported_skill");
    if (config.disabledMobileSkills?.includes(skill)) throw new Fault(409, "skill_paused");
    const provider = body.provider ?? "managed";
    if (!["managed","openrouter"].includes(provider)) throw new Fault(400, "unsupported_provider");
    const ownKey = provider === "openrouter";
    if (res.destroyed) return;
    const isNew = !lookup.get(owner, thread);
    if (!isNew) {
      const pinned = db.prepare("SELECT keyHash FROM mobile_byok_threads WHERE owner=? AND thread=?").get(owner, thread);
      const current = ownKey && personalAI.keyHash(session);
      if (companion && pinned && ownKey && current !== pinned.keyHash) {
        admitHistory(() => native.offerWallet(session,body,mobileCatalog(preferredMobileLanguage(req.headers["accept-language"])).messages));
        throw new Fault(409,"provider_disconnected");
      }
      if (!(companion && body.switchWallet) && (Boolean(pinned) !== ownKey || (pinned && current && pinned.keyHash !== current))) throw new Fault(409, "provider_conflict");
    }
    if (ownKey) {
      const connection = personalAI.info(session);
      if (!connection.enabled || !connection.connected) throw new Fault(409, "provider_disconnected");
    } else {
      if (!config.managedLimits?.enabled) throw new Fault(503, "managed_ai_paused");
      ledger.claimMobileTrial(owner, config,() => { requireCurrentSession(); requireThreadScope(); });
      if (!db.prepare("SELECT 1 FROM users WHERE id=?").get(owner) ||
          !ledger.balances(owner).some(b => b.available > 0)) throw new Fault(402, "personal_credit_exhausted");
    }
    const instance = companion ? randomUUID() : null;
    const {messages,policy,expectedKeyHash} = admitHistory(() => {
      if (db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND id=?").get(owner, body.id))
        throw new Fault(409, "request_exists");
      const expectedKeyHash = ownKey ? personalAI.keyHash(session) : null;
      if (ownKey && !expectedKeyHash) throw new Fault(409,"provider_disconnected");
      const existingThread = lookup.get(owner,thread);
      if (existingThread && !(companion && body.switchWallet)) {
        const pin = db.prepare("SELECT keyHash FROM mobile_byok_threads WHERE owner=? AND thread=?").get(owner,thread);
        if (Boolean(pin) !== ownKey || (pin && pin.keyHash !== expectedKeyHash)) throw new Fault(409,"provider_conflict");
      }
      if (companion && body.switchWallet) {
        useWallet(owner,thread);
        native.clearChoice(session,thread,body.id);
      }
      if (!existingThread) {
        if (lists.all(owner).length >= 50) throw new Fault(409, "history_full");
        db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run(owner, thread, body.prompt.trim().slice(0, 80), Date.now());
        if (ownKey) db.prepare("INSERT INTO mobile_byok_threads VALUES (?,?,?)").run(owner, thread, expectedKeyHash);
      }
      if (db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND thread=? AND state IN ('running','stopping')").get(owner, thread))
        throw unadmitted("turn_in_progress");
      const policy = models.resolve(config,body.model === undefined ? models.selected(owner,thread,config) : body.model);
      models.save.run(owner,thread,policy.model);
      const count = db.prepare("SELECT count(*) n FROM mobile_turns WHERE owner=? AND thread=?").get(owner, thread).n;
      if (count >= 80) throw unadmitted("thread_full");
      const previous = db.prepare("SELECT prompt,answer FROM mobile_turns WHERE owner=? AND thread=? AND state IN ('complete','limited') ORDER BY created DESC,rowid DESC LIMIT 8").all(owner, thread);
      const context = [];
      let size = Buffer.byteLength(body.prompt);
      for (const turn of previous) {
        size += Buffer.byteLength(turn.prompt) + Buffer.byteLength(turn.answer);
        if (size > 16384) break;
        context.unshift({ role: "user", content: turn.prompt }, { role: "assistant", content: turn.answer });
      }
      db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,state,created) VALUES (?,?,?,?,'running',?)").run(owner, thread, body.id, body.prompt, Date.now());
      models.record.run(owner,body.id,policy.model,models.signature(policy));
      if (instance) db.prepare("INSERT INTO mobile_native_turn_instances VALUES (?,?,?)").run(owner,body.id,instance);
      db.prepare("UPDATE mobile_threads SET updated=? WHERE owner=? AND id=?").run(Date.now(), owner, thread);
      return {policy,expectedKeyHash,messages:[{ role: "system", content: [instructions, textSkills.get(skill)].filter(Boolean).join(" ") }, ...context, { role: "user", content: body.prompt }]};
    });
    const controller = new AbortController();
    const nativeTurn = companion ? native.startTurn(owner,thread,body.id,controller,instance,initialGeneration) : null;
    let revoked = false;
    if (!companion) {
      res.on("close", () => { if (!revoked) controller.abort(); });
      if (res.destroyed) controller.abort();
    }
    function canDeliver() {
      if (revoked) return false;
      try {
        requireCurrentSession();
        return true;
      } catch {
        revoked = true;
        if (!res.destroyed) {
          if (!res.headersSent) res.writeHead(401);
          res.end();
        }
        return false;
      }
    }
    const frame = (data) => {
      if (companion || !canDeliver()) return;
      if (initialGeneration !== historyGeneration(owner)) return;
      if (res.destroyed) throw new Error("disconnected");
      if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson", "x-accel-buffering": "no" });
      res.write(JSON.stringify(data) + "\n");
    };
    res.setHeader("x-request-id", body.id);
    let preparingReleased = false;
    try {
      const stream = {
        mobileThread:thread, newMobileThread:isNew, signal:controller.signal,
        onPreparingReleased() { preparingReleased = true; },
        delta:text => nativeTurn ? nativeTurn.append(text) : frame({ text }),
      };
      const request = { model:policy.model, messages };
      const result = ownKey ? await personalAI.run(session, body.id, request, policy, stream, expectedKeyHash)
        : await gateway.run(owner, body.id, request, policy, stream);
      // Accounting may complete even if the supplier answers after acknowledging Stop locally.
      if (companion) controller.signal.throwIfAborted();
      const choice = result.choices[0];
      const state = choice.finish_reason === "stop" ? "complete" : "limited";
      writeHistory(() => {
        const updated = finish.run(state, choice.message.content, owner, body.id);
        if (state === "complete" && updated.changes) reminders.recordCompletion(owner,body.id,Date.now());
      });
      native.changed(owner);
      if (companion) return res.destroyed ? undefined : json(200, { ok:true, threadId:thread });
      frame({ state });
      if (!revoked) res.end();
    } catch (error) {
      if (initialGeneration !== historyGeneration(owner)) {
        if (!companion && !canDeliver()) return;
        if (res.headersSent) return res.end(JSON.stringify({state:"interrupted"})+"\n");
        throw new Fault(409,"history_changed");
      }
      // Once the turn is released another process may have accepted the same send ID.
      if (preparingReleased || (error instanceof Fault && error.message === "request_attempt_expired")) {
        native.changed(owner);
        if (!companion && !canDeliver()) return;
        if (companion && controller.signal.aborted) return res.destroyed ? undefined : json(200, { ok:true, threadId:thread });
        throw error;
      }
      if (companion && controller.signal.aborted) {
        // Leave the provider ledger authoritative for settled, unsent and uncertain charges.
        writeHistory(() => db.prepare("UPDATE mobile_turns SET state='stopped' WHERE owner=? AND id=? AND state='stopping'").run(owner,body.id));
        return res.destroyed ? undefined : json(200, { ok:true, threadId:thread });
      }
      const charge = db.prepare("SELECT state FROM requests WHERE owner=? AND id=?").get(owner, body.id);
      const personalCharge = ownKey && db.prepare("SELECT 1 FROM mobile_byok_usage WHERE owner=? AND id=?").get(owner, body.id);
      if (!personalCharge && (!charge || charge.state === "retryable")) {
        writeHistory(() => {
          db.prepare("DELETE FROM mobile_turns WHERE owner=? AND id=? AND state='running'").run(owner, body.id);
          if (isNew) db.prepare("DELETE FROM mobile_threads WHERE owner=? AND id=? AND NOT EXISTS (SELECT 1 FROM mobile_turns WHERE owner=? AND thread=?)").run(owner, thread, owner, thread);
        });
      } else writeHistory(() => finish.run("interrupted", "", owner, body.id));
      native.changed(owner);
      if (res.destroyed || revoked) return;
      if (!res.headersSent) {
        if (!companion && !canDeliver()) return;
        throw error;
      }
      frame({ state: "interrupted" });
      if (!revoked) res.end();
    } finally {
      if (instance) db.prepare("DELETE FROM mobile_native_turn_instances WHERE owner=? AND id=? AND instance=?").run(owner,body.id,instance);
      nativeTurn?.end();
    }
  }
  return async (req,res,path,json) => {
    const request = {};
    try {
      return await handle(req,res,path,json,request);
    } catch (error) {
      if (!(error instanceof Fault) || !(nativePath(path) || req.headers["x-startupbot-client"] === "companion")) throw error;
      const messages = mobileCatalog(preferredMobileLanguage(req.headers["accept-language"])).messages;
      json(error.status, {error:messages[error.message] ?? error.message,unadmitted:error.unadmitted});
    } finally {
      if (request.writer) releaseWriter.run(request.writer);
    }
  };
}
