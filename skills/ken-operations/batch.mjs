import { providers } from "./batch-rates.mjs";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { isAbsolute, dirname } from "node:path";
import { existsSync, lstatSync, realpathSync, writeFileSync } from "node:fs";
import { batchProvider } from "./batch-provider.mjs";
import { batchService, batchTools, code } from "./batch-policy.mjs";

function connect(args) {
  const [file, workspace, bot, provider, model, mode, expiry, daily, output, buffer] = args;
  const expires = Number(expiry), dailyLimit = Number(daily), maxOutput = Number(output), reviewHours = Number(buffer);
  if (args.length !== 10 || !isAbsolute(file) || !file.endsWith(".sqlite") ||
      realpathSync(dirname(file)) !== dirname(file) || !code(workspace) || !code(bot) ||
      !providers.includes(provider) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,126}$/.test(model) ||
      !["auto", "manual", "off"].includes(mode) || !Number.isSafeInteger(expires) || expires < 1 ||
      !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 100 ||
      !Number.isInteger(maxOutput) || maxOutput < 256 || maxOutput > 16384 ||
      !Number.isInteger(reviewHours) || reviewHours < 1 || reviewHours > 168)
    throw Error("Check the owner-approved Batch configuration");
  if (!existsSync(file)) writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || (process.platform !== "win32" && (info.mode & 0o077)))
    throw Error("Use a private batch journal");
  const key = process.env.KEN_BATCH_API_KEY?.trim();
  const approvedJob = mode === "manual" ? process.env.KEN_BATCH_APPROVED_JOB : undefined;
  const storedBackground = process.env.KEN_BATCH_OPENAI_BACKGROUND === "allow-stored";
  const config = { storedBackground, workspace, bot, provider, model, mode, expires, dailyLimit, maxOutput, reviewHours, key, approvedJob };
  const db = new DatabaseSync(file, { timeout: 2000 });
  return { db, run: batchService(db, config, provider === "deepseek" ? null : batchProvider(config)) };
}

let connection;
async function handle({ id, method, params }) {
  const result = value => ({ id, result: value });
  if (method === "initialize") return result({ protocolVersion: "2025-06-18", capabilities: { tools: {} },
    serverInfo: { name: "ken-batch", version: "1.0.0" } });
  if (method === "ping") return result({});
  if (method === "tools/list") return result({ tools: batchTools });
  if (method !== "tools/call") return { id, error: { code: -32601, message: "Unknown method" } };
  try {
    connection ??= connect(process.argv.slice(2));
    const data = await connection.run(params.name, params.arguments ?? {});
    return result({ content: [{ type: "text", text: JSON.stringify(data) }] });
  } catch {
    return result({ isError: true, content: [{ type: "text",
      text: "Batch status unverified. Check the configured bot, access and original job. Never repeat a paid request on error." }] });
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  let frame;
  try { frame = JSON.parse(line); } catch { continue; }
  if (frame?.id == null || frame.jsonrpc !== "2.0") continue;
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...await handle(frame) }) + "\n");
}
connection?.db.close();
