import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, catalog } from "../../apps/ai-pilot/ledger.mjs";
import { pilotServer } from "../../apps/ai-pilot/server.mjs";
import { accountIssuer } from "../../electron/account-sign-in.mjs";

export async function startMobileFixture({ mobileOrigin = "https://mobile.example.test", mobilePlus = false, mobileReminderEditing = false, accountWorkspaceMetadataPreview = true, accountWorkspaceConversationEnabled = true, openLedger = file => new Ledger(file) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "startupbot-mobile-"));
  const file = join(dir, "pilot.sqlite");
  let ledger = openLedger(file);
  const config = catalog(new URL("../../apps/ai-pilot/catalog.example.json", import.meta.url));
  config.managedLimits = { enabled:true, dailyMicros:1000000, monthlyMicros:2000000, requestsPerMinute:10, concurrent:2 };
  const settings = { origin:"http://127.0.0.1", accountOrigin:mobilePlus ? accountIssuer : "https://account.example.test",
    mobileOrigin, mobilePlus, mobileReminderEditing, accountWorkspaceMetadataPreview, accountWorkspaceConversationEnabled,
    catalog:join(dir, "catalog.json"), masterKey:randomBytes(32).toString("base64"), managementKey:"fixture-only" };
  const save = () => writeFileSync(settings.catalog, JSON.stringify(config));
  save();
  const deletionCodes = new Map();
  const tokens = new Map(), codes = new Set(), generations = [], scheduleProofs = new Map();
  const behavior = { oauthLimit:1, keyCalls:0, chatKeys:[], delay:5, finish:"stop", disconnect:false, authOffline:false };
  function grant(id) {
    ledger.issue(id);
    const order = ledger.order(id, "topup", config, randomUUID());
    ledger.grant(order, { id:randomUUID(), payment:randomUUID(), start:Date.now() - 1, end:null });
  }
  // Group sends must never provision owner credentials.
  function readyManagedKey(owner) {
    const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",Buffer.from(settings.masterKey,"base64"),iv);
    const sealed=Buffer.concat([iv,cipher.update("fixture-ready-"+owner,"utf8"),cipher.final(),cipher.getAuthTag()]).toString("base64");
    if(!ledger.db.prepare("UPDATE users SET keyState='ready',keyName=?,keyHash=?,secret=? WHERE id=? AND keyState IS NULL")
      .run("fixture-ready-"+owner,"fixture-hash-"+owner,sealed,owner).changes)
      throw Error("fixture ready key requires an existing unprovisioned owner");
  }
  const http = async (raw, init) => {
    const url = new URL(raw), body = init.body instanceof FormData ? init.body : init.body ? JSON.parse(init.body) : {};
    if (url.origin === "https://billing.startupbot.ai" && behavior.mobilePlan) return behavior.mobilePlan(url,body,init);
    if (behavior.zalo && ["https://bot-api.zaloplatforms.com","https://bot.zaloplatforms.com"].includes(url.origin))
      return behavior.zalo(url,body,init);
    if (url.href === "https://api.openai.com/v1/chat/completions" && behavior.openAI) return behavior.openAI(init);
    if (url.origin === settings.accountOrigin) {
      if (url.pathname.startsWith("/v1/device/") && behavior.device) return behavior.device(url.pathname,body,init);
      if (behavior.authOffline) throw new Error("fixture offline");
      const token = new Headers(init.headers).get("authorization")?.slice(7);
      if (url.pathname === "/v1/connections/zalo" && tokens.has(token) && behavior.shopConnection)
        return behavior.shopConnection(body,tokens.get(token),token);
      if (url.pathname === "/api/auth/account-deletion/request-code" && tokens.has(token)) {
        deletionCodes.set(token,body.proof);
        return Response.json({sent:true});
      }
      if (url.pathname === "/api/auth/account-deletion/verify-code" && tokens.has(token)) {
        if (body.otp!=="12345678" || deletionCodes.get(token)!==body.proof) return Response.json({}, {status:401});
        deletionCodes.delete(token);
        return Response.json({...tokens.get(token),verified:true,proof:body.proof});
      }
      if (url.pathname === "/v1/mobile-schedule-proof" && tokens.has(token)) {
        const afterLogout=body.afterLogout===true;
        const proof = Buffer.from(JSON.stringify({v:afterLogout?2:1,owner:tokens.get(token).id,session:"id-"+token.slice(0,8)})).toString("base64url")+"."+randomUUID(); scheduleProofs.set(proof, afterLogout ? tokens.get(token) : token);
        return Response.json({proof,afterLogout,expiresAt:behavior.scheduleExpiry ?? Date.now()+60*86400000});
      }
      if (url.pathname === "/v1/mobile-schedule-proof/check") {
        const grant = scheduleProofs.get(body.proof);
        const user = typeof grant==="string" ? tokens.get(grant) : grant;
        return Response.json({active:Boolean(user),owner:user?.id ?? null});
      }
      if (url.pathname.endsWith("/send-verification-otp")) {
        codes.add(body.email);
        return Response.json({ success:true });
      }
      if (url.pathname.endsWith("/sign-in/email-otp") && body.otp === "12345678" && codes.delete(body.email)) {
        const user = { id:body.email.split("@")[0], email:body.email, emailVerified:true }, bearer = randomUUID();
        tokens.set(bearer, user);
        return Response.json({ user }, { headers:{ "set-auth-token":bearer } });
      }
      if (url.pathname === "/v1/discovery" && tokens.has(token) && body.action === "appearance.read") {
        if (behavior.appearance) return behavior.appearance(tokens.get(token).id);
        return Response.json({ owner:tokens.get(token).id, mascot:"", mascotRevision:"", home:"", homeRevision:"" });
      }
      if (url.pathname === "/v1/me" && tokens.has(token)) {
        const user = tokens.get(token);
        if (behavior.beforeMe) await behavior.beforeMe();
        return Response.json({ user });
      }
      if (url.pathname.startsWith("/v1/mobile-drafts") && tokens.has(token) && behavior.desktopDraft) {
        return Response.json(await behavior.desktopDraft(url.pathname,body));
      }
      if (url.pathname === "/v1/installations" && tokens.has(token)) {
        const owner=tokens.get(token).id;
        if (behavior.beforeInstallations) await behavior.beforeInstallations();
        return Response.json({ installations:[{ id:randomUUID(), clientInstanceId:randomUUID(),
          name:owner + " laptop", platform:"darwin", appVersion:"1.0.0" }] });
      }
      if (tokens.has(token) && url.pathname.endsWith("/get-session")) {
        const id = "id-" + token.slice(0,8);
        if (behavior.beforeCurrent) await behavior.beforeCurrent();
        return Response.json({ session:{ id } });
      }
      if (tokens.has(token) && url.pathname.endsWith("/list-sessions")) {
        const sessions = [...tokens].filter(([,user]) => user.id === tokens.get(token).id);
        if (behavior.beforeListSessions) await behavior.beforeListSessions();
        return Response.json(sessions.map(([raw]) => ({ id:"id-" + raw.slice(0,8), token:raw,
          createdAt:new Date().toISOString(), expiresAt:new Date(Date.now()+3600000).toISOString() })));
      }
      if (tokens.has(token) && url.pathname.endsWith("/revoke-session")) {
        if (tokens.get(body.token)?.id === tokens.get(token).id) tokens.delete(body.token);
        return Response.json({ status:true });
      }
      if (tokens.has(token) && url.pathname.endsWith("/revoke-sessions")) {
        const owner = tokens.get(token).id;
        for (const [raw,user] of tokens) if (user.id === owner) tokens.delete(raw);
        if (behavior.loseRevocationResponse) throw new Error("fixture response lost");
        return Response.json({ status:true });
      }
      if (url.pathname.endsWith("/sign-out")) {
        if (!init.body || new Headers(init.headers).get("content-type") !== "application/json")
          return Response.json({ error:"unsupported_media_type" }, { status:415 });
        if (behavior.unauthorizedSignedOut && !tokens.has(token))
          return Response.json({ error:"signed_out" }, { status:401 });
        tokens.delete(token);
        if (behavior.loseSignOutResponse) {
          behavior.loseSignOutResponse=false;
          throw new Error("fixture response lost");
        }
        return Response.json({ success:true });
      }
      return Response.json({ code:"unauthorized" }, { status:401 });
    }
    if (url.origin !== "https://openrouter.ai") throw Error("Unexpected fixture origin");
    if (url.pathname === "/api/v1/generation" && behavior.generationMetadata) return behavior.generationMetadata(url,init);
    if (url.pathname === "/api/v1/auth/keys") {
      behavior.exchange = body;
      if (behavior.beforeExchange) await behavior.beforeExchange();
      behavior.personalKey = behavior.nextPersonalKey ?? randomUUID();
      return Response.json({ key:behavior.personalKey });
    }
    if (url.pathname === "/api/v1/models/user") {
      if (behavior.catalog) return behavior.catalog(init);
      return Response.json({data:[{id:"fixture/private",architecture:{input_modalities:["text"],output_modalities:["text"]},
        pricing:{prompt:"0.000001",completion:"0.000002"}}]});
    }
    if (url.pathname === "/api/v1/key") return Response.json({ data:{ limit_remaining:behavior.oauthLimit } });
    if (url.pathname.endsWith("/keys")) {
      behavior.keyCalls++;
      if (behavior.beforeKey) await behavior.beforeKey();
      return Response.json({ key:randomUUID(), data:{ hash:randomUUID() } });
    }
    if (!url.pathname.endsWith("/chat/completions")) throw Error("Unexpected fixture route");
    if (behavior.chatRejection) return Response.json({ error:"rejected" }, { status:behavior.chatRejection });
    generations.push(body);
    behavior.chatKeys.push(new Headers(init.headers).get("authorization"));
    const id = behavior.generationId ?? "gen-" + randomUUID(), encoder = new TextEncoder();
    let timer, cancelled = false, finished = false;
    const stream = new ReadableStream({
      start(controller) {
        const emit = (payload) => controller.enqueue(encoder.encode("data: " + JSON.stringify({ id, ...payload }) + "\r\n\r\n"));
        if (!behavior.deferFirstDelta) emit({ choices:[{ delta:{ content:behavior.firstText ?? "Xin " } }] });
        const finish = () => {
          if (cancelled || finished) return;
          finished = true;
          if (!behavior.disconnect) {
            const choices = [{ delta:{ content:behavior.lastText ?? "chào" }, finish_reason:behavior.finish }];
            const usage = { cost:0.0001, is_byok:false, prompt_tokens:20, completion_tokens:3, ...behavior.usage };
            if (behavior.usageFrames) {
              emit({choices});
              for (const frame of behavior.usageFrames) emit({choices:[],...frame});
            } else if (behavior.separateUsage) {
              emit({choices});
              emit({object:"chat.completion.chunk",choices:[],usage});
            } else emit({choices,usage});
            if (!behavior.omitDone) controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          }
          controller.close();
        };
        if (behavior.chatGate) behavior.chatGate.then(finish);
        else timer = setTimeout(finish, behavior.delay);
        behavior.onProviderStream?.({
          delta(text) { if (!cancelled && !finished) emit({choices:[{delta:{content:text}}]}); },
          finish() { clearTimeout(timer); finish(); },
        });
        if (!behavior.ignoreProviderAbort) {
          init.signal.addEventListener("abort", () => { cancelled = true; clearTimeout(timer); try { controller.error(Error("cancelled")); } catch {} }, { once:true });
        }
      },
      cancel() { cancelled = true; clearTimeout(timer); }
    });
    return new Response(stream, { headers:{ "content-type":"text/event-stream" } });
  };
  let server, url;
  async function listen() {
    server = pilotServer(ledger, settings, http);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    url = "http://127.0.0.1:" + server.address().port;
  }
  await listen();
  function call(path, cookie, body, options = {}) {
    return fetch(url + "/mobile" + path, { method:body ? "POST" : "GET",
      ...options, headers:{ origin:mobileOrigin, "content-type":"application/json", ...(cookie ? { cookie } : {}), ...options.headers },
      body:body ? JSON.stringify(body) : undefined });
  }
  async function login(account) {
    const email = account + "@example.test";
    await call("/code", null, { email });
    const response = await call("/login", null, { email, otp:"12345678" });
    return response.headers.get("set-cookie").split(";")[0];
  }
  async function stop() {
    await new Promise(resolve => server.close(resolve));
    ledger.db.close();
  }
  async function reopen() {
    await stop();
    ledger = openLedger(file);
    await listen();
  }
  async function close() {
    await stop();
    rmSync(dir, { recursive:true, force:true });
  }
  return { dir, file, get ledger() { return ledger; }, config, settings, http, save, tokens, generations, behavior, grant, readyManagedKey, get server() { return server; }, get url() { return url; }, call, login, reopen, close };
}
