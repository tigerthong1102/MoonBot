import { createAiTwinPreview } from "../../server/ai-twin-preview.ts";
import type { AiTwinLesson, AiTwinProfile } from "../../shared/ai-twin.ts";
import type { MemoryCase, Prediction } from "./score.ts";

async function readResponse(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("missing provider response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 100_000) throw new Error("provider response too large");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function evaluateRecall(cases: readonly MemoryCase[], generateText: (prompt: string, signal: AbortSignal) => Promise<string>, createPreview = createAiTwinPreview): Promise<Prediction[]> {
  const twin: AiTwinProfile = { id: "fixture-twin", name: "Synthetic fixture", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 };
  const instance = { driverKind: "openai-compat", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  const recall = createPreview({ selection: () => ({ instanceId: "fixture", model: "fixture" }),
    jobs: { twinPreview: () => ({ name: "Fixture", instance, generateText: (prompt, options) => generateText(prompt, options!.signal!) }) } });
  const key = recall.provider(twin.id)?.key;
  if (!key) throw new Error("fixture provider unavailable");
  const predictions: Prediction[] = [];
  for (const item of cases) {
    const lesson: AiTwinLesson = { id: item.id, question: item.saved, answer: "Synthetic answer not sent to provider.", source: "owner", allowProvider: true, updatedAt: 0 };
    try {
      const match = await recall.recall(twin, item.query, [lesson], key, new AbortController().signal);
      predictions.push({ id: item.id, result: match ? "match" : "none" });
    } catch { predictions.push({ id: item.id, result: "error" }); }
  }
  return predictions;
}

export function openAiWriter(key: string, model: string, maximumCalls: number, send: typeof fetch = fetch) {
  let calls = 0, input = 0, output = 0, stopped = false, stopStatus: number | undefined, usageIncomplete = false;
  return {
    stats: () => ({ calls, inputTokens: input, outputTokens: output, usageIncomplete, stopped, ...(stopStatus && { stopStatus }) }),
    async generateText(prompt: string, signal: AbortSignal) {
      if (stopped || calls >= maximumCalls || prompt.length > 12_000) throw new Error("evaluation limit reached");
      calls++;
      let response: Response;
      try { response = await send("https://api.openai.com/v1/chat/completions", {
        method: "POST", redirect: "error", signal,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], stream: false,
          reasoning_effort: model === "gpt-6.2-astra" ? "low" : "none", max_completion_tokens: model === "gpt-6.2-astra" ? 256 : 32 }),
      }); } catch { stopped = true; usageIncomplete = true; throw new Error("provider request failed"); }
      if (!response.ok) { stopped = true; stopStatus = response.status; usageIncomplete = true; await response.body?.cancel(); throw new Error(`provider HTTP ${response.status}`); }
      let raw: unknown;
      try { raw = await readResponse(response); } catch { stopped = true; usageIncomplete = true; throw new Error("invalid provider response"); }
      if (!raw || typeof raw !== "object") { stopped = true; usageIncomplete = true; throw new Error("invalid provider response"); }
      const value = raw as { choices?: Array<{ message?: { content?: unknown } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      if (Number.isSafeInteger(value.usage?.prompt_tokens) && value.usage!.prompt_tokens! >= 0) input += value.usage!.prompt_tokens!;
      if (Number.isSafeInteger(value.usage?.completion_tokens) && value.usage!.completion_tokens! >= 0) output += value.usage!.completion_tokens!;
      if (!Number.isSafeInteger(value.usage?.prompt_tokens) || value.usage!.prompt_tokens! < 0 ||
          !Number.isSafeInteger(value.usage?.completion_tokens) || value.usage!.completion_tokens! < 0) usageIncomplete = true;
      const content = value.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim() || content.length > 1000) { stopped = true; throw new Error("invalid provider response"); }
      return content;
    },
  };
}
