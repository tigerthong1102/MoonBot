import { startupbotRelease } from "../shared/startupbot-release.mjs";

export function newer(current, offered) {
  if (![current, offered].every(v => startupbotRelease(v) && !v.includes("-"))) return false;
  const before = current.split(".").map(Number);
  const after = offered.split(".").map(Number);
  const i = before.findIndex((n, j) => n !== after[j]);
  return i >= 0 && after[i] > before[i];
}

export async function notice({ target, current, request }) {
  if (!["win32-x64", "win32-arm64", "linux-x64"].includes(target)) return;
  try {
    const response = await request("https://startupbot.ai/updates/desktop.json", {
      signal: AbortSignal.timeout(8000), redirect: "error", credentials: "omit",
    });
    if (!response.ok) return;
    const offered = (await response.json())[target];
    if (newer(current, offered)) return offered;
  } catch {
    // An optional notice must never block offline startup.
  }
}
