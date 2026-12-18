import { backgroundApproved } from "./batch-rates.mjs";
import { geminiBatch, grokBatch } from "./batch-inline.mjs";
const openai = "https://api.openai.com/v1";
const anthropic = "https://api.anthropic.com/v1/messages/batches";
const fileLifetime = 3 * 86400;
const validId = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
function requireValue(ok) {
  if (!ok) throw Error("Unexpected batch response");
}

async function bounded(response) {
  requireValue(response.ok && response.body);
  const pieces = [];
  let bytes = 0;
  for await (const data of response.body) {
    bytes += data.byteLength;
    requireValue(bytes <= 2_000_000);
    pieces.push(data);
  }
  return Buffer.concat(pieces).toString("utf8");
}

function output(provider, row) {
  const message = provider === "openai" ? row.response?.body : row.result?.message;
  const valid = provider === "openai"
    ? row.response?.status_code === 200 && message?.status === "completed" && !message.error
    : row.result?.type === "succeeded" && message?.stop_reason === "end_turn";
  if (!valid) return { state: "incomplete" };
  const parts = provider === "openai"
    ? message.output.filter(item => item.type !== "reasoning") : message.content;
  if (!parts.length || !parts.every(item => provider === "openai"
    ? item.type === "message" && item.role === "assistant" && item.content?.length &&
      item.content.every(c => c.type === "output_text" && typeof c.text === "string")
    : item.type === "text" && typeof item.text === "string")) return { state: "incomplete" };
  const text = parts.map(item => item.text ?? item.content.map(c => c.text).join("")).join("\n");
  if (!text.trim() || Buffer.byteLength(text) > 32000) return { state: "incomplete" };
  const metrics = message.usage;
  const usage = Number.isSafeInteger(metrics?.input_tokens) && Number.isSafeInteger(metrics.output_tokens) &&
    metrics.input_tokens >= 0 && metrics.output_tokens >= 0
    ? { input: metrics.input_tokens, output: metrics.output_tokens, cached: metrics.input_tokens_details?.cached_tokens ?? 0 }
    : undefined;
  return { state: "completed", model: message.model, text, usage };
}

export function batchProvider(config, send = fetch) {
  const { provider, model, key, maxOutput } = config;
  const open = provider === "openai";
  const files = open ? openai : provider === "qwen-sg" ? "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
    : provider === "qwen-cn" ? "https://dashscope.aliyuncs.com/compatible-mode/v1" : null;
  const inline = provider === "gemini" ? geminiBatch : provider === "grok" ? grokBatch : null;
  requireValue((files || inline || provider === "anthropic") && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,126}$/.test(model));
  const remote = inline?.(model, maxOutput, request, validId, requireValue);
  const base = files ? files + "/batches" : anthropic;

  async function request(url, body, lines = false) {
    const headers = provider === "anthropic" ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
      : provider === "gemini" ? { "x-goog-api-key": key } : { Authorization: "Bearer " + key };
    const form = body instanceof FormData;
    if (body && !form) headers["content-type"] = "application/json";
    const response = await send(url, {
      headers, method: body ? "POST" : "GET", body: form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(12000), redirect: "error",
    });
    if (lines === "empty" && response.ok && !response.body) return;
    const result = await bounded(response);
    if (lines === "empty" && !result.trim()) return;
    if (lines === "empty") { requireValue(!JSON.parse(result).error); return; }
    return lines ? result.trim().split(/\r?\n/).map(line => JSON.parse(line)) : JSON.parse(result);
  }

  async function submit(items, windowHours = 24) {
    if (windowHours !== 24) {
      requireValue(backgroundApproved(config) && items.length === 1 && [2, 8].includes(windowHours));
      const response = await request(openai + "/responses", {
        model, input: items[0].text, max_output_tokens: maxOutput, background: true, store: true,
        service_tier: "default", background_options: { completion_window: windowHours + "h" },
      });
      requireValue(validId(response.id));
      return response.id;
    }
    let batch;
    if (remote) return remote.submit(items);
    if (files) {
      const endpoint = open ? "/v1/responses" : "/v1/chat/completions";
      const lines = items.map(({ id, text }) => JSON.stringify({
        custom_id: id, method: "POST", url: endpoint,
        body: open ? { model, input: text, store: false, max_output_tokens: maxOutput }
          : { model, messages: [{ role: "user", content: text }], max_tokens: maxOutput },
      }));
      const data = new FormData();
      data.set("purpose", "batch");
      if (open) {
        data.set("expires_after[anchor]", "created_at");
        data.set("expires_after[seconds]", String(fileLifetime));
      }
      data.set("file", new Blob([lines.join("\n") + "\n"], { type: "application/jsonl" }), "work.jsonl");
      const file = await request(files + "/files", data);
      requireValue(validId(file.id));
      batch = await request(base, {
        input_file_id: file.id, endpoint, completion_window: "24h",
        ...(open ? { output_expires_after: { anchor: "created_at", seconds: fileLifetime } } : {}),
      });
      requireValue((batch.input_file_id === file.id || (!open && !batch.input_file_id)) &&
        (batch.endpoint === endpoint || (!open && !batch.endpoint)));
    } else {
      batch = await request(base, { requests: items.map(({ id, text }) => ({
        custom_id: id, params: { model, max_tokens: maxOutput, messages: [{ role: "user", content: text }] },
      })) });
    }
    requireValue(validId(batch.id));
    return batch.id;
  }

  async function fileOrClaude(id) {
    const batch = await request(base + "/" + id);
    requireValue(batch.id === id);
    const state = files ? batch.status : batch.processing_status;
    if (["failed", "expired", "cancelled"].includes(state)) return { state };
    if (["validating", "in_progress", "finalizing", "cancelling", "canceling"].includes(state))
      return { state: "pending" };
    requireValue(files ? state === "completed" : state === "ended");
    if (files && (!batch.output_file_id || batch.error_file_id || batch.request_counts?.failed)) return { state: "incomplete" };
    if (files) requireValue(validId(batch.output_file_id));
    const rows = await request(files ? files + "/files/" + batch.output_file_id + "/content"
      : base + "/" + id + "/results", undefined, true);
    return rows.map(row => {
      if (!files || open) return { id: row.custom_id, ...output(provider,row) };
      const choice = row.response?.body?.choices?.[0];
      return { id: row.custom_id, model: row.response?.body?.model,
        text: !row.error && row.response?.status_code === 200 && choice?.finish_reason === "stop"
          ? choice.message?.content : undefined };
    });
  }

  async function read(id, expected, windowHours = 24) {
    requireValue(validId(id));
    let rows;
    if (windowHours === 24) {
      rows = remote ? await remote.read(id) : await fileOrClaude(id);
    } else {
      requireValue(open && expected.length === 1 && [2, 8].includes(windowHours));
      const body = await request(openai + "/responses/" + id);
      requireValue(body.id === id);
      if (["queued", "in_progress"].includes(body.status)) return { state: "pending" };
      if (["failed", "cancelled", "incomplete"].includes(body.status)) return { state: body.status };
      rows = [{ id: expected[0], ...output(provider, { response: { status_code: 200, body } }) }];
    }
    if (!Array.isArray(rows)) return rows;
    const found = new Map();
    for (const row of rows) {
      requireValue(expected.includes(row.id) && !found.has(row.id));
      const parsed = typeof row.text === "string" && row.text.trim() && Buffer.byteLength(row.text) <= 32000
        ? { state:"completed", model:row.model, text:row.text, usage:row.usage } : { state:"incomplete" };
      if (parsed.state === "completed") {
        const suffix = typeof parsed.model === "string" && parsed.model.startsWith(model) ? parsed.model.slice(model.length) : null;
        requireValue(suffix === "" || /^-\d{4}-?\d{2}-?\d{2}$/.test(suffix));
      }
      found.set(row.id, parsed);
    }
    const results = expected.map(key => found.get(key) ?? { state: "incomplete" });
    return { state: results.every(r => r.state === "completed") ? "completed" : "incomplete", results };
  }

  return { submit, read };
}
