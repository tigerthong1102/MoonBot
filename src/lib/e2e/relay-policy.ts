import { authorizedRelayHost } from "../../../shared/service-hosts.mjs";

declare const __STARTUPBOT_RELAY_HOSTS__: string;
declare const __STARTUPBOT_TEST_RELAY__: boolean;

export function configuredRelayHost(host: unknown): boolean {
  return authorizedRelayHost(host, typeof __STARTUPBOT_RELAY_HOSTS__ === "string" ? __STARTUPBOT_RELAY_HOSTS__ : "");
}

/** Check the exact destination before connecting, including routes restored from storage. */
export function configuredRelayUrl(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (typeof __STARTUPBOT_TEST_RELAY__ !== "undefined" && __STARTUPBOT_TEST_RELAY__
    && /^ws:\/\/127\.0\.0\.1:[0-9]+\/v1\/phone$/.test(value)) return true;
  return configuredRelayHost(url.hostname) && value === `wss://${url.hostname}/v1/phone`;
}
