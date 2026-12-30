import { useState } from "react";
import { appVersion } from "@/lib/app-links";
import { productName } from "@/lib/brand";
import { t } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { startupbotRelease } from "../../../shared/startupbot-release";
import { CommandRow } from "./PairCodePanel";

const release = startupbotRelease(appVersion());

function checkoutLine() {
  const text = t("devicesPage.addFlow.serverCheckout", { app: productName() });
  const flag = "--frozen-lockfile";
  const command = "pnpm install " + flag;
  const start = text.indexOf(command);
  if (start < 0) return text;
  return <>{text.slice(0, start)}<bdi dir="ltr">pnpm install <span className="whitespace-nowrap">{flag}</span></bdi>{text.slice(start + command.length)}</>;
}

/** An archive URL derived from a version is only a candidate until GitHub lists that exact uploaded asset. */
export function ServerCommands() {
  const [state, setState] = useState<"checkout" | "checking" | "unavailable" | "published">("checkout");
  const published = state === "published" && release;
  const bin = release?.version.startsWith("0.") ? "openmausbot" : "startupbot";
  const cli = published ? `npx --package=${published.archiveUrl} ${bin}` : "pnpm startupbot";
  async function checkArchive() {
    if (!release) return;
    setState("checking");
    try {
      const response = await serverFetch(`https://api.github.com/repos/tigerthong1102/MoonBot/releases/tags/v${release.version}`, {
        credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(8_000),
      });
      const record = response.ok && await response.json();
      const found = record?.draft === false && record.tag_name === `v${release.version}` && Array.isArray(record.assets)
        && record.assets.some((asset: { state?: string; size?: number; browser_download_url?: string } | null) =>
          asset?.state === "uploaded" && Number(asset.size) > 0 && asset.browser_download_url === release.archiveUrl);
      setState(found ? "published" : "unavailable");
    } catch {
      setState("unavailable");
    }
  }
  return <>
    <p data-add-server-why="" className="text-[13px] leading-[18px] text-ink-secondary">
      {published ? t("devicesPage.addFlow.serverCommandsLine", { app: productName() }) : checkoutLine()}
    </p>
    <CommandRow label={t("devicesPage.route.anywhere", { app: productName() })} command={`${cli} account login && ${cli} serve --tunnel`} />
    <CommandRow label={t("devicesPage.addFlow.serverPrivate")} command={`${cli} serve --tailscale`} />
    {release && !published && <button type="button" data-server-release-check="" disabled={state === "checking"} onClick={checkArchive}
      className="settings-quiet w-fit max-w-full cursor-pointer whitespace-normal text-start text-[13px] max-sm:min-h-11 max-sm:min-w-11">{t(state === "checking" ? "common.checking" : "devicesPage.addFlow.checkArchive")}</button>}
    {state === "unavailable" && <p role="status" className="text-[13px] text-ink-secondary">{t("devicesPage.addFlow.archiveUnavailable")}</p>}
  </>;
}
