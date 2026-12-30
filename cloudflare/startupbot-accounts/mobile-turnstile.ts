import { HTTPError } from "../control-plane/src/http";

type Config = { TURNSTILE_SITE_KEY?: string; TURNSTILE_SECRET?: string };

// All delegated clients require this proof. Missing or partial bindings must fail closed.
export function widgetKey(env: Env & Config) {
  const key = env.TURNSTILE_SITE_KEY;
  if (!key || !/^[\w-]{1,100}$/.test(key) || !env.TURNSTILE_SECRET)
    return null;
  return key;
}

export async function checkMobileTurnstile(req: Request, env: Env & Config) {
  const url = new URL(req.url);
  const key = widgetKey(env);
  if (key === null) throw new HTTPError(503, "verification_unavailable");
  const response = req.headers.get("x-startupbot-challenge");
  if (!response || response.length > 2048) throw new HTTPError(403, "verification_required");
  let check;
  try {
    const result = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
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
