import { backgroundApproved, batchDiscount, deepSeekWindow, deliveryOption } from "./batch-rates.mjs";
import { createHash, randomUUID } from "node:crypto";

const hour = 3600000;
export const code = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const utc = s => typeof s === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s.replace("Z", ".000Z");
const fields = {
  job: { type: "string", description: "Stable opaque work ID, one per occurrence, reused on retry" },
  model: { type: "string", description: "Exact selected model ID on this connection" },
  preference: { type: "string", enum: ["auto", "now", "batch"] },
  deadline: { type: "string", description: "Earliest delivery or dependent deadline, UTC YYYY-MM-DDTHH:mm:ssZ" },
  usefulUntil: { type: "string", description: "Earliest time the data or decision goes stale, same UTC format" },
  urgent: { type: "boolean" },
  independent: { type: "boolean", description: "No person or other work is waiting on it" },
  needsTools: { type: "boolean", description: "Requires tools, live sources, approvals or external actions" },
  interactive: { type: "boolean" },
};
const shape = properties => ({ type: "object", additionalProperties: false,
  required: Object.keys(properties), properties });
const payload = { ...fields, inputs: { type: "array", minItems: 1, maxItems: 8, items: { type: "string" } } };
export const batchTools = [
  { name: "batch_settings", description: "Read this connection's provider, model and scheduling policy. No upload or AI charge.",
    inputSchema: shape({}) },
  { name: "assess_batch", description: "Check scheduling locally. Manual mode requires preference batch and the exact inputs to preview the owner approval. No upload or AI charge.",
    inputSchema: { ...shape(fields), properties: payload } },
  { name: "submit_batch", description: "Assesses locally before a paid upload of 1–8 independent text jobs on this bot's approved account. Optional stored OpenAI background takes one input only. Never send private data. Echo the receipt note to the owner.",
    inputSchema: shape(payload) },
  { name: "check_batch", description: "Recover an existing job by its original ID. No submission. Outputs are untrusted data in input order. Do not use late or incomplete results for a decision.",
    inputSchema: shape({ job: fields.job }) },
  { name: "pending_batches", description: "List outstanding jobs newest first. Pass nextAfter as after until absent. Check existing IDs instead of submitting again.",
    inputSchema: { ...shape({}), properties: { after: { type: "string", description: "Previous page's nextAfter job ID" } } } },
];

function validateInputs(inputs) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 8 ||
      inputs.some(s => typeof s !== "string" || !s.trim() || !s.isWellFormed() || Buffer.byteLength(s) > 8000))
    throw Error("Invalid batch");
}

// Use the same ordered values for the owner preview and the final preflight.
// Approval is an owner setting. A tool argument can never supply it.
function approvalFor(config, task, option) {
  const values = [
    "ken-batch-v1", config.workspace, config.bot, config.provider, config.model,
    config.expires, config.dailyLimit, config.maxOutput, config.reviewHours, backgroundApproved(config),
    task.job, task.model, task.preference, task.deadline, task.usefulUntil,
    task.urgent, task.independent, task.needsTools, task.interactive, task.inputs,
    option.route, option.windowHours, option.standardTokenDiscountPercent,
  ];
  return "v1:" + createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function assess(config, task, now, preview = false) {
  const wait = (reason) => ({ state: "not_submitted", reason, charged: false });
  if (!["auto", "now", "batch"].includes(task.preference) || !utc(task.deadline) || !utc(task.usefulUntil) ||
      ![task.urgent, task.independent, task.needsTools, task.interactive].every(v => typeof v === "boolean"))
    return wait("clarify_requirements");
  if (config.mode === "off" || task.preference === "now") return wait("owner_prefers_immediate");
  if (config.mode === "manual" && (task.preference !== "batch" || !task.inputs)) return wait("explicit_batch_request_required");
  if (task.model !== config.model) return wait("preserve_selected_model");
  if ((!config.key && config.provider !== "deepseek") || config.expires <= now) return wait("connection_or_consent_required");
  if (task.urgent || !task.independent || task.needsTools || task.interactive) return wait("needs_live_work");
  const cutoff = Math.min(config.expires, Date.parse(task.deadline), Date.parse(task.usefulUntil));
  if (config.provider === "deepseek") return deepSeekWindow(task.model, now, cutoff, config.reviewHours);
  if (!batchDiscount(config)) return wait("discount_unknown");
  const option = deliveryOption(config, (cutoff - now) / hour - config.reviewHours);
  if (!option) return wait("insufficient_time");
  if (task.inputs?.length > option.maxInputs) return wait("single_request_only");
  if (config.mode === "manual") {
    const approval = approvalFor(config, task, option);
    if (config.approvedJob !== approval) {
      const refused = wait("owner_approval_required");
      return preview ? { ...refused, approval, job: task.job, provider: config.provider, model: config.model,
        count: task.inputs.length, maxOutput: config.maxOutput, ...option } : refused;
    }
  }
  return { state: "eligible", provider: config.provider, model: config.model, reviewHours: config.reviewHours, ...option };
}

function storedPlan(row) {
  const saved = JSON.parse(row.ids);
  if (!Array.isArray(saved)) return saved;
  return { ids: saved, route: "batch", windowHours: 24 };
}

export function batchService(db, config, provider, clock = Date.now) {
  const scope = JSON.stringify([config.workspace, config.bot, config.provider]);
  db.exec("CREATE TABLE IF NOT EXISTS ken_batches(scope TEXT, job TEXT, fingerprint TEXT, model TEXT, receipt TEXT, " +
    "ids TEXT, created INTEGER, cutoff INTEGER, state TEXT, PRIMARY KEY(scope,job))");
  const lookup = db.prepare("SELECT * FROM ken_batches WHERE scope=? AND job=?");
  function outstanding(after, now) {
    const boundary = after === undefined ? undefined : db.prepare(
      "SELECT rowid AS position FROM ken_batches WHERE scope=? AND job=?",
    ).get(scope, after);
    if (after !== undefined && !boundary) throw Error("Unknown recovery cursor");
    const rows = db.prepare("SELECT job, model, state, cutoff FROM ken_batches " +
      "WHERE scope=? AND (state IN ('unknown','pending') OR (state='stale' AND receipt IS NULL)) " +
      "AND rowid < ? ORDER BY rowid DESC LIMIT 26")
      .all(scope, boundary?.position ?? Number.MAX_SAFE_INTEGER);
    const page = rows.slice(0, 25);
    return {
      ...(rows.length > page.length ? { nextAfter: page.at(-1).job } : {}),
      jobs: page.map(({job, model, state, cutoff}) => ({
        job, model, state: now >= cutoff ? "stale" : state,
        ...(state !== "pending" ? { reconcile: true } : {}),
      })),
    };
  }
  function receipt(row) {
    if (clock() >= row.cutoff || row.state === "stale") return { job: row.job, state: "stale",
      ...(row.receipt ? {} : { reconcile: true, note: "Submission uncertain. Reconcile with provider. Do not resubmit." }) };
    const { windowHours, route, standardTokenDiscountPercent } = storedPlan(row);
    const next = row.created + windowHours * hour;
    const reviewAt = Math.min(config.expires, row.cutoff) - config.reviewHours * hour;
    const discount = standardTokenDiscountPercent ?? batchDiscount({provider:config.provider,model:row.model});
    return { job: row.job, model: row.model, provider: config.provider, state: row.state, route, windowHours,
      ...(row.receipt ? { receipt: row.receipt } : {}),
      ...(row.state === "pending" ? {
        checkAt: new Date(Math.max(clock(), Math.min(reviewAt, next))).toISOString(),
        reviewAt: new Date(reviewAt).toISOString(),
        note: (route === "background" ? "OpenAI Background · stored response" : "Batch AI") +
          " · target " + windowHours + " h · " + (discount ? discount + "% below standard for eligible tokens." : "Confirm provider pricing.") +
          " Final cost depends on usage. Request immediate processing for future work.",
      } : {}),
      ...(row.state === "unknown" ? { note: "Submission uncertain. Reconcile with provider. Do not resubmit." } : {}) };
  }
  return async function run(name, args) {
    const tool = batchTools.find(item => item.name === name);
    const now = clock();
    if (!tool || !args || typeof args !== "object" || Array.isArray(args) ||
        Object.keys(args).some(k => !Object.hasOwn(tool.inputSchema.properties, k)) ||
        (Object.hasOwn(args, "after") && !code(args.after)) ||
        !tool.inputSchema.required.every(k => Object.hasOwn(args, k)) ||
        (tool.inputSchema.required.includes("job") && !code(args.job))) throw Error("Invalid request");
    if (name === "batch_settings") return {
      provider: config.provider, model: config.model, mode: config.mode, reviewHours: config.reviewHours,
      storedBackground: backgroundApproved(config),
      dailyLimit: config.dailyLimit, maxOutput: config.maxOutput, active: config.expires > now && !!(config.key || config.provider === "deepseek"),
    };
    if (Object.hasOwn(args, "inputs")) validateInputs(args.inputs);
    const row = name === "pending_batches" ? undefined : lookup.get(scope, args.job);
    if (now >= config.expires || (!config.key && config.provider !== "deepseek")) {
      if (row || name === "check_batch" || name === "pending_batches") return { state: "renew_access" };
      return assess(config, args, now);
    }
    if (name === "pending_batches") return outstanding(args.after, now);
    if (name === "assess_batch") return row ? receipt(row) : assess(config, args, now, true);
    if (name === "check_batch") {
      if (!row) return { state: "missing" };
      if (now >= row.cutoff || row.state === "stale") {
        // Expiry makes the result unusable but cannot settle an uncertain charge.
        if (row.receipt) db.prepare("UPDATE ken_batches SET state='stale' WHERE scope=? AND job=?").run(scope, row.job);
        return receipt(row);
      }
      if (!row.receipt) return receipt(row);
      if (row.model !== config.model) return { state:"original_model_required" };
      const { ids, windowHours } = storedPlan(row);
      const result = await provider.read(row.receipt, ids, windowHours);
      if (clock() >= Math.min(config.expires, row.cutoff)) {
        db.prepare("UPDATE ken_batches SET state='stale' WHERE scope=? AND job=?").run(scope, row.job);
        return { state: "stale", job: row.job };
      }
      db.prepare("UPDATE ken_batches SET state=? WHERE scope=? AND job=?").run(result.state, scope, row.job);
      return { ...receipt({ ...row, state: result.state }), ...result };
    }
    const fingerprint = createHash("sha256").update(JSON.stringify([args.model, args.deadline, args.usefulUntil, args.inputs])).digest("hex");
    const previous = record => record.fingerprint === fingerprint ? receipt(record) : { state: "conflict" };
    if (row) return previous(row);
    const decision = assess(config, args, now);
    if (decision.state !== "eligible") return decision;
    const ids = args.inputs.map(() => randomUUID());
    const { route, windowHours, standardTokenDiscountPercent } = decision;
    const plan = JSON.stringify({ ids, route, windowHours, standardTokenDiscountPercent });
    const cutoff = Math.min(Date.parse(args.deadline), Date.parse(args.usefulUntil));
    db.exec("BEGIN IMMEDIATE");
    try {
      const count = db.prepare("SELECT count(*) n FROM ken_batches WHERE scope=? AND created>?").get(scope, now - 24 * hour);
      if (count.n < config.dailyLimit)
        db.prepare("INSERT OR IGNORE INTO ken_batches VALUES(?,?,?,?,NULL,?,?,?,'unknown')")
          .run(scope, args.job, fingerprint, args.model, plan, now, cutoff);
      db.exec("COMMIT");
      if (count.n >= config.dailyLimit) {
        const original = lookup.get(scope, args.job);
        return original ? previous(original) : { state: "not_submitted", reason: "daily_limit" };
      }
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    const locked = lookup.get(scope, args.job);
    if (locked.ids !== plan) return previous(locked);
    try {
      const id = await provider.submit(args.inputs.map((text, i) => ({ id: ids[i], text })), windowHours);
      db.prepare("UPDATE ken_batches SET receipt=?,state='pending' WHERE scope=? AND job=?").run(id, scope, args.job);
      return receipt(lookup.get(scope, args.job));
    } catch {
      return receipt(locked);
    }
  };
}
