/** Published server archives keep the historical package and CLI name inside the StartupBot release. */
export const STARTUPBOT_RELEASES = "https://github.com/tigerthong1102/MoonBot/releases";

export function startupbotRelease(version) {
  if (typeof version !== "string" || version.length > 64) return null;
  const match = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?$/.exec(version);
  if (!match || match[0] !== version || match[4]?.split(".").some(part => /^0\d+$/.test(part))) return null;
  return { version, tagUrl: `${STARTUPBOT_RELEASES}/tag/v${version}`, archiveUrl: `${STARTUPBOT_RELEASES}/download/v${version}/openmausbot-${version}.tgz` };
}
