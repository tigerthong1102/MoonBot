import { opcEntitled, opcReferrals } from "./opc-commercial.mjs";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deletionQueue } from "./account-deletion.mjs";
import { accountSignIn, invite, validateWalletIssuer } from "./accounts.mjs";
import { acquireLedger } from "./restore-guard.mjs";
import { Fault, catalog, digest } from "./ledger.mjs";
import { budgetExposure } from "./managed-budget.mjs";
import { nativePath } from "./native-chat.mjs";
import { mobileAiRoutines } from "./mobile-ai-routines.mjs";
import { mobileScheduleIssuer } from "./mobile-schedule-issuer.mjs";
import { drainAiRoutines } from "./mobile-ai-routine-drain.mjs";
import { mobileReminders } from "./mobile-reminders.mjs";
import { shopSettings } from "./zalo-shop.mjs";
import { mobileService } from "./mobile.mjs";
import { payments } from "./payments.mjs";
import { asEventStream, router } from "./router.mjs";
import { readBody, readObject } from "./request-body.mjs";

function identifier(value) {
  if (typeof value !== "string" || !/^[a-z0-9_-]{16,100}$/i.test(value))
    throw new Fault(400, "invalid_request_id");
  return value;
}
export function pilotServer(ledger, settings, http = fetch) {
  const gateway = router(ledger, settings, http),
    pay = payments(ledger, settings, http);
  const reminders = settings.mobileOrigin && mobileReminders(ledger);
  const scheduleIssuer = settings.mobileOrigin && mobileScheduleIssuer(settings.accountOrigin,http);
  const routines = settings.mobileOrigin && mobileAiRoutines(ledger,gateway,() => catalog(settings.catalog),scheduleIssuer);
  const mobile = mobileService(ledger, settings, gateway, http, readObject, reminders,routines,scheduleIssuer);
  const server = createServer(async (req, res) => {
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader(
      "content-security-policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    try {
      const path = req.url?.split("?")[0],
        method = req.method;
      if (path?.startsWith("/hooks/zalo-shop/") && mobile?.zaloShop) {
        // Bursts of encrypted order writes can outlast an idle HTTP/1 connection.
        // Retire this socket after the acknowledgement so the next event cannot
        // race its keep-alive expiry. Keep normal app connections pooled.
        res.setHeader("connection", "close");
        return await mobile.zaloShop.webhook(req,path,json);
      }
      if (path === "/mobile" || path?.startsWith("/mobile/") || nativePath(path)) {
        if (!mobile) throw new Fault(404, "not_found");
        return await mobile(req, res, path, json, () => server.listening);
      }
      if (req.headers.origin && req.headers.origin !== settings.origin) throw new Fault(403, "origin_denied");
      if (method === "GET" && (path === "/" || path === "/wallet.js")) {
        const html = path === "/";
        res.writeHead(200, { "content-type": html ? "text/html; charset=utf-8" : "application/javascript" });
        res.end(readFileSync(new URL(html ? "./wallet.html" : "./wallet.js", import.meta.url)));
        return;
      }
      if (method === "POST" && path === "/stripe/webhook") {
        await pay.webhook(await readBody(req), req.headers["stripe-signature"]);
        return json(200, { ok: true });
      }
      if (method === "GET" && path === "/wallet/sign-in-options")
        return json(200, { email: Boolean(settings.accountOrigin) });
      if (method === "POST" && (path === "/wallet/request-code" || path === "/wallet/verify-code")) {
        return json(
          200,
          await accountSignIn(
            ledger,
            settings.accountOrigin,
            http,
            await readObject(req),
            path === "/wallet/verify-code",
          ),
        );
      }
      const bearer = req.headers.authorization?.match(/^Bearer (sbpilot_[\w-]+)$/)?.[1];
      if (!bearer) throw new Fault(401, "invalid_pilot_token");
      const owner = ledger.authenticate(bearer, path?.startsWith("/v1/"));
      const body = method === "POST" ? await readObject(req) : null;
      if (method === "POST" && path === "/wallet/sign-out") {
        ledger.db.prepare("DELETE FROM wallet_sessions WHERE token=? AND owner=?").run(digest(bearer), owner);
        return json(200, { ok: true });
      }
      if (bearer.startsWith("sbpilot_session_"))
        await validateWalletIssuer(ledger, settings.accountOrigin, http, bearer, owner);
      ledger.requireOpen(owner);
      const config = catalog(settings.catalog);
      if (method === "POST" && (path === "/wallet/opc/code" || path === "/wallet/opc/attribute")) {
        if (!settings.opcSandboxCatalogVersion || settings.opcSandboxCatalogVersion !== config.version)
          throw new Fault(404,"not_found");
        if (body.account !== owner || body.version !== config.version) throw new Fault(409,"account_or_catalog_changed");
        const referrals = opcReferrals(ledger,settings);
        if (path === "/wallet/opc/code") return json(200,{code:referrals.code(owner)});
        if (body.confirm !== true) throw new Fault(400,"confirmation_required");
        referrals.attribute(owner,body.code);
        return json(200,{attributed:true});
      }
      if (method === "GET" && path === "/wallet")
        return json(200, {
          account: owner,
          ...(settings.opcSandboxCatalogVersion === config.version ? {opc:{version:1,enabled:opcEntitled(ledger.db,owner,settings)}} : {}),
          ...ledger.summary(owner, config.managedLimits?.trialPaused),
          currency: config.currency,
          offers: config.offers,
          model: config.model,
          version: config.version,
        });
      if (method === "GET" && path === "/v1/models")
        return json(200, {
          object: "list",
          data: [{ id: config.model, object: "model", owned_by: "startupbot-pilot" }],
        });
      if (method !== "POST") throw new Fault(404, "not_found");

      if (path === "/wallet/engine-token") return json(200, { token: ledger.issueEngineToken(owner) });
      if (path === "/wallet/checkout") {
        const existing = ledger.db
          .prepare("SELECT * FROM orders WHERE id=? AND owner=?")
          .get(identifier(body.id), owner);
        const offer = config.offers[body.sku];
        const quote = existing ?? {
          version: config.version,
          currency: config.currency,
          amount: offer?.amountMinor,
          credits: offer?.creditMicros,
        };
        if (
          body.version !== quote.version ||
          body.amount !== quote.amount ||
          body.credits !== quote.credits ||
          body.currency !== quote.currency
        )
          throw new Fault(409, "price_changed_refresh");
        if (!/^(sk|rk)_test_/.test(settings.stripeKey ?? "") || !settings.webhookSecret?.startsWith("whsec_"))
          throw new Fault(503, "test_checkout_not_configured");
        if (!existing && (body.sku === "monthly" || body.sku === "annual"))
          await pay.refreshSubscription(ledger.recurringOrder(owner));
        const order = ledger.order(owner, body.sku, config, body.id);
        const url=await pay.checkout(order);
        ledger.requireOpen(owner);
        return json(200, { url });
      }
      if (path === "/wallet/cancel-renewal") {
        await pay.cancel(owner);
        return json(200, { ok: true });
      }
      if (path === "/wallet/use-purchased" && typeof body.enabled === "boolean") {
        ledger.tx(()=>{
          ledger.requireOpen(owner);
          ledger.db.prepare("UPDATE users SET spendExtras=? WHERE id=?").run(Number(body.enabled), owner);
        });
        return json(200, { ok: true });
      }
      if (path === "/v1/chat/completions") {
        const id = identifier(req.headers["idempotency-key"] ?? randomUUID());
        res.setHeader("x-request-id", id);
        const result = await gateway.run(owner, id, body, config);
        ledger.requireOpen(owner);
        if (!body.stream) return json(200, result);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(asEventStream(result));
        return;
      }
      throw new Fault(404, "not_found");
    } catch (e) {
      if (res.headersSent || res.writableEnded || res.destroyed) {
        console.error("AI pilot request failed after response started");
        if (!res.writableEnded && !res.destroyed) res.destroy();
        return;
      }
      const status = e instanceof Fault ? e.status : 503;
      const code = e instanceof Fault ? e.message : "pilot_unavailable";
      json(status, { error: { code, message: code } });
    }
  });
  if (reminders) {
    server.on("listening",reminders.start);
    let timer, running=false, stopped=false;
    const tick = async () => {
      if (running || stopped) return;
      running=true;
      let more=false;
      try { more=await drainAiRoutines(routines,() => stopped); }
      catch (error) { console.error("AI routine scheduler:",error.name); }
      finally { running=false; }
      if (more && !stopped) setImmediate(tick).unref();
    };
    let checking=false;
    async function checkCompanies() {
      if (checking || stopped) return;
      checking=true;
      try {
        for (let i=0;i<8 && !stopped;i++) if (!await mobile.tickCompany(() => stopped)) break;
      } catch (error) { console.error("Company checks:",error.name); }
      finally { checking=false; }
    }
    const poll=()=>{
      void tick(); void checkCompanies();
      try { mobile.expireCompanyUploads(); } catch { console.error("Company upload cleanup unavailable"); }
      try { mobile.zaloShop?.tick(); } catch { console.error("Zalo shop queue unavailable"); }
    };
    server.on("listening",() => { poll(); timer=setInterval(poll,15000); timer.unref(); });
    server.on("close",() => { stopped=true; clearInterval(timer); mobile.zaloShop?.shutdown(); reminders.stop(); });
  }
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077);
  const file = process.env.STARTUPBOT_PILOT_DB;
  if (!file) throw new Error("Set STARTUPBOT_PILOT_DB to a private pilot database path.");
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const [command, owner, id, generation] = process.argv.slice(2);
  const port = Number(process.env.PORT || 8537);
  const settings = {
    origin: "http://127.0.0.1:" + port,
    catalog: process.env.STARTUPBOT_PILOT_CATALOG || new URL("./catalog.example.json", import.meta.url),
    openAITextPolicy: process.env.STARTUPBOT_MOBILE_OPENAI_POLICY_FILE ? JSON.parse(readFileSync(process.env.STARTUPBOT_MOBILE_OPENAI_POLICY_FILE,"utf8")) : null,
    openRouterOAuth: process.env.STARTUPBOT_MOBILE_OPENROUTER_OAUTH === "1",
    zaloShop: shopSettings(process.env),
    mobileAccountChat: process.env.STARTUPBOT_MOBILE_ACCOUNT_CHAT === "1",
    mobileDesktopHandoff: process.env.STARTUPBOT_MOBILE_DESKTOP_HANDOFF === "1",
    opcSandboxCatalogVersion: process.env.STARTUPBOT_OPC_SANDBOX_CATALOG_VERSION,
    businessProfiles: process.env.STARTUPBOT_BUSINESS_PROFILES,
    opcOwners: process.env.STARTUPBOT_OPC_PILOT_OWNERS?.split(",").map(id => id.trim()).filter(Boolean),
    mobileReminderEditing: process.env.STARTUPBOT_MOBILE_REMINDER_EDITING === "1",
    mobileOrigin: process.env.STARTUPBOT_MOBILE_ORIGIN,
    mobilePlus: process.env.STARTUPBOT_MOBILE_PLUS === "1",
    accountOrigin: process.env.STARTUPBOT_PILOT_ACCOUNT_ORIGIN,
    stripeKey: process.env.STRIPE_TEST_KEY,
    webhookSecret: process.env.STRIPE_TEST_WEBHOOK_SECRET,
    managementKey: process.env.OPENROUTER_PILOT_MANAGEMENT_KEY,
    masterKey: process.env.STARTUPBOT_PILOT_ENCRYPTION_KEY,
  };
  if (!["init-empty","restore-new","recover-interrupted","serve","invite","issue-token","revoke-token",
    "account-deletion-queue","resume-managed","budget-status","reconcile"].includes(command)) throw new Error("invalid_pilot_command");
  if (command === "serve" || command === "budget-status") catalog(settings.catalog);
  const lease = acquireLedger(file, process.env.STARTUPBOT_PILOT_AUTHORITY, command);
  const { ledger } = lease;
  let drained = false;
  process.once("beforeExit", (code) => {
    if (code === 0 && drained) lease.finish();
  });
  if (command === "init-empty" || command === "restore-new" || command === "recover-interrupted") {
    // Only the verified checkpoint can seed a replacement file.
  } else if (command === "account-deletion-queue") console.log(JSON.stringify(deletionQueue(ledger.db)));
  else if (command === "budget-status") {
    const limits = catalog(settings.catalog).managedLimits ?? null;
    const exposure = budgetExposure(ledger.db);
    const unresolved = ledger.db.prepare("SELECT count(*) requests,min(created) oldest FROM requests WHERE state='held'").get();
    const fraction = limits ? Math.max(exposure.day / limits.dailyMicros, exposure.month / limits.monthlyMicros) : null;
    console.log(JSON.stringify({ limits, exposure, unresolved, level:fraction === null ? "unconfigured" :
      fraction >= 0.95 ? "critical" : fraction >= 0.8 ? "warning" : "normal" }));
  } else if (command === "issue-token") console.log(ledger.issue(owner ?? ""));
  else if (command === "invite") invite(ledger, owner, id);
  else if (command === "revoke-token")
    ledger.tx(() => {
      ledger.db.prepare("INSERT OR IGNORE INTO managed_suspensions SELECT id FROM users WHERE id=?").run(owner);
      ledger.db.prepare("DELETE FROM invites WHERE owner=?").run(owner);
      ledger.db.prepare("DELETE FROM wallet_sessions WHERE owner=?").run(owner);
      ledger.db.prepare("UPDATE users SET token=?,engineToken=NULL WHERE id=?").run(randomUUID(), owner);
    });
  else if (command === "resume-managed") ledger.db.prepare("DELETE FROM managed_suspensions WHERE owner=?").run(owner);
  else if (command === "reconcile") {
    await router(ledger, settings).reconcile(owner, id, generation);
  } else if (command === "serve") {
    const commercial = process.env.STARTUPBOT_COMMERCIAL_SANDBOX === "1"
      ? (await import("./commercial/runtime.mjs")).serveCommercial(process.env,settings) : null;
    const server = pilotServer(ledger, settings);
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      commercial?.();
      server.close((error) => { drained = !error; });
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    server.listen(port, "127.0.0.1", () => console.log(settings.origin));
  } else
    throw new Error(
      "Use init-empty, restore-new, recover-interrupted, serve, invite ACCOUNT EMAIL, issue-token ACCOUNT, revoke-token ACCOUNT or reconcile ACCOUNT REQUEST [GENERATION].",
    );
  if (command !== "serve") drained = true;
}
