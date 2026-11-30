import { createServer } from "node:http";
import { isIP, type AddressInfo } from "node:net";
import { createZaloOfficialWebhookClient, zaloPairingEnabled } from "./zalo-official.ts";
import { openZaloPrivateDatabase } from "./zalo-private-database.ts";
import { createZaloWebhookPilot } from "./zalo-webhook.ts";
import { json } from "./webhook-ingress.ts";

function requirePilot() {
  if (!zaloPairingEnabled()) throw new Error("pilot-disabled");
}

/** The reverse proxy terminates TLS. This process exposes only Zalo ingress and a loopback health check. */
export async function startZaloWebhookHost(home: string, port: number, onMaintenanceError: () => void) {
  requirePilot();
  const db = openZaloPrivateDatabase(home, "inbox.sqlite", true);
  try {
    const pilot = createZaloWebhookPilot(db);
    pilot.purgeExpired();
    const server = createServer({
      headersTimeout: 10_000, requestTimeout: 30_000, connectionsCheckingInterval: 1_000,
    }, (req, res) => {
      if (!zaloPairingEnabled()) return json(res, 503, {});
      if (req.method === "GET" && req.url === "/health") return json(res, 200, { ready: true });
      const url = URL.parse(req.url ?? "", "http://localhost");
      if (!url || url.pathname !== req.url) return json(res, 404, {});
      void pilot.door(req, res, url).then(handled => {
        if (!handled) json(res, 404, {});
      }).catch(() => {
        if (res.headersSent) res.destroy();
        else json(res, 503, {});
      });
    });
    server.setTimeout(15_000, socket => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const maintenance = setInterval(() => {
      try { pilot.purgeExpired(); }
      catch { onMaintenanceError(); }
    }, 60_000);
    maintenance.unref();
    return {
      port: (server.address() as AddressInfo).port,
      async close() {
        clearInterval(maintenance);
        const timeout = setTimeout(() => server.closeAllConnections(), 5_000);
        timeout.unref();
        try { await new Promise<void>(resolve => server.close(() => resolve())); }
        finally {
          clearTimeout(timeout);
          db.close();
        }
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function publicOrigin(input: string) {
  const value = URL.parse(input);
  const hostname = value?.hostname ?? "";
  if (!value || value.protocol !== "https:" || value.username || value.password ||
      value.href !== value.origin + "/" || !hostname.includes(".") || isIP(hostname) ||
      /\.(localhost|local|internal)\.?$/i.test(hostname)) throw new Error("invalid-public-origin");
  return value.origin;
}

export async function manageZaloWebhook(options: {
  action: "configure" | "check";
  home: string;
  accountId: string;
  token: string;
  origin: string;
  request?: typeof fetch;
}) {
  requirePilot();
  const origin = publicOrigin(options.origin);
  const client = createZaloOfficialWebhookClient(options.accountId, options.token, options.request);
  await client.verifyIdentity();
  const remoteUrl = await client.configuredUrl();
  if (options.action === "configure" && remoteUrl) return "remote-webhook-exists";
  const db = openZaloPrivateDatabase(options.home, "inbox.sqlite");
  try {
    const pilot = createZaloWebhookPilot(db);
    const current = pilot.inspect(options.accountId);
    if (options.action === "check") {
      if (!current) return "endpoint-missing";
      if (!remoteUrl) return "remote-webhook-missing";
      const url = origin + "/hooks/zalo-official/" + current.endpoint;
      if (remoteUrl !== url) return "remote-webhook-mismatch";
      const reachable = await client.test(url);
      if (pilot.inspect(options.accountId)?.endpoint !== current.endpoint) return "endpoint-changed";
      return reachable ? "provider-reachable" : "webhook-unverified";
    }
    if (current) return "local-endpoint-exists";
    const { endpoint, path, secret } = pilot.register(options.accountId);
    const url = origin + path;
    try {
      const reachable = await client.configure(url, secret);
      if (pilot.inspect(options.accountId)?.endpoint !== endpoint) return "endpoint-changed";
      return reachable ? "provider-reachable" : "webhook-unverified";
    } catch {
      // The platform can save the URL even if the response is lost or verification fails.
      return "configuration-unknown";
    }
  } finally { db.close(); }
}
