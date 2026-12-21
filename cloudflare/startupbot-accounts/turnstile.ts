import { HTTPError } from "../control-plane/src/http";

type Config = { STARTUPBOT_REQUIRE_TURNSTILE?: string; TURNSTILE_SITE_KEY?: string; TURNSTILE_SECRET?: string };
const protectedPaths = new Set([
  "/api/auth/email-otp/send-verification-otp",
  "/api/auth/email-otp/request-password-reset",
  "/api/auth/sign-in/email",
  "/api/auth/mobile/send-code",
  "/api/auth/mobile/password",
]);

export function widgetKey(env: Env & Config) {
  const key = env.TURNSTILE_SITE_KEY;
  if (!key && !env.TURNSTILE_SECRET && env.STARTUPBOT_REQUIRE_TURNSTILE !== "on") return "";
  if (!key || !/^[\w-]{1,100}$/.test(key) || !env.TURNSTILE_SECRET)
    return null;
  return key;
}

export async function checkTurnstile(req: Request, env: Env & Config, send: typeof fetch = fetch) {
  const url = new URL(req.url);
  if (req.method !== "POST" || !protectedPaths.has(url.pathname)) return;
  const key = widgetKey(env);
  if (key === null) throw new HTTPError(503, "verification_unavailable");
  if (!key) return;
  const response = req.headers.get("x-startupbot-challenge");
  if (!response || response.length > 2048) throw new HTTPError(403, "verification_required");
  let check;
  try {
    const result = await send("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET!, response }),
    });
    if (!result.ok) throw new Error();
    check = await result.json<{ success: boolean; hostname: string; action: string }>();
  } catch {
    throw new HTTPError(503, "verification_unavailable");
  }
  if (check?.success !== true || check.hostname !== url.hostname || check.action !== "account") {
    throw new HTTPError(403, "verification_required");
  }
}
