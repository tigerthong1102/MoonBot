/** Domains operated by the upstream service. StartupBot never sends service credentials or diagnostics to them. */
export function upstreamServiceHost(host) {
  const name = host.toLowerCase().replace(/\.+$/, "");
  return ["openmausbot.com", "mausbot.com", "mausbot.si", "milindsoni201.workers.dev"].some(domain => name === domain || name.endsWith("." + domain)) || name === "omb-cloud-staging.fly.dev";
}

/** Relay grants and cached credentials may dial only DNS names provisioned by this operator. */
export function authorizedRelayHost(host, configured = typeof process === "undefined" ? "" : process.env?.STARTUPBOT_RELAY_HOSTS) {
  if (typeof host !== "string" || !configured || upstreamServiceHost(host) || host.length > 253) return false;
  const dnsName = /^(?=.+\.[a-z][a-z0-9-]*$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  return dnsName.test(host) && configured.split(",").some(name => name.trim().toLowerCase() === host);
}
