// A desktop that starts a managed SSH service holds a random proof for one pairing request.
// The unit stores only its verifier. Restarting setup installs a new verifier when a desktop needs to sign in again.
import { createHash, timingSafeEqual } from "node:crypto";
import { statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export function sshSetupPairing(env: NodeJS.ProcessEnv, now = Date.now) {
  const value = env.OMB_INSTALLED_BY === "desktop-ssh" ? env.OMB_SSH_PAIR_DIGEST : undefined;
  let digest = value && /^[0-9a-f]{64}$/.test(value) ? Buffer.from(value, "hex") : null;
  const marker = digest && env.OMB_DATA_DIR ? join(env.OMB_DATA_DIR, ".startupbot-ssh-pair-" + value) : null;
  return (method: string, path: string, proof: string | undefined): boolean => {
    if (!digest || !marker || method !== "POST" || path !== "/api/auth/pairing" || !proof || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return false;
    if (!timingSafeEqual(createHash("sha256").update(proof).digest(), digest)) return false;
    try {
      const age = now() - statSync(marker).mtimeMs;
      if (age < 0 || age >= 600_000) return false;
      // Only this claim survives process restarts and concurrent callers.
      unlinkSync(marker);
    } catch { return false; }
    digest = null;
    return true;
  };
}
