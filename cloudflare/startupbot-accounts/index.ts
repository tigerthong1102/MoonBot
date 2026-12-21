import { accountSession, createAuth } from "../control-plane/src/auth";
import { handleAccountAuth, checkScheduleProof, issueScheduleProof } from "../control-plane/src/mobile-schedule-authority";
import { errorResponse, HTTPError, json, withBoundedRequestBody } from "../control-plane/src/http";
import { handleSecurity, isSecurityRoute } from "./security";
import { handleExtension, isExtensionRoute } from "./extension";

const methods = new Map([
  ["/api/auth/sign-out","POST"], ["/api/auth/revoke-sessions","POST"],
  ["/api/auth/get-session","GET"], ["/api/auth/list-sessions","GET"],
  ["/api/auth/revoke-session","POST"], ["/api/auth/revoke-other-sessions","POST"],
  ["/v1/me","GET"], ["/v1/mobile-schedule-proof","POST"], ["/v1/mobile-schedule-proof/check","POST"],
]);

export default {
  async fetch(input: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) return errorResponse(503,"account_unavailable");
      const url = new URL(input.url);
      if (url.origin !== env.BETTER_AUTH_URL) return errorResponse(404,"not_found");
      if (input.headers.has("Origin") && input.headers.get("Origin") !== url.origin) return errorResponse(403,"origin_denied");
      if (input.method === "POST" && input.headers.get("sec-fetch-site") === "cross-site") return errorResponse(403,"origin_denied");
      if (methods.get(url.pathname) !== input.method &&
          !isSecurityRoute(url.pathname, input.method) && !isExtensionRoute(url.pathname, input.method))
        return errorResponse(404, "not_found");
      const req = await withBoundedRequestBody(input);
      const language = req.headers.get("x-inbox-language") === "en" ? "en" : "vi";
      const auth = createAuth(env,ctx,{authBaseURL:url.origin,allowedOrigins:new Set([url.origin]),emailFrom:env.EMAIL_FROM},crypto.randomUUID(),"StartupBot",language);
      const extension = await handleExtension(req,env,auth);
      if (extension) return extension;
      const security = await handleSecurity(req,env,auth,ctx);
      if (security) return security;
      if (methods.get(url.pathname) !== input.method) return errorResponse(404,"not_found");
      if (url.pathname === "/v1/mobile-schedule-proof") return await issueScheduleProof(req,env,auth);
      if (url.pathname === "/v1/mobile-schedule-proof/check") return await checkScheduleProof(req,env);
      if (url.pathname === "/v1/me") {
        const session = await accountSession(req,auth);
        if (!session) return errorResponse(401,"unauthorized");
        const {id,email,name,emailVerified} = session.user;
        return json({user:{id,email,name,emailVerified}});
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
export { LegacySignIn } from "./legacy";
