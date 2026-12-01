import { expect, it, vi } from "vitest";
import { evaluateRecall, openAiWriter } from "./openai-recall.ts";

it("runs the real recall guard and verification with a bounded fixture writer", async () => {
  const prompts: string[] = [];
  const results = await evaluateRecall([
    { id: "a", split: "development", category: "fixture", saved: "How is a refund requested?", query: "How can I request a refund?", expected: "match" },
    { id: "b", split: "development", category: "fixture", saved: "Refund after 3 days?", query: "Refund after 5 days?", expected: "none" },
  ], async prompt => { prompts.push(prompt); return prompt.startsWith("Find a saved FAQ") ? "0" : "SAME"; });
  expect(results).toEqual([{ id: "a", result: "match" }, { id: "b", result: "none" }]);
  expect(prompts).toHaveLength(2);
  expect(prompts.every(prompt => !prompt.includes("Synthetic answer not sent"))).toBe(true);
});

it("caps calls, fixes destination and keeps keys out of statistics", async () => {
  const send = vi.fn(async (_url, _init) => Response.json({ choices: [{ message: { content: "NONE" } }], usage: { prompt_tokens: 12, completion_tokens: 2 } }));
  const writer = openAiWriter("fixture-secret", "fixture-model", 1, send as typeof fetch);
  expect(await writer.generateText("synthetic", new AbortController().signal)).toBe("NONE");
  expect(send).toHaveBeenCalledWith("https://api.openai.com/v1/chat/completions", expect.objectContaining({ redirect: "error" }));
  await expect(writer.generateText("again", new AbortController().signal)).rejects.toThrow("limit reached");
  expect(writer.stats()).toMatchObject({ calls: 1, inputTokens: 12, outputTokens: 2 });
  expect(JSON.stringify(writer.stats())).not.toContain("fixture-secret");
});

it("uses a supported reasoning setting and bounded output for Astra", async () => {
  const send = vi.fn(async (_url, _init) => Response.json({ choices: [{ message: { content: "NONE" } }], usage: { prompt_tokens: 12, completion_tokens: 2 } }));
  const writer = openAiWriter("fixture", "gpt-6.2-astra", 1, send as typeof fetch);
  await writer.generateText("synthetic", new AbortController().signal);
  const body = JSON.parse(String(send.mock.calls[0]![1]!.body));
  expect(body).toMatchObject({ model: "gpt-6.2-astra", reasoning_effort: "low", max_completion_tokens: 256 });
});

it("stops further requests after an account or quota refusal", async () => {
  const send = vi.fn(async () => new Response(null, { status: 429 }));
  const writer = openAiWriter("fixture", "model", 10, send as typeof fetch);
  await expect(writer.generateText("synthetic", new AbortController().signal)).rejects.toThrow("429");
  await expect(writer.generateText("synthetic", new AbortController().signal)).rejects.toThrow("limit reached");
  expect(send).toHaveBeenCalledOnce();
  expect(writer.stats().stopStatus).toBe(429);
  expect(writer.stats().usageIncomplete).toBe(true);
});

it("stops and cancels an oversized provider response before parsing", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(100_001)); },
    cancel,
  });
  const writer = openAiWriter("fixture", "model", 10, vi.fn(async () => new Response(body)) as typeof fetch);
  await expect(writer.generateText("synthetic", new AbortController().signal)).rejects.toThrow("invalid provider response");
  expect(cancel).toHaveBeenCalledOnce();
  expect(writer.stats()).toMatchObject({ stopped: true, usageIncomplete: true });
  await expect(writer.generateText("again", new AbortController().signal)).rejects.toThrow("limit reached");
});
