import { HTTPError, readBoundedBody } from "../control-plane/src/http";

export type AccountEnv = Env & { STARTUPBOT_PWNED_PASSWORDS?: string; STARTUPBOT_REQUIRE_PASSWORD?: string };

export function validatePassword(value: string, email: string) {
  const normalized = value.normalize("NFKC");
  const compact = normalized.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const local = email.split("@")[0].replace(/[^\p{L}\p{N}]/gu, "");
  if (Array.from(normalized).length < 15 || value.length > 128 || !compact ||
      compact === local || /^(?:password|passw0rd|qwerty|letmein|welcome|admin|iloveyou|startupbot|matkhau|abc|1234567890?)[0-9]*$/u.test(compact) ||
      /^(?:1234567890|abcdefghijklmnopqrstuvwxyz|qwertyuiopasdfghjklzxcvbnm)/.test(compact) ||
      /^(.{1,12})\1+$/u.test(compact) || compact === "correcthorsebatterystaple") {
    throw new HTTPError(400, "weak_password");
  }
}

export async function checkBreach(env: AccountEnv, password: string, request: typeof fetch = fetch) {
  if (env.STARTUPBOT_PWNED_PASSWORDS !== "on") return;
  const bytes = new TextEncoder().encode(password.normalize("NFKC"));
  // Pwned Passwords uses a five-hex SHA-1 prefix. Never send the full digest.
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-1", bytes)),
    n => n.toString(16).padStart(2, "0")).join("").toUpperCase();
  let breached = false;
  try {
    const res = await request("https://api.pwnedpasswords.com/range/" + hash.slice(0, 5), {
      headers: { "Add-Padding": "true", "User-Agent": "StartupBot-Accounts" },
      redirect: "manual", signal: AbortSignal.timeout(4000),
    });
    if (res.status !== 200 || !res.body) throw new Error();
    const bytes = await readBoundedBody(res, 256 * 1024);
    const lines = new TextDecoder().decode(bytes).trim().split(/\r?\n/);
    if (lines.length < 800) throw new Error();
    for (const line of lines) {
      if (!/^[0-9A-F]{35}:\d+$/.test(line)) throw new Error();
      if (line.slice(0, 35) === hash.slice(5) && Number(line.slice(36)) > 0) breached = true;
    }
  } catch {
    throw new HTTPError(503, "password_check_unavailable");
  }
  if (breached) throw new HTTPError(400, "weak_password");
}
