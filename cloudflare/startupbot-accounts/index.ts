import { retireShops } from "./zalo-lifecycle";
import { continueReferrals, issueHandoff } from "./referral-handoff";
import { referralDashboard } from "./referral-dashboard";
import { drainNotices } from "./referral-notices";
import { expireReferrals, referralProfile, serviceKey, type InviteEnv } from "./referrals";
import { inviteFriend, stopFriendInvites } from "./friend-invites";
import { renewBrowserGrant } from "./browser-lifetime";
import { accountSession, createAuth } from "../control-plane/src/auth";
import { handleAccountAuth, checkScheduleProof, issueScheduleProof } from "../control-plane/src/mobile-schedule-authority";
import { accountDiscovery, expireDiscovery, readPin, refreshBrief } from "./discovery.mjs";
import { errorResponse, HTTPError, json, readBoundedJSON, withBoundedRequestBody } from "../control-plane/src/http";
import { handleSecurity, isSecurityRoute } from "./security";
import { handleExtension, isExtensionRoute } from "./extension";

const methods = new Map([
  ["/api/auth/sign-out","POST"], ["/api/auth/revoke-sessions","POST"],
  ["/api/auth/get-session","GET"], ["/api/auth/list-sessions","GET"],
  ["/api/auth/revoke-session","POST"], ["/api/auth/revoke-other-sessions","POST"],
  ["/v1/referral-sources","POST"], ["/v1/referrals","POST"], ["/v1/connections/zalo","POST"], ["/v1/connections/business","POST"],
  ["/account/referrals","POST"],
  ["/v1/friend-referral","POST"], ["/v1/friend-invites","POST"], ["/v1/discovery","POST"], ["/v1/me","GET"], ["/v1/mobile-schedule-proof","POST"], ["/v1/mobile-schedule-proof/check","POST"],
]);

export default {
  async scheduled(_event: ScheduledController, env: Env & {ZALO?:{retire(account:string):Promise<boolean>}}) { await Promise.all([retireShops(env),drainNotices(env)]); await expireReferrals(env.DB); await expireDiscovery(env.DB); await refreshBrief(env.DB); },
  async fetch(input: Request, env: InviteEnv & { ZALO?: {command(account:string, session:string, body:unknown, email:string):Promise<Response>; business?(account:string, session:string, body:unknown, email:string):Promise<Response>}; NEWS_PUBLIC?: Fetcher; BLOG_PUBLIC?: Fetcher }, ctx: ExecutionContext): Promise<Response> {
    try {
      if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) return errorResponse(503,"account_unavailable");
      const url = new URL(input.url);
      if (url.origin !== env.BETTER_AUTH_URL) return errorResponse(404,"not_found");
      if (input.headers.has("Origin") && input.headers.get("Origin") !== url.origin) return errorResponse(403,"origin_denied");
      if (input.method === "POST" && input.headers.get("sec-fetch-site") === "cross-site") return errorResponse(403,"origin_denied");
      if (input.method === "GET" && url.pathname === "/account/referrals") return continueReferrals(input);
      if (input.method === "GET" && url.pathname === "/v1/discovery/pin") {
        return Response.json({ href: await readPin(env.DB, url.searchParams.get("lang") ?? "") }, {
          headers: { "cache-control": "public, max-age=30", "x-content-type-options": "nosniff" },
        });
      }
      if (url.pathname === "/friend-invites/stop" && ["GET", "POST"].includes(input.method)) return await stopFriendInvites(input, env);
      if (methods.get(url.pathname) !== input.method &&
          !isSecurityRoute(url.pathname, input.method) && !isExtensionRoute(url.pathname, input.method))
        return errorResponse(404, "not_found");
      const req = await withBoundedRequestBody(input);
      if (url.pathname === "/v1/referral-sources") {
        if (url.search || ["origin","authorization","cookie"].some(name=>req.headers.has(name)) ||
            !serviceKey(env.STARTUPBOT_REFERRAL_SERVICE_KEY,req.headers.get("x-startupbot-referral")) ||
            !serviceKey(env.STARTUPBOT_FRIEND_REPORT_KEY,req.headers.get("x-startupbot-friend-report")))
          return errorResponse(404,"not_found");
        const codes = await readBoundedJSON(req,2048);
        if (!Array.isArray(codes) || !codes.length || codes.length>50 ||
            !codes.every(code=>typeof code==="string" && /^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/.test(code)))
          return errorResponse(400,"invalid_request");
        const rows = await env.DB.prepare(`SELECT code,owner FROM sb_friend_codes
          WHERE code IN (${codes.map(()=>"?").join(",")}) AND EXISTS
            (SELECT 1 FROM sb_friend_joins j WHERE j.code=sb_friend_codes.code)`)
          .bind(...codes).all<{code:string;owner:string|null}>();
        return json(rows.results);
      }
      const language = req.headers.get("x-inbox-language") === "en" ? "en" : "vi";
      const auth = createAuth(env,ctx,{authBaseURL:url.origin,allowedOrigins:new Set([url.origin]),emailFrom:env.EMAIL_FROM},crypto.randomUUID(),"StartupBot",language);
      if (url.pathname === "/account/referrals") return await issueHandoff(req,env,auth);
      if (url.pathname === "/v1/referrals") return await referralDashboard(req,env,auth);
      if (url.pathname === "/v1/friend-invites" || url.pathname === "/v1/friend-referral")
        return await inviteFriend(req, env, auth, ctx, url.pathname === "/v1/friend-referral");
      const extension = await handleExtension(req,env,auth);
      if (extension) return extension;
      const security = await handleSecurity(req,env,auth,ctx);
      if (security) return security;
      if (methods.get(url.pathname) !== input.method) return errorResponse(404,"not_found");
      if (url.pathname === "/v1/mobile-schedule-proof") return await issueScheduleProof(req,env,auth);
      if (url.pathname === "/v1/mobile-schedule-proof/check") return await checkScheduleProof(req,env);
      const business=url.pathname === "/v1/connections/business";
      if (url.pathname === "/v1/discovery" || url.pathname === "/v1/connections/zalo" || business) {
        if (req.headers.get("origin") !== url.origin && !req.headers.get("authorization")?.startsWith("Bearer "))
          return errorResponse(403,"origin_denied");
        // Never fall back to a cookie when a supplied bearer failed verification.
        const session = req.headers.has("authorization")
          ? await accountSession(req, auth)
          : await auth.api.getSession({ headers: req.headers, query: { disableCookieCache: true, disableRefresh: true } });
        if (!session?.user.emailVerified || session.session.expiresAt.getTime() <= Date.now()) return errorResponse(401,"unauthorized");
        if (url.pathname === "/v1/connections/zalo" || business) {
          if (url.search || !session.session.id || !env.ZALO) return errorResponse(503,"unavailable");
          const body = await readBoundedJSON(req,65536);
          if(business && !env.ZALO.business)return errorResponse(503,"unavailable");
          const result = business ? await env.ZALO.business!(session.user.id,session.session.id,body,session.user.email) : await env.ZALO.command(session.user.id,session.session.id,body,session.user.email);
          return new Response(result.body, { status: result.status, headers: {
            "content-type":"application/json; charset=utf-8","cache-control":"private, no-store","x-content-type-options":"nosniff",
          } });
        }
        return await accountDiscovery(env, session.user.id, await readBoundedJSON(req,2048),input.cf?.country);
      }
      if (url.pathname === "/v1/me") {
        const session = await accountSession(req,auth);
        if (!session) return errorResponse(401,"unauthorized");
        await renewBrowserGrant(req, env.DB, auth, session);
        const {id,email,name,emailVerified} = session.user;
        const referral = emailVerified && serviceKey(env.STARTUPBOT_REFERRAL_SERVICE_KEY, req.headers.get("x-startupbot-referral"))
          ? await referralProfile(env, id) : undefined;
        return json({user:{id,email,name,emailVerified}, ...(referral && {referral})});
      }
      const response = await handleAccountAuth(req,env,auth);
      if (req.method === "GET" && response.ok && (req.headers.has("cookie") || !req.headers.has("authorization") || req.headers.get("x-startupbot-web") === "1")) {
        const headers = new Headers(response.headers);
        headers.delete("set-auth-token");
        headers.delete("content-length");
        headers.set("cache-control", "no-store");
        const payload = JSON.stringify(await response.json(), (key, value) => key === "token" ? undefined : value);
        return new Response(payload, { headers, status: response.status });
      }
      const result = new Response(response.body,response);
      result.headers.set("cache-control","no-store");
      return result;
    } catch (e) {
      return e instanceof HTTPError ? errorResponse(e.status,e.code) : errorResponse(500,"internal_error");
    }
  }
};
export { ZaloOwnerStatus } from "./zalo-owner";
export { LegacySignIn } from "./legacy";
export { ReferralPortal } from "./referral-portal";
