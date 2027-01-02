import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export function baselineBrowser(root) {
  const builder = parse(readFileSync(join(root, "electron-builder.yml"), "utf8"));
  const destinations = builder.win.extraResources.map(resource => resource.to)
    .filter(name => name === "browser-engine" || name === "browser-automation");
  assert.equal(destinations.length, 1, "Expected exactly one Windows browser resource in the baseline");
  return destinations[0];
}

export async function openConfiguredChat({ baseline, evaluate, until }) {
  if (baseline) {
    await until(() => evaluate("Boolean(document.querySelector('[data-welcome=meet]'))"), "the first-run welcome");
    assert.doesNotMatch(await evaluate("document.body.innerText"), /\b(?:OpenMausBot|MausBot)\b/);
    await until(() => evaluate(`(() => { const next = document.querySelector('[data-welcome=meet] [data-primary]:not([data-sign-in]):not([disabled])'); if (!next) return false; next.click(); return true; })()`), "the connected fixture's Next action");
    await until(() => evaluate(`(() => {
      const button = document.querySelector('[data-chief-create]:not([disabled])');
      return button?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window })) === true;
    })()`), "the StartupBot helper introduction to accept Create");
    await until(() => evaluate("!document.querySelector('[data-welcome], [data-chief-intro]') && Boolean(document.querySelector('[data-startupbot-avatar]'))"), "the StartupBot chat and branded helper avatar");
  } else {
    await until(() => evaluate("(async () => !document.querySelector('[data-welcome]') && Boolean(document.querySelector('[data-startupbot-avatar]')) && Boolean((await (await fetch('/api/config')).json()).onboarding?.completedAt))()"), "the configured provider to open the branded first-run chat");
  }
}

export async function openNotificationSettings({ baseline, evaluate, until }) {
  if (baseline) await evaluate("document.querySelector('[data-settings-sheet] [data-settings-page=app]').click()");
  else {
    const advancedSwitch = "document.querySelector('[data-settings-advanced-switch]')";
    await evaluate(`if ((${advancedSwitch}).getAttribute('aria-checked') !== 'true') (${advancedSwitch}).click()`);
    await until(() => evaluate("Boolean(document.querySelector('[data-settings-page=general]'))"), "Advanced settings navigation");
    await evaluate("document.querySelector('[data-settings-page=general]').click()");
  }
}
