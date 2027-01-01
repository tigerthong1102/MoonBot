import { acceptTerms, acceptedTerms, managedTermsRevision, requireTerms } from "./managed-terms.mjs";
import { planChoices } from "./plan-picker.js";
import { promotionPeer } from "./promotions.mjs";
import { prepareLiveAccount } from "./live-account.mjs";
import { SandboxInvitations } from "./enrollment.mjs";
import { payosBilling } from "./payos.mjs";
import { lookupAccounts } from "./account-lookup.mjs";
import { exposure } from "./exposure.mjs";
import { spendable, enabledModels, windowsFor } from "./allowance.mjs";
import { streamWork } from "./streaming.mjs";
import { createRequire } from "node:module";
import { requireDraft } from "./draft-contract.mjs";
import { checkoutGeneration, checkoutView, paymentReported } from "./unpaid-checkout.mjs";
import { createServer } from "node:http";
import { referralAmounts } from "../../../shared/friend-invites/currency.mjs";
import { referralLabels } from "../../../shared/friend-invites/rewards.mjs";
import { reconcileOnStart } from "./friend-referrals.mjs";
import { checkReportKey, referralReport } from "./referral-report.mjs";
import { readFileSync } from "node:fs";
import { ControlPlaneError, createControlPlaneClient, validDeviceGrant } from "../../../electron/control-plane-client.mjs";
import { mobileSessions } from "../mobile-sessions.mjs";
import { Fault, digest } from "../ledger.mjs";
import { models } from "./inference.mjs";
import { requireState as check } from "./periods.mjs";

async function bytes(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 512000) throw new Fault(413, "body_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function visiblePlan(s, p) {
  const selected = enabledModels(s, p.models);
  return { ...p, models: selected, available: p.available && selected.length > 0 };
}
function subscriptionView(c, g, provider) {
  if (c?.currency !== "USD" || !c.subscription || !c.renew || c.state !== "active") return;
  const values = [c.orderId, c.revision, c.nextPlan, c.nextAt, g?.id];
  if (provider === "dodo") values.push(c.subscription, c.customer, c.updated, g?.plan);
  return digest(JSON.stringify(values));
}
function historicalPlans(s) {
  const terms = new Map();
  return ({ revision, plan }) => {
    if (!terms.has(revision)) terms.set(revision, s.catalog.read(revision).plans);
    return terms.get(revision).find((p) => p.id === plan);
  };
}
function invoiceView(view, payment) {
  return digest(JSON.stringify(["invoice", view, payment]));
}

function account(s, owner, billing, view) {
  const historical = historicalPlans(s);
  const g = s.current(owner);
  const windows=g && windowsFor(s,g);
  const c = s.contract(owner);
  const pending = c?.currency === "USD" && c.state === "pending";
  const confirming = pending && paymentReported(s, c.session);
  const latest = s.catalog.read();
  const restart = s.restartable(c);
  const pinned = restart ? latest : s.catalog.read(c?.revision);
  const limit = s.environment === "live" && (!c || restart) ? billing.newOrderLimit() : Infinity;
  const visible = pinned.plans.map((p) => {
    const compatible = !c?.subscription || restart || p.id === g?.plan || (billing.canSchedule?.(p) ?? true);
    return visiblePlan(s, { ...p, available: compatible &&
      latest.plans.some((row) => row.id === p.id && row.available) && p.allowance <= limit });
  });
  const choices = g ? visible.find((p) => p.id === g.plan).models : enabledModels(s, s.availableModels?.() ?? models);
  const routines = !!s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_schedule_runs'");
  const routineJoin = routines ? "LEFT JOIN ai_schedule_runs z ON z.owner=r.owner AND z.id=r.id" : "";
  const kind = routines
    ? "COALESCE(w.kind,CASE WHEN z.id IS NOT NULL THEN 'routine' ELSE 'other' END)"
    : "COALESCE(w.kind,'other')";
  const taskId = routines ? "COALESCE(x.task,y.task,z.routine,r.id)" : "COALESCE(x.task,y.task,r.id)";
  const role = routines
    ? "COALESCE(x.role,y.role,CASE WHEN z.id IS NOT NULL THEN 'scheduler' END)"
    : "COALESCE(x.role,y.role)";
  return {
    billingProvider: billing.provider,
    revision: latest.revision,
    contractRevision: pinned.revision,
    plans: visible,
    models: choices,
    inventory: s.modelInventory?.() ?? [],
    rates: s.modelRates?.(choices) ?? [],
    state: c?.state ?? "none",
    renew: c?.renew,
    scheduledAction: c?.scheduledAction,
    nextAt: c?.nextAt,
    subscriptionView: subscriptionView(c, g, billing.provider),
    planChangePending: c?.subscription ? billing.changePending?.(c) : undefined,
    upgradePending: c?.subscription ? billing.upgradePending?.(c) : undefined,
    cancellationPending: c?.subscription ? billing.cancellationPending?.(c) : undefined,
    nextPlan: c?.renew ? c.nextPlan : null,
    subscribed: !!c?.subscription,
    checkoutView: confirming ? undefined : checkoutView(c),
    checkoutGeneration: checkoutGeneration(s, owner),
    paddlePending: pending
      ? {
          plan: c.sku,
          ...(billing.provider === "dodo" && c.url ? { canCheckStatus: true } : {}),
          canResume: !confirming && !c.subscription && (!!c.url || c.phase === "pending"),
        }
      : undefined,
    restart,
    period: g && {
      id: g.id,
      plan: g.plan,
      concurrency: visible.find((p) => p.id === g.plan).concurrency,
      start: g.start,
      end: g.end,
      used: g.spent - g.pending,
      pending: g.pending,
      remaining: Math.max(0, g.credits - g.spent),
      windows,
      spendable: spendable(s, g, visible.find((p) => p.id === g.plan).models,windows),
      allowance: g.credits,
      noticeAt: s.noticeAt(g),
      ceiling: g.ceiling,
      frozen: g.frozen,
    },
    usage: s.all(
      `SELECT r.id requestId,r.created,r.state,r.cost,a.held,d.model,d.input,d.output,
      ${kind} kind,${taskId} taskId,COALESCE(x.step,y.step) step,${role} role
      FROM requests r
      JOIN allocations a ON a.owner=r.owner AND a.request=r.id
      JOIN usage_details d ON d.owner=r.owner AND d.requestId=r.id
      LEFT JOIN ai_steps x ON x.owner=r.owner AND x.request=r.id
      LEFT JOIN ai_rejected_steps y ON y.owner=r.owner AND y.request=r.id
      LEFT JOIN ai_work w ON w.owner=r.owner AND w.task=COALESCE(x.task,y.task)
      ${routineJoin}
      WHERE r.owner=? ORDER BY r.created DESC LIMIT 100`,
      owner,
    ),
    payments: s
      .all(
        `SELECT g.payment AS paymentRef,u.grantId AS upgradeId,o.currency,o.amount,coalesce(u.amount,m.subtotal-m.amount) AS upgradeAmount,m.code promoCode,m.amount promoAmount,k.revision,p.plan,g.start,coalesce(n.previousEnd,g.end) AS end,p.invoice,p.tax,p.frozen,r.resolution,r.subtotal,r.tax AS retainedTax
       FROM grants g JOIN orders o ON o.id=g.orderId JOIN ai_contracts k ON k.orderId=g.orderId
       JOIN ai_periods p ON g.id=p.grantId LEFT JOIN ai_retained r ON r.payment=g.payment
       LEFT JOIN ai_paid_upgrades u ON u.grantId=g.id LEFT JOIN ai_paid_upgrades n ON n.previousGrantId=g.id
       LEFT JOIN ai_promo_uses m ON m.payment=g.payment
       WHERE g.owner=? ORDER BY g.start DESC`,
        owner,
      )
      .map((row) => {
        const { paymentRef, upgradeId, upgradeAmount, promoCode, promoAmount, ...receipt } = row;
        if (row.currency !== "USD") return receipt;
        if (billing.provider === "dodo" && billing.invoice && paymentRef?.startsWith("dodo:pay_"))
          receipt.invoiceView = invoiceView(view, paymentRef);
        const { name, amount } = historical(row);
        return { ...receipt, name, amount: upgradeAmount ?? amount, ...(upgradeId
          ? { upgrade: true, breakdown: billing.upgradeBreakdown?.(upgradeId) }
          : promoCode ? { breakdown: { list: amount, credit: 0, promoAmount, promoCode } } : {}) };
      }),
    ...s.referrals.statement(owner),
    attributed: !!s.get("SELECT 1 FROM opc_referrals WHERE buyer=?", owner),
  };
}
const retryablePayment = "state='review' AND kind IN ('transaction.paid','transaction.completed','transaction.updated')";
function dashboard(s, admin) {
  const rows = s.all(
    `SELECT k.revision,p.plan,p.fee,p.frozen,c.amount,c.state,r.subtotal,coalesce(u.amount,m.subtotal-m.amount) AS upgradeAmount
    FROM ai_periods p JOIN grants g ON g.id=p.grantId LEFT JOIN ai_promo_uses m ON m.payment=g.payment LEFT JOIN ai_paid_upgrades u ON u.grantId=g.id JOIN ai_contracts k ON k.orderId=g.orderId JOIN orders o ON o.id=g.orderId AND o.currency='USD' LEFT JOIN ai_commissions c ON c.payment=g.payment LEFT JOIN ai_retained r ON r.payment=g.payment`,
  );
  const total = s.get("SELECT coalesce(sum(cost),0) AS amount FROM requests WHERE state='settled'").amount;
  const holds = s.all(
    `SELECT r.owner,r.id,r.created,e.generation,e.reported,a.held,x.observed,q.attempts,q.nextAt FROM requests r JOIN allocations a ON a.owner=r.owner AND a.request=r.id LEFT JOIN ai_evidence e ON e.owner=r.owner AND e.request=r.id LEFT JOIN ai_retries q ON q.owner=r.owner AND q.request=r.id LEFT JOIN ai_cost_excess x ON x.owner=r.owner AND x.request=r.id WHERE r.state='held'`,
  );
  const historical = historicalPlans(s);
  const amount = (row) => row.upgradeAmount ?? historical(row).amount;
  const gross = rows.reduce((n, r) => n + amount(r), 0);
  const processing = rows.some((r) => r.fee === null) ? null : rows.reduce((n, r) => n + r.fee, 0);
  const referral = rows.reduce((n, r) => n + (r.amount ?? 0), 0);
  const estimate =
    processing === null || holds.length || rows.some((r) => r.frozen || r.subtotal != null)
      ? null
      : gross - processing - referral - Math.ceil((total * 1055) / 10000000);
  return {
    exposure: exposure(s, admin),
    totals: {
      gross,
      retained: rows.reduce((n, r) => n + (r.subtotal ?? amount(r)), 0),
      processing,
      referral,
      estimate,
      total,
      pending: holds.reduce((n, r) => n + r.held, 0),
    },
    holds,

    notices: s.noticePolicy(),
    controls: s.all("SELECT * FROM ai_controls"),
    accounts:
      s.all(`SELECT c.owner,c.state,c.retired,g.payment,g.start,g.end,p.plan,p.frozen,g.credits,g.spent,p.fee,p.tax,k.state provisioning,k.hash,
     (SELECT sum(a.held) FROM allocations a JOIN requests r ON a.owner=r.owner AND a.request=r.id WHERE a.grantId=g.id AND r.state='held') pending
     FROM ai_contracts c LEFT JOIN grants g ON g.orderId=c.orderId LEFT JOIN ai_periods p ON p.grantId=g.id LEFT JOIN ai_keys k ON k.grantId=g.id ORDER BY g.spent DESC LIMIT 200`),
    events: s.all(`SELECT id,kind,state,attempts,(${retryablePayment}) retryable FROM ai_events
      WHERE state<>'processed' ORDER BY retryable DESC,rowid LIMIT 100`),
    catalog: s.catalog.read(),
    models: [...new Set([...(s.availableModels?.() ?? models), ...s.catalog.read().plans.flatMap(p => p.models)])].filter(m => m !== "*"),
    policy: s.referrals.policy(),
    adjustments: s.all(
      `SELECT r.*,p.frozen,g.spent,c.amount eligibleCommission,i.amount recorded FROM ai_retained r JOIN grants g ON g.payment=r.payment JOIN ai_periods p ON p.grantId=g.id LEFT JOIN ai_commissions c ON c.payment=r.payment LEFT JOIN ai_payout_items i ON i.payment=r.payment ORDER BY p.frozen DESC,r.rowid DESC LIMIT 100`,
    ),
    payouts: s.all("SELECT * FROM ai_payouts ORDER BY recorded DESC LIMIT 100"),
    commissions: s.all("SELECT * FROM ai_commissions ORDER BY releaseAt DESC LIMIT 100"),
    history: s.all("SELECT * FROM ai_history ORDER BY id DESC LIMIT 50"),
  };
}
export async function liveAccountServer(s, raw, env, ai, { client, http } = {}) {
  const { config, payments } = await prepareLiveAccount(s, raw, env, ai, http);
  const authority = client ?? createControlPlaneClient({
    baseURL: config.accounts, referralKey: env.STARTUPBOT_REFERRAL_SERVICE_KEY,
  });
  const server = createAccount(s, config, payments, ai, authority, env.STARTUPBOT_FRIEND_REPORT_KEY);
  reconcileOnStart(server, s, config.accounts, env);
  return { server, payments, owners: config.owners };
}

export function invoiceDownloads() {
  const active = new Set();
  return async (owner, send) => {
    if (active.has(owner) || active.size >= 4) throw new Fault(429, "invoice_busy");
    active.add(owner);
    try {
      await send();
    } finally {
      active.delete(owner);
    }
  };
}

const downloadInvoice = invoiceDownloads();

export function accountServer(s, config, billing, ai, client) {
  check(s.environment === "sandbox", "staging_only");
  return createAccount(s, config, billing, ai, client);
}

function createAccount(
  s,
  config,
  billing,
  ai,
  client = createControlPlaneClient({ baseURL: config.accounts }),
  reportKey,
) {
  check(
    new URL(config.origin).protocol === "https:" &&
      new URL(config.origin).origin === config.origin,
    "staging_only",
  );
  const live = s.environment === "live";
  check(config.promotionProxy === undefined || config.promotionProxy === "127.0.0.1", "promo_proxy");
  const referrals = !live || (billing.provider === "dodo" && config.dodo?.referrals === true);
  const acceptingReferrals = () => referrals && (!live ||
    (s.referrals.policy().version > 1 && s.referrals.policy().eligiblePlans.length > 0));
  const vn = live ? null : payosBilling(s, { ...billing.payos, origin: config.origin });
  const sessions = mobileSessions(s.db);
  const approvalCookie = "__Host-startupbot-billing-approval=";
  const approvalFlags = "; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=";
  const accepting = () => !live || s.get(
    "SELECT count(*) n FROM ai_controls WHERE paused=0 AND scope IN ('checkout','inference','provision')",
  ).n === 3;
  const files = new Map([
    ["/", "index.html"],
    ["/account.js", "account.js"],
    ["/plan-picker.js", "plan-picker.js"],
    ["/billing-settings.js", "billing-settings.js"],
    ["/promotion-admin.js", "promotion-admin.js"],
    ["/dodo-checkout-ui.js", "dodo-checkout-ui.js"],
    ["/managed-terms-ui.js", "managed-terms-ui.js"],
    ["/billing-login.js", "billing-login.js"],
    ["/commission-ui.js", "commission-ui.js"],
    ["/account-lookup-ui.js", "account-lookup-ui.js"],
    ["/billing-language.js", "billing-language.js"],
    ["/payos-ui.js", "payos-ui.js"],
    ["/rate-ui.js", "rate-ui.js"],
    ["/economics.js", "economics.js"],
    ["/usage-ui.js", "usage-ui.js"],
    ["/compact-action.js", "compact-action.js"],
    ["/work-ui.js", "work-ui.js"],
    ["/memory-ui.js", "memory-ui.js"],
    ["/recurring-ui.js", "recurring-ui.js"],
    ["/workbook.js", "workbook.js"],
    ["/sheet-ui.js", "sheet-ui.js"],
    ["/sheet-worker.js", "sheet-worker.js"],
    ["/account.css", "account.css"],
    ["/checkout", "checkout.html"],
    ["/checkout.js", "checkout.js"],
  ]);
  const server = createServer(async (req, res) => {
    const json = (data, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    try {
      const identify = async (token) => {
        try {
          return await client.me(token, { requireVerifiedEmail: true,
            referral: ["/account", "/checkout", "/promotion-quote", "/referral"].includes(path) });
        } catch (error) {
          if (error.status !== 401 && error.status !== 403) throw new Fault(503, "identity_unavailable");
          throw new Fault(401, "signed_out");
        }
      };
      const verifySession = async ({ owner, token, hash }) => {
        const user = await identify(token);
        if (user.id !== owner || sessions.read(req).hash !== hash) throw new Fault(401, "signed_out");
        s.ledger.requireOpen(owner);
        check(config.owners.includes(owner) || owner === config.admin, "staging_only");
        return user;
      };
      const requestUrl = new URL(req.url, config.origin);
      const path = requestUrl.pathname;
      if (!billing.provider && req.method === "GET" && requestUrl.searchParams.has("_ptxn") && path !== "/checkout") {
        const transaction = requestUrl.searchParams.get("_ptxn");
        if (requestUrl.searchParams.getAll("_ptxn").length !== 1 || !/^txn_[a-z0-9]{26}$/.test(transaction))
          throw new Fault(400, "invalid_transaction");
        res.writeHead(303, { Location: "/checkout?_ptxn=" + transaction });
        return res.end();
      }
      if (req.method === "GET" && path === "/sheet-reader.js") {
        const script = readFileSync(createRequire(import.meta.url).resolve("xlsx/dist/xlsx.full.min.js"));
        res.setHeader("Content-Type", "text/javascript");
        return res.end(script);
      }
      let paymentView;
      if (live && path === "/checkout" && (req.method === "GET" || req.method === "HEAD")) {
        const ids = requestUrl.searchParams.getAll("_ptxn");
        if (ids.length || req.method === "HEAD") {
          if (ids.length !== 1 || !/^txn_[a-z0-9]{26}$/.test(ids[0])) throw new Fault(400, "invalid_transaction");
          const session = sessions.read(req);
          await verifySession(session);
          paymentView = digest("paddle-checkout:" + session.hash + ":" + ids[0]);
          const order = s.contract(session.owner);
          if (order?.currency !== "USD" || order.state !== "pending" || order.session !== ids[0] ||
              !order.url || order.subscription || paymentReported(s, order.session) ||
              (req.method === "HEAD" && req.headers["x-checkout-view"] !== paymentView))
            throw new Fault(403, "checkout_unavailable");
          requireTerms(s, session.owner);
          if (req.method === "HEAD") {
            res.writeHead(204);
            return res.end();
          }
        }
      }
      if (req.method === "GET" && files.has(path)) {
        const file = files.get(path);
        if (billing.provider === "dodo" && path.startsWith("/checkout")) throw new Fault(404, "not_found");
        if (path.startsWith("/checkout")) {
          if (live) {
            check(/^live_[a-zA-Z0-9]+$/.test(config.clientToken), "client_token");
          } else check(/^test_[a-zA-Z0-9]+$/.test(config.clientToken), "sandbox_token");
          res.setHeader(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' https://cdn.paddle.com; frame-src https://*.paddle.com; style-src 'self' 'unsafe-inline'; connect-src 'self' https://*.paddle.com; frame-ancestors 'none'; base-uri 'none'",
          );
        }
        let data = readFileSync(new URL(file, import.meta.url), "utf8");
        if (billing.provider === "dodo" && file === "index.html")
          data = data.replace("<body>", '<body data-merchant="dodo">').replaceAll("Paddle", live ? "Dodo Payments" : "Dodo Payments (Test)");
        res.setHeader(
          "Content-Type",
          { html: "text/html", js: "text/javascript", css: "text/css" }[file.split(".")[1]] +
            "; charset=utf-8",
        );
        if (file === "checkout.js") return res.end(data.replace("PADDLE_CLIENT_TOKEN", config.clientToken));
        if (live && file === "checkout.html") return res.end((paymentView
          ? data.replace('<html lang="vi">', '<html lang="vi" data-checkout-view="' + paymentView + '">')
          : data.replace(/<script[^>]*><\/script>/g, ""))
          .replace("Paddle Sandbox", "Paddle")
          .replace('href="/"', 'href="/?checkout=returned"')
          .replace("<!--live-checkout-->", '<div lang="en"><p>Real payment via Paddle. Review the total, taxes and renewal date before paying.</p>' +
            '<a href="/?checkout=returned">Return to your account to check payment status</a></div>')
          .replace("Thanh toán thử nghiệm. Chỉ dùng phương thức thử của Paddle.",
            "Thanh toán thật qua Paddle. Kiểm tra tổng tiền, thuế và kỳ gia hạn trước khi xác nhận."));

        if (live && file === "index.html") return res.end(data
          .replace('<html lang="vi">', '<html lang="vi" data-billing="' + (config.liveAccess === "verified" ? "verified" : "listed") + '">')
          .replace(/<!--sandbox-->[\s\S]*?<!--end-sandbox-->/g, "")
          .replace("AI · Thử nghiệm riêng", "AI · Thanh toán thật")
          .replace("Quản lý thử nghiệm", "Quản lý Startup AI Plan")
          .replace("Nhập email được mời.", config.liveAccess === "verified" ? "Nhập email của bạn." : "Nhập email được mời."));
        return res.end(data);
      }
      if (req.method === "GET" && path === "/plans") {
        if (live && config.liveAccess === "verified" && accepting()) await billing.refreshOffers();
        const catalog = s.catalog.read();
        const open = accepting() && (!live || config.liveAccess === "verified");
        const limit = live && open ? billing.newOrderLimit() : Infinity;
        const plans = catalog.plans.map((p) => visiblePlan(s, {
          ...p, available: open && p.available && p.allowance <= limit,
        }));
        const publicCheckout = live && open && plans.some((p) => p.available);
        return json({ revision: catalog.revision, publicCheckout, plans: billing.provider === "dodo" ? planChoices(plans) : plans });
      }
      if (req.method === "GET" && path === "/health") return json({ ok: true, environment: s.environment });
      if (req.method !== "POST") return json({ error: "not_found" }, 404);
      if (path === "/internal/friend-report") {
        checkReportKey(req.headers, reportKey);
        const report = referralReport(s, JSON.parse((await bytes(req)).toString("utf8")), Date.now(), reportKey);
        if ("rewards" in report) report.enrolling = !!(acceptingReferrals() && s.referrals.friends.invitationPolicy());
        return json(report);
      }
      if (path === "/webhooks/payos" && billing.payos?.api) {
        await vn.webhook(JSON.parse((await bytes(req)).toString("utf8")));
        return json({ ok: true });
      }
      if (billing.provider === "dodo" && path === "/webhooks/dodo") {
        billing.accept(await bytes(req), req.headers);
        return json({ ok: true });
      }
      if (path === "/webhooks/paddle" && !billing.provider) {
        billing.accept(await bytes(req), req.headers["paddle-signature"]);
        return json({ ok: true });
      }
      if (req.headers.origin !== config.origin || req.headers["content-type"] !== "application/json")
        throw new Fault(403, "origin");
      const body = JSON.parse((await bytes(req)).toString("utf8"));
      if (path === "/device/start") {
        const issuer = new URL(config.accounts);
        check(issuer.protocol === "https:" && issuer.origin === config.accounts, "invalid_issuer");
        let grant;
        try {
          grant = await client.startDevice(body.email);
        } catch (error) {
          // Only issuers that do not implement device approval use the old email form.
          if (error instanceof ControlPlaneError && error.status === 404) return json({ legacy: true });
          throw error;
        }
        check(validDeviceGrant(grant), "invalid_grant");
        res.setHeader("Set-Cookie", approvalCookie + grant.code + "." + grant.secret + approvalFlags + "600");
        return json({ issuer: issuer.origin, code: grant.code });
      }
      if (path === "/otp") {
        const language = body.language === "en" || body.language === "vi" ? body.language : undefined;
        await client.requestOTP(body.email, language);
        return json({ ok: true });
      }
      const device = path === "/device/poll";
      if (device || path === "/login") {
        let login;
        if (device) {
          const cookie = req.headers.cookie?.split(/;\s*/).find(value => value.startsWith(approvalCookie));
          const [code, secret] = cookie?.slice(approvalCookie.length).split(".") ?? [];
          if (!validDeviceGrant({ code, secret }) || code !== body.code) throw new Fault(410, "approval_expired");
          try {
            login = await client.pollDevice({ code, secret, email: body.email });
          } catch (error) {
            if ([400, 401, 403, 410].includes(error.status)) throw new Fault(410, "approval_expired");
            throw error;
          }
          if (!login) return json({ pending: true }, 202);
        } else login = await client.verifyOTP(body.email, body.otp);
        const { accountToken, receipt } = login;
        try {
          // pollDevice already verified the email and matched the requested account.
          // A second network lookup here could revoke a recoverable approval on timeout.
          const user = device ? login.user : await identify(accountToken);
          s.ledger.tx(() => {
            if (config.owners instanceof SandboxInvitations && user.id !== config.admin)
              config.owners.accept(user, body.email);
            check(config.owners.includes(user.id) || user.id === config.admin, "staging_only");
            s.ledger.requireOpen(user.id);
            if (!s.get("SELECT 1 FROM users WHERE id=?", user.id)) s.ledger.issue(user.id);
            if (req.headers.cookie?.includes("__Host-startupbot-mobile=")) {
              let prior;
              try {
                prior = sessions.read(req);
              } catch {}
              if (prior) sessions.revoke(res, prior.hash);
            }
            sessions.issue(res, user.id, accountToken, false, false, receipt);
            if (device) res.appendHeader("Set-Cookie", approvalCookie + approvalFlags + "0");
          });
        } catch (error) {
          if (client.signOut) await client.signOut(accountToken).catch(() => {});
          throw error;
        }
        return json({ ok: true });
      }
      const { owner, token, hash } = sessions.read(req);
      const view = digest("commercial-view:" + hash);
      if ((path !== "/account" || body.view !== undefined) && body.view !== view)
        throw new Fault(409, "view_changed");
      if (path === "/draft") delete body.view;
      if (path === "/logout") {
        sessions.revoke(res, hash);
        if (client.signOut) {
          try {
            await client.signOut(token);
          } catch {
            return json({ ok: true, issuerUnavailable: true });
          }
        }
        return json({ ok: true });
      }
      const authorize = () => {
        return verifySession({ owner, token, hash });
      };
      if (path === "/account" && live && owner !== config.admin && accepting()) {
        const prior = s.contract(owner);
        if (!prior || s.restartable(prior)) await billing.refreshOffers();
      }
      if (path === "/invoice" && billing.provider === "dodo" && billing.invoice) {
        await downloadInvoice(owner, async () => {
          await authorize();
          const row = s.all("SELECT payment FROM grants WHERE owner=?", owner)
            .find(r => r.payment?.startsWith("dodo:pay_") && invoiceView(view, r.payment) === body.invoiceView);
          if (!row) throw new Fault(404, "invoice_unavailable");
          if (res.destroyed) return;
          const pdf = await billing.invoice(owner, row.payment);
          if (res.destroyed) return;
          await authorize();
          if (res.destroyed) return;
          res.setTimeout(30000, () => res.destroy());
          res.writeHead(200, {
            "Content-Type": "application/pdf",
            "Content-Disposition": 'attachment; filename="StartupBot-invoice.pdf"',
          });
          await new Promise(resolve => {
            res.once("close", resolve);
            res.end(pdf, resolve);
          });
        });
        return;
      }
      const user = await authorize();
      if (path === "/checkout" && live && owner !== config.admin && !user.referral &&
          acceptingReferrals() && s.referrals.friends.invitationPolicy() &&
          !s.get("SELECT 1 FROM opc_referrals WHERE buyer=?", owner) &&
          !s.get("SELECT 1 FROM orders WHERE owner=? AND sku<>'mobile_trial'", owner))
        throw new Fault(503, "identity_unavailable");
      if (owner !== config.admin && user.referral)
        s.referrals.friends.sync(owner, user.referral, acceptingReferrals());
      if (path === "/account") {
        const contract = s.contract(owner);
        const managed = contract?.subscription && !s.restartable(contract);
        const details = account(s, owner, billing, view);
        const labels = referralLabels(body.referralLocale);
        const amounts = referralAmounts(labels.tag, details.commissionSummary.filter(r=>r.friend)
          .flatMap(r=>[r.amount,r.recorded,r.minimumCents]));
        return json({
          environment: s.environment,
          accepting: accepting() && (!live || !!managed || config.owners.canCheckout(owner)),
          payos: vn?.view(owner),
          ...details,
          marketing: billing.provider === "dodo" ? s.promotions.available(owner) : undefined,
          billingBusiness: billing.provider === "dodo" && contract?.subscription?.startsWith("dodo:") &&
            /^bus_[A-Za-z0-9_-]{1,124}$/.test(config.dodo?.businessId) ? config.dodo.businessId : undefined,
          view,
          email: user.email,
          admin: owner === config.admin,
          modelTerms: live && owner !== config.admin ? { revision: managedTermsRevision, accepted: acceptedTerms(s, owner) } : undefined,
          scheduling: !!ai.recurring && owner !== config.admin,

          referralLabels: {...labels, amounts},
          friendCode: owner !== config.admin && user.referral && acceptingReferrals() && s.referrals.friends.invitationPolicy()
            ? user.referral.code : undefined,
          code: acceptingReferrals() && (!live || owner !== config.admin) ? s.referrals.code(owner) : undefined,
        });
      }
      if (path === "/admin") {
        if (owner !== config.admin) throw new Fault(403, "admin_only");
        if (body.action === "commissionQueue") {
          if (!referrals) throw new Fault(403, "not_available");
          return json(s.referrals.queue(body));
        }
        if (body.action === "lookup") return json(lookupAccounts(s, body));
        if (body.action === "providerUsage") {
          const result = await ai.providerUsage(body.name);
          await authorize();
          return json(result);
        }
        if (body.action === "funding") {
          const result = await ai.funding();
          await authorize();
          return json(result);
        }
        if (body.action) {
          check(body.confirm === body.action + ":" + body.subject, "confirmation");
          const { subject, action } = body;
          if ((live && action === "payosRates") || (!referrals && ["policy", "approve", "paid"].includes(action)))
            throw new Fault(403, "not_available");
          if (["pause", "resume"].includes(action)) {
            check(
              [
                "provision",
                "checkout",
                "inference",
                ...config.owners.map((o) => "owner:" + o),
                ...(s.availableModels?.() ?? models).map((m) => "model:" + m),
                ...s.all("SELECT scope FROM ai_controls WHERE scope LIKE 'model:%'").map(r => r.scope),
              ].includes(subject),
            );
            let verifyResume;
            if (action === "resume" && subject === "checkout") {
              check(typeof billing.preflight === "function", "preflight_required");
              const lastControl = () =>
                s.get(
                  "SELECT max(id) id FROM ai_history WHERE subject=? AND action IN ('pause','resume')",
                  subject,
                ).id;
              const revision = lastControl();
              const catalogRevision = s.catalog.read().revision;
              await billing.preflight();
              await authorize();
              verifyResume = () => {
                check(lastControl() === revision, "control_changed");
                check(s.catalog.read().revision === catalogRevision, "stale_catalog");
              };
            }
            s.ledger.tx(() => {
              verifyResume?.();
              s.run(
                "INSERT INTO ai_controls VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET paused=excluded.paused",
                subject,
                +(action === "pause"),
              );
              s.audit(action, subject, owner);
            });
          } else if (action === "disable" || action === "recover") {
            const grant = s.get("SELECT id FROM grants WHERE payment=?", subject);
            check(grant);
            await ai[action](grant.id);
          } else if (action === "reconcile") {
            const r = s.get("SELECT owner,request FROM ai_evidence WHERE generation=?", subject);
            check(r);
            await ai.reconcile(r.owner, r.request);
          } else if (action === "retryPayment") {
            check(typeof subject === "string" && Number.isSafeInteger(body.attempts), "payment_review");
            s.ledger.tx(() => {
              const queued = s.run(
                billing.provider === "dodo"
                  ? "UPDATE hosted_events SET state='queued',nextAt=0 WHERE id=? AND attempts=? AND state='review'"
                  : `UPDATE ai_events SET state='retry',nextAt=0 WHERE id=? AND attempts=? AND ${retryablePayment}`,
                subject,
                body.attempts,
              );
              check(queued.changes === 1, "payment_review");
              s.audit(action, subject, { owner, attempts: body.attempts });
            });
          } else if (action === "preserve") {
            await billing.release(subject, body.evidence, owner, authorize);
          } else if (action === "rate") {
            await billing.reprice(owner, subject, body.rate, authorize);
          } else if (action === "catalog") {
            s.catalog.publish(owner, subject, body.plans, body.aiBps);
          } else if (action === "promotions" && billing.provider === "dodo") {
            s.promotions.publishFromAdmin(owner, subject, body.campaigns);
          } else if (action === "payosRates") {
            vn.publish(owner, subject, body.revision, body.prices);
          } else if (action === "notices") {
            s.publishNotices(owner, subject, body.thresholds);
          } else if (action === "policy") {
            s.referrals.publish(owner, subject, body.terms);
          } else if (action === "approve") {
            s.referrals.approve(owner, subject, body.reviewed, body.expected ?? null);
          } else if (action === "paid") {
            check(subject === body.reference);
            s.referrals.record(owner, body);
          } else throw new Fault(400, "unknown_control");
        }
        const data = dashboard(s, owner);
        if (billing.provider === "dodo") {
          data.billingProvider = billing.provider;
          data.promotions = s.promotions.read();
          data.events = s.all("SELECT id,kind,state,attempts,state='review' retryable FROM hosted_events WHERE state<>'processed' AND (kind<>'promotion' OR state='review') ORDER BY rowid LIMIT 100");
        }
        if (live) return json({ ...data, policy: referrals ? data.policy : undefined, environment: "live" });
        const payosSummary = vn.summary();
        if (payosSummary.some((row) => row.status === "paid")) data.totals.estimate = null;
        return json({ ...data, payosRates: vn.rates(), payosSummary });
      }
      check(config.owners.includes(owner), "staging_only");
      if (live && path === "/model-terms" && owner !== config.admin) {
        acceptTerms(s, owner, body);
        return json({ accepted: true, revision: managedTermsRevision });
      }
      // Leave history, cancellation, exports, sign-out and stopping jobs available.
      if (path === "/checkout" || (path === "/manage" && ["change", "upgrade"].includes(body.action)) ||
          path === "/draft" || (path === "/work" && body.operation === "step") ||
          (path === "/routine" && body.operation === "enable")) requireTerms(s, owner);
      if (live && (path === "/payos" || (path === "/referral" &&
          (!acceptingReferrals() || !config.owners.canCheckout(owner))))) throw new Fault(403, "not_available");
      if (path === "/payos") return json(await vn.checkout(owner, body, authorize));
      if (["/checkout", "/promotion-quote", "/manage", "/upgrade-quote", "/upgrade-status"].includes(path))
        check(s.contract(owner)?.currency !== "VND", "checkout_in_review");
      if (billing.provider === "dodo" && (path === "/promotion-quote" ||
          (["/checkout", "/upgrade-quote"].includes(path) && body.promo != null && body.promo !== "")))
        s.promotions.attempt(owner, promotionPeer(req, config.promotionProxy));
      if (path === "/referral") {
        check(Number.isSafeInteger(body.version), "stale_referral_policy");
        s.referrals.attribute(owner, body.code, body.version);
      } else if (path === "/budget") {
        const g = s.current(owner);
        check(
          g &&
            body.period === g.id &&
            Number.isSafeInteger(body.micros) &&
            body.micros >= 0 &&
            body.micros <= g.credits,
        );
        s.run("UPDATE ai_periods SET ceiling=? WHERE grantId=?", body.micros, g.id);
      } else if (path === "/routine" && ai.recurring) {
        return json(await ai.recurring.edit(owner, body, token, authorize));
      } else if (path === "/work") {
        if (body.kind === "chat" && body.operation === "step" && body.stream === true) {
          const guard = async () => {
            await authorize();
            check(!res.destroyed, "signed_out");
          };
          return await streamWork(res, async (delta) => {
            let pending = "",
              last = -Infinity;
            const result = await ai.work(owner, body, guard, async (text) => {
              if (res.destroyed) return;
              pending += text;
              if (performance.now() - last < 250) return;
              await guard();
              check(s.active(owner).id === body.period, "signed_out");
              delta(pending);
              pending = "";
              last = performance.now();
            });
            if (pending) delta(pending);
            return result;
          });
        }
        return json(await ai.work(owner, body, authorize));
      } else if (path === "/draft") {
        requireDraft(body, false, ai.supportsDraftRevisions);
        const result = await ai.draft(owner, body, authorize);
        await authorize();
        return json(result);
      } else if (path === "/checkout-status" && billing.provider === "dodo") {
        const pending = s.contract(owner);
        check(body.checkoutView && body.checkoutView === checkoutView(pending), "subscription_changed");
        await billing.checkPending(pending, authorize);
        return json({ pending: true });
      } else if (path === "/cancel-checkout") {
        await billing.cancelCheckout(owner, body.checkoutView, authorize);
      } else if (path === "/promotion-quote" && billing.provider === "dodo") {
        check(body.checkoutGeneration === checkoutGeneration(s, owner), "subscription_changed");
        return json(billing.checkoutQuote(owner, body));
      } else if (path === "/checkout") {
        const verifySelection = () => {
          check(body.checkoutGeneration === checkoutGeneration(s, owner), "subscription_changed");
          const c = s.contract(owner);
          const stamp = checkoutView(c);
          if (body.checkoutView !== undefined) check(body.checkoutView === stamp, "subscription_changed");
          else if (stamp) check(c.sku === body.plan && c.revision === (body.revision ?? 1), "subscription_changed");
        };
        verifySelection();
        const confirm = async () => {
          const current = await authorize();
          verifySelection();
          return current;
        };
        const promotion = body.promo !== undefined || body.promoAmount !== undefined
          ? { promo: body.promo, promoAmount: body.promoAmount, allowancePercent: body.allowancePercent } : undefined;
        check(!promotion || billing.provider === "dodo", "promo_unavailable");
        return json({ url: await billing.checkout(owner, user.email, body.plan, confirm, body.revision, promotion) });
      } else if (path === "/manage" || (billing.provider === "dodo" &&
          ["/upgrade-quote", "/upgrade-status", "/cancellation-status"].includes(path))) {
        const status = path.endsWith("-status");
        const quote = path === "/upgrade-quote";
        const verifySelection = () => {
          if (path === "/manage" && body.action === "portal") return;
          const c = s.contract(owner);
          const stamp = subscriptionView(c, s.current(owner), billing.provider);
          check(stamp && body.subscriptionView === stamp, "subscription_changed");
          if (status) return;
          if (quote || body.action === "upgrade" || body.action === "change" || body.action === "keep" ||
              (billing.provider === "dodo" && body.action === "cancel")) {
            const plan = s.catalog.read(c.revision).plans.find((p) => p.id === body.plan);
            check(plan && plan.amount === body.amount, "subscription_changed");
          }
        };
        verifySelection();
        const confirm = async () => {
          await authorize();
          verifySelection();
        };
        if (quote) return json(await billing.upgradeQuote(owner, body.plan, confirm, body.revision, body.promo));
        if (path === "/upgrade-status") return json({ pending: await billing.checkUpgrade(owner, confirm) });
        if (status) return json({ pending: await billing.checkCancellation(owner, confirm) });
        return json({ url: await billing.manage(owner, body.action, body.plan, confirm, body.revision, { quote: body.quote, total: body.total }) });
      } else throw new Fault(404, "not_found");
      return json({ ok: true });
    } catch (error) {
      if (error instanceof ControlPlaneError) {
        if (error.status === 429 || error.code === "rate_limited") return json({ error: "otp_limited" }, 429);
        if (error.code === "invalid_email") return json({ error: "invalid_email" }, 400);
        if (["invalid_otp", "otp_expired"].includes(error.code)) return json({ error: "invalid_otp" }, 400);
        return json({ error: "identity_unavailable" }, 503);
      }
      if (error instanceof Fault) return json({ error: error.message }, error.status);
      return json(
        { error: error instanceof SyntaxError ? "invalid_data" : "check_status_before_retry" },
        error instanceof SyntaxError ? 400 : 503,
      );
    }
  });
  return server;
}
