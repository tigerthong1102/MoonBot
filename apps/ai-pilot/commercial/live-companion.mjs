import { createHmac } from "node:crypto";
import { promotionPeer } from "./promotions.mjs";
import { liveZalo, liveShopLedger, botRequests } from "./live-zalo.mjs";
import { createServer } from "node:http";
import { Fault, Ledger } from "../ledger.mjs";
import { mobileAiRoutines } from "../mobile-ai-routines.mjs";
import { readObject } from "../request-body.mjs";
import { requireState as check } from "./periods.mjs";

const identityRequests = new Set([
  "POST /v1/connections/business",
  "GET /v1/me", "POST /api/auth/email-otp/send-verification-otp", "POST /api/auth/sign-in/email-otp",
  "POST /v1/friend-referral", "POST /v1/friend-invites", "POST /v1/discovery", "POST /v1/connections/zalo", "POST /api/auth/sign-out", "POST /v1/device/start", "POST /v1/device/poll",
]);
const read = new Set([
  "/.well-known/openmausbot/environment", "/api/bots", "/api/instances", "/api/events",
  "/api/friend-invites", "/api/mobile-history", "/api/account-usage",
]);
const write = new Set([
  "/mobile/device/issuer", "/mobile/device/start", "/mobile/device/poll",
  "/api/friend-invites", "/api/discovery", "/api/connections/zalo", "/api/connections/retail", "/mobile/code", "/mobile/login", "/api/auth/logout", "/api/commercial-draft", "/api/commercial-work",
]);

export function companionSettings(config, env, webPort) {
  const zalo = liveZalo(env);
  const origin = config.mobileOrigin;
  const pin = env.STARTUPBOT_LIVE_MOBILE_ORIGIN;
  const raw = env.AI_LIVE_MOBILE_PORT;
  if (!zalo && origin === undefined && pin === undefined && raw === undefined) return;
  check(typeof origin === "string" && origin === pin && URL.canParse(origin), "live_mobile_origin");
  const url = new URL(origin);
  check(url.protocol === "https:" && !url.port && url.origin === origin &&
    ![config.origin, config.accounts].includes(origin), "live_mobile_origin");
  const port = Number(raw ?? 8720);
  check((raw === undefined || /^(0|[1-9][0-9]{0,4})$/.test(raw)) &&
    port <= 65535 && (!port || port !== webPort), "live_mobile_port");
  const key = env.STARTUPBOT_INVITE_GATEWAY_KEY;
  return { accountOrigin: config.accounts, mobileOrigin: origin, port, ...(zalo?{zalo}:{}),
    ...(key && { inviteGatewayKey: key, inviteProxy: config.promotionProxy }) };
}

export async function companionServer(settings, commercial, http = fetch) {
  check(commercial?.usage && commercial.draft && commercial.work, "live_mobile_unavailable");
  // Only temporary session state belongs here. The web authority owns all paid work and balances.
  const { mobileService, mobileShopAsset } = await import("../mobile.mjs");
  const sessions = new Ledger(":memory:");
  const {zalo}=settings;
  let data=sessions;
  try {
    if(zalo) {
      check(typeof commercial.shopActive==="function","live_zalo_configuration");
      data=liveShopLedger(settings);
    }
    const disabled = () => { throw new Fault(404, "not_found"); };
    const issuer = { issue: disabled, check: disabled };
    const identity = (raw, init) => {
      const url = new URL(raw);
      if (url.origin !== settings.accountOrigin || init.redirect !== "error" ||
        !identityRequests.has(init.method + " " + url.pathname)) return disabled();
      return http(raw, init);
    };
    const routines = mobileAiRoutines(data, {}, disabled, issuer);
    const parse = async (req) => {
      const data = await readObject(req);
      const browser=zalo && (data.client===undefined || (req.url==="/mobile/login" && data.client==="desktop-account"));
      if (req.url.startsWith("/mobile/") && !browser && data.client !== "companion") throw new Fault(400, "invalid_client");
      return data;
    };
    const mobile = mobileService(data, {
      ...(zalo?{zaloLive:true,zaloInboxDesk:"manual",mobileAccountChat:true,zaloShop:zalo.shop,zaloHttp:botRequests(http),
        sessionLedger:sessions,shopActive:commercial.shopActive}:{}),
      accountOrigin: settings.accountOrigin, mobileOrigin: settings.mobileOrigin, commercial, commercialOnly: true,
      inviteGatewayKey: settings.inviteGatewayKey,
      inviteBucket: settings.inviteGatewayKey && (req => createHmac("sha256", settings.inviteGatewayKey)
        .update(promotionPeer(req, settings.inviteProxy)).digest("hex")),
    }, {}, identity, parse, undefined, routines, issuer);
    const shop=mobile.zaloShop;
    if(zalo)check(shop,"live_zalo_configuration");
    const shopWrite=new Set(["/mobile/zalo-shop","/api/zalo-shop","/mobile/logout","/mobile/history","/mobile/sync"]);
    const server = createServer(async (req, res) => {
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("referrer-policy", "no-referrer");
      function json(status, data) {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(data));
      }
      const path = req.url.split("?")[0];
      const hook=shop && req.method==="POST" && /^\/hooks\/zalo-shop\/[\w-]{32}$/.test(path);
      const browser=shop && path.startsWith("/mobile") && !req.headers["x-startupbot-client"];
      if(shop)res.setHeader("content-security-policy","default-src 'none'; script-src 'self'; worker-src 'self'; img-src 'self' data: blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      if (!hook && !(req.method === "GET" && (read.has(path) || (shop && (mobileShopAsset(path) || path==="/mobile/threads")))) &&
          !(req.method === "POST" && (write.has(path) || (shop && shopWrite.has(path)))))
        return json(404, { error: "not_found" });
      try {
        if(hook) {
          res.setHeader("connection","close");
          return await shop.webhook(req,path,json);
        }
        await mobile(req, res, path, json, () => server.listening);
      } catch (error) {
        if (res.headersSent) return res.destroy();
        if (error instanceof Fault) return json(error.status, { error: browser ? {code:error.message} : error.message });
        json(503, { error: "account_unavailable" });
      }
    });
    let timer;
    if(shop) {
      server.once("listening",()=>{
        timer=setInterval(()=>{try {shop.tick();} catch {console.error("Zalo queue unavailable");}},2000);
        timer.unref();
      });
      server.once("close",()=>{clearInterval(timer);shop.shutdown();});
    }
    return { server, dispose: () => {
      clearInterval(timer);
      shop?.shutdown();
      if(data!==sessions)data.db.close();
      sessions.db.close();
    } };
  } catch (error) {
    if(data!==sessions)data.db.close();
    sessions.db.close();
    throw error;
  }
}
