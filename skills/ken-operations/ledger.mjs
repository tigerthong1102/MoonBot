// Stdio MCP for one owner-approved *export*, never an accounting application's live files.
// Scope is operator configuration. The model supplies no SQL, paths, filters or credentials.
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, normalize } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { reviewCash } from "./cash-review.mjs";

const [file, entity, branch, period, currency, expiry, age, ...extra] = process.argv.slice(2);
const review = extra.length === 1 && extra[0] === "--review-cash";
const tool = {
  name: "reconcile_ledger",
  description: "Compare one approved monthly export with its independent control. read_completed confirms this scoped read only. Forward the reconciliation verbatim. Amounts use signed currency minor units. Hold on approval_expired. Payment and revenue unverified. No posting." +
    (review ? " Includes a conditional cash review. Relay the exact winner and alternative for each timing. Use delayed when receipts are uncertain. Do not invent comparisons. No authority to spend." : ""),
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
function required(value) {
  if (!value) throw Error("Unavailable");
}
function expired() {
  return { status: "approval_expired", evidence: "none", action: "hold", retryable: false,
    paymentVerified: false, revenueVerified: false,
    execution: { tool: tool.name, attempted: true, resultReleased: false },
    message: "Unverified export. The specialist called reconcile_ledger. Approval expired. No figures released. Hold until the owner renews consent." };
}
function report() {
  const now = Date.now();
  required((extra.length === 0 || review) && [entity, branch].every(x => typeof x === "string" && /^[A-Za-z0-9_-]{1,48}$/.test(x)));
  required(/^\d{4}-(0[1-9]|1[0-2])$/.test(period) && /^[A-Z]{3}$/.test(currency));
  required(/^\d{13}$/.test(expiry) && /^[1-9]\d{0,2}$/.test(age) && Number(age) <= 168);
  if (now >= Number(expiry)) return expired();
  required(isAbsolute(file) && !/^[\\/]{2}/.test(file) && /\.sqlite$/i.test(file) && realpathSync(file) === normalize(file));
  const info = lstatSync(file);
  required(info.isFile() && info.size > 0 && info.size <= 64 * 1024 * 1024);
  required(!["-wal", "-shm", "-journal"].some(suffix => existsSync(file + suffix)));
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
    const tables = db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name IN ('ken_entries','ken_control')").all();
    required(tables.length === 2);
    for (const { name } of tables) {
      const columns = db.prepare("SELECT name, type, hidden FROM pragma_table_xinfo(?)").all(name);
      const expected = name === "ken_entries"
        ? { entry_id: "TEXT", amount_minor: "INTEGER" }
        : { observed_ms: "INTEGER", expected_count: "INTEGER", expected_net: "INTEGER", ...(review ? { cash_plan: "TEXT" } : {}) };
      for (const [field, type] of Object.entries({ entity: "TEXT", branch: "TEXT", period: "TEXT", currency: "TEXT", ...expected })) {
        required(columns.some(c => c.name === field && c.type.toUpperCase() === type && c.hidden === 0));
      }
    }
    const scope = [entity, branch, period, currency];
    const controls = db.prepare(`SELECT observed_ms, expected_count, expected_net${review ? ", cash_plan" : ""}
      FROM ken_control WHERE entity COLLATE BINARY = ? AND branch COLLATE BINARY = ?
        AND period COLLATE BINARY = ? AND currency COLLATE BINARY = ? LIMIT 2`).all(...scope);
    required(controls.length === 1);
    const { observed_ms: observed, expected_count: count, expected_net: net } = controls[0];
    required([observed, count, net].every(Number.isSafeInteger) && count >= 0 &&
      observed <= now && now - observed <= Number(age) * 3600000);
    const row = db.prepare(`SELECT count(*) AS n, count(DISTINCT entry_id COLLATE BINARY) AS unique_n,
      count(CASE WHEN typeof(amount_minor)='integer' AND typeof(entry_id)='text' AND length(trim(entry_id))>0 THEN 1 END) AS valid_n,
      coalesce(sum(amount_minor), 0) AS actual
      FROM ken_entries WHERE entity COLLATE BINARY = ? AND branch COLLATE BINARY = ?
        AND period COLLATE BINARY = ? AND currency COLLATE BINARY = ?`).get(...scope);
    required(row.n === row.unique_n && row.n === row.valid_n && Number.isSafeInteger(row.actual) &&
      Number.isSafeInteger(row.actual - net));
    const variance = row.actual - net;
    const cashReview = review ? reviewCash(controls[0].cash_plan, {
      variance, complete: row.n > 0 && row.n === count, observed, oldest: now - Number(age) * 3600000,
    }) : undefined;
    const readAt = Date.now();
    if (readAt >= Number(expiry)) return expired();
    required(readAt >= observed && readAt - observed <= Number(age) * 3600000);
    if (cashReview?.asOf) required(readAt - Date.parse(cashReview.asOf) <= Number(age) * 3600000);
    return { cashReview, evidence: "ledger_export", entity, branch, period, currency,
      reconciliation: `${currency} minor units: ledger ${row.actual} - control (${net}) = variance ${variance}`,
      netMinor: row.actual, expectedMinor: net, varianceMinor: variance,
      entries: row.n, expectedEntries: count,
      status: row.n !== count || variance !== 0 ? "mismatch" : row.n === 0 ? "empty" : "matched",
      paymentVerified: false, revenueVerified: false,
      access: "read_completed", freshness: "within_limit", observedAt: new Date(observed).toISOString(),
      execution: { tool: tool.name, completedAt: new Date(readAt).toISOString(), scope: "this read only",
        result: "The calling bot successfully read this approved export through reconcile_ledger. Any prior selection status applies only to preflight." } };
  } finally {
    db.close();
  }
}

function respond({ id, method, params }) {
  const result = value => ({ id, result: value });
  if (method === "initialize") return result({ protocolVersion: "2025-06-18", capabilities: { tools: {} },
    serverInfo: { name: "ken-ledger", version: "1.0.0" } });
  if (method === "ping") return result({});
  if (method === "tools/list") return result({ tools: [tool] });
  if (method !== "tools/call") return { id, error: { code: -32601, message: "Unknown method" } };
  const args = params?.arguments ?? {};
  if (params?.name !== tool.name || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length)
    return { id, error: { code: -32602, message: "Only reconcile_ledger with no arguments is supported" } };
  try {
    return result({ content: [{ type: "text", text: JSON.stringify(report()) }] });
  } catch {
    return result({ isError: true, content: [{ type: "text", text: "Unverified export. Check approval, freshness, scope, control, plan and duplicate entries. Hold the decision." }] });
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  let frame;
  try { frame = JSON.parse(line); } catch { continue; }
  if (frame?.id == null || frame.jsonrpc !== "2.0") continue;
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...respond(frame) }) + "\n");
}
