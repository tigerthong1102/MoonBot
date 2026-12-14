import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { checkDestination } from "./deployment.mjs";
import { checkDollarPrice, checkLiveCheckout } from "./paddle-live.mjs";
import { checkUnpaid, received, dollarOrder, reconcileDollar } from "./paddle-dollar.mjs";
import { paddleApi, verifyEvent } from "./paddle.mjs";
import { requireState as check } from "./periods.mjs";

function persist(file, ids) {
  const temp = file + "." + randomUUID();
  writeFileSync(temp, JSON.stringify(ids), { flag: "wx", mode: 0o600, flush: true });
  try {
    try {
      linkSync(temp, file);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const prior = JSON.parse(readFileSync(file, "utf8"));
      check(prior.event === ids.event, "dollar_conflict");
      return prior;
    }
  } finally {
    unlinkSync(temp);
  }
}

function save(file, ids) {
  const prior = persist(file, ids);
  // A replay has its own delivery status even if Paddle never received our original 200.
  if (prior && prior.notification !== ids.notification)
    persist(file + ".replay-" + ids.notification, ids);
}

function* replayReceipts(file, original) {
  const prefix = basename(file) + ".replay-";
  for (const entry of readdirSync(dirname(file))) {
    if (!entry.startsWith(prefix)) continue;
    const notification = entry.slice(prefix.length);
    if (!/^ntf_[a-z0-9]{26}$/.test(notification)) continue;
    const ids = JSON.parse(readFileSync(join(dirname(file), entry), "utf8"));
    check(ids.event === original.event && ids.notification === notification, "dollar_event");
    yield ids;
  }
}

function checkout(token) {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>StartupBot · Private payment check</title>
<h1>StartupBot · USD 1.00</h1>
<p>One payment, tax included. No renewal or subscription. No AI allowance.</p>
<p>Only continue if Paddle shows exactly USD 1.00. If you already paid, do not pay again.</p>
<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
<script>Paddle.Initialize({token:${JSON.stringify(token)},checkout:{settings:{allowDiscountRemoval:false,showAddDiscounts:false,allowLogout:false}}});</script></html>`;
}

function serve(api, config, secret, file, offerCheckout) {
  const path = "/checkout?_ptxn=" + config.acceptance.transaction;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    const end = (code, body) => res.writeHead(code).end(body);
    try {
      if (offerCheckout && req.method === "GET" && req.url === path) {
        if (existsSync(file)) return end(410);
        await checkUnpaid(api, config);
        if (existsSync(file)) return end(410);
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return end(200, checkout(config.clientToken));
      }
      if (req.method !== "POST" || req.url !== "/webhooks/paddle") return end(404);
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 256 * 1024) return end(413);
        chunks.push(chunk);
      }
      const event = verifyEvent(Buffer.concat(chunks), req.headers["paddle-signature"], secret);
      const ids = received(config, event);
      if (ids) save(file, ids);
      return end(200);
    } catch (error) {
      return end(error.status === 401 ? 401 : 503);
    }
  });
  server.requestTimeout = 15000;
  return server;
}

export async function acceptance(command, env, http) {
  const offerCheckout = command === "serve-1-usd";
  check(offerCheckout || command === "verify" || command === "receive-only", "dollar_command");
  check(env.PADDLE_ENVIRONMENT === "live", "live_only");
  const config = JSON.parse(readFileSync(env.AI_CONFIG, "utf8"));
  const { transaction } = dollarOrder(config);
  const file = env.AI_CONFIG + "." + transaction + ".receipt";
  const api = paddleApi("live", env.PADDLE_API_KEY, http);
  if (command === "verify") {
    check(existsSync(file), "dollar_receipt_missing");
    const original = JSON.parse(readFileSync(file, "utf8"));
    return reconcileDollar(api, config, original, replayReceipts(file, original));
  }
  await checkDestination(api, config, env.PADDLE_WEBHOOK_SECRET);
  if (offerCheckout) {
    check(!existsSync(file), "dollar_already_received");
    await checkLiveCheckout(api, config);
    await checkDollarPrice(api, config);
    await checkUnpaid(api, config);
    const probe = file + "." + randomUUID();
    try {
      save(probe, {});
    } finally {
      if (existsSync(probe)) unlinkSync(probe);
    }
  }
  return serve(api, config, env.PADDLE_WEBHOOK_SECRET, file, offerCheckout);
}

if (import.meta.main) {
  try {
    const [command, ...rest] = process.argv.slice(2);
    check(!rest.length, "dollar_command");
    const result = await acceptance(command, process.env);
    if (command === "verify") console.log(result);
    else {
      result.on("error", () => {
        console.error("Private checkout unavailable");
        process.exitCode = 1;
      });
      result.listen(0, "127.0.0.1", () => {
        console.log({ loopbackPort: result.address().port, commercialGo: false });
        setTimeout(() => result.close(), 15 * 60000).unref();
      });
    }
  } catch (error) {
    const safe = /^dollar_(?:command|order|event|delivery|item|state|amount|checkout|capture|invoice|receipt_missing|already_received)$/;
    console.error("Payment unverified", safe.test(error.message) ? error.message : "configuration_or_provider");
    process.exitCode = 1;
  }
}
