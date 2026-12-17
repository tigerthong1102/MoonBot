import { startupbotRelease } from "../shared/startupbot-release.mjs";

export function newer(current, offered) {
  if (![current, offered].every(v => startupbotRelease(v) && !v.includes("-"))) return false;
  const before = current.split(".").map(Number);
  const after = offered.split(".").map(Number);
  const i = before.findIndex((n, j) => n !== after[j]);
  return i >= 0 && after[i] > before[i];
}

export async function notice({ target, current, enabled, request, prompt, open, t }) {
  if (!["win32-x64", "win32-arm64", "linux-x64"].includes(target) || !enabled()) return;
  try {
    const response = await request("https://startupbot.ai/updates/desktop.json", {
      signal: AbortSignal.timeout(8000), redirect: "error", credentials: "omit",
    });
    if (!response.ok) return;
    const offered = (await response.json())[target];
    if (!newer(current, offered) || !enabled()) return;
    const buttons = [t("native.viewer.open"), t("update.card.later")];
    const choice = await prompt({
      type: "info", title: t("update.card.title"), message: "StartupBot " + current + " → " + offered,
      detail: "https://startupbot.ai/download/", buttons, defaultId: 1, cancelId: 1,
    });
    if (choice.response === 0) await open("https://startupbot.ai/download/");
  } catch {
    // An optional notice must never block offline startup.
  }
}
